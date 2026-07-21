//
//  SpeechManager.swift
//  O-AI Phone
//
//  On-device speech: microphone → text (SFSpeechRecognizer) and text → voice
//  (AVSpeechSynthesizer). Drives the Voice Chat screen. Auto-stops after a short
//  silence so it feels hands-free.
//

import Foundation
import Speech
import AVFoundation

@MainActor
final class SpeechManager: NSObject, ObservableObject {
    @Published var transcript = ""
    @Published var isListening = false
    @Published var isSpeaking = false
    @Published var audioLevel: Double = 0     // 0…1, for the animated orb
    @Published var authorized = false
    @Published var authDenied = false

    /// Called once, when listening auto-finishes with a non-empty transcript.
    var onFinalTranscript: ((String) -> Void)?

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    private let audioEngine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private let synth = AVSpeechSynthesizer()
    private var silenceTimer: Timer?

    /// The nicest voice we can find on this device, chosen once and reused.
    private lazy var preferredVoice: AVSpeechSynthesisVoice? = Self.bestEnglishVoice()

    override init() {
        super.init()
        synth.delegate = self
    }

    /// Pick the most natural-sounding English voice actually installed:
    ///   1. a Premium/Enhanced-quality voice (the realistic neural ones),
    ///   2. failing that, a known-good named voice,
    ///   3. failing that, the system default for the locale.
    /// (For maximum realism the user can download a "Premium" voice in
    /// Settings → Accessibility → Spoken Content → Voices; we auto-use it if present.)
    private static func bestEnglishVoice() -> AVSpeechSynthesisVoice? {
        let english = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix("en") }
        let preferEN_US = { (a: AVSpeechSynthesisVoice, b: AVSpeechSynthesisVoice) -> Bool in
            if (a.language == "en-US") != (b.language == "en-US") { return a.language == "en-US" }
            return a.quality.rawValue > b.quality.rawValue
        }
        if let premium = english.filter({ $0.quality == .premium }).sorted(by: preferEN_US).first { return premium }
        if let enhanced = english.filter({ $0.quality == .enhanced }).sorted(by: preferEN_US).first { return enhanced }
        // Nice-sounding compact fallbacks, in order of preference.
        let niceNames = ["Ava", "Zoe", "Evan", "Nathan", "Samantha", "Serena", "Allison"]
        for name in niceNames {
            if let v = english.first(where: { $0.name.localizedCaseInsensitiveContains(name) }) { return v }
        }
        return AVSpeechSynthesisVoice(language: "en-US")
    }

    // MARK: Permissions

    func requestAuthorization() async {
        let speechOK = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0 == .authorized) }
        }
        let micOK = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            AVAudioSession.sharedInstance().requestRecordPermission { c.resume(returning: $0) }
        }
        authorized = speechOK && micOK
        authDenied = !authorized
    }

    // MARK: Listening

    /// Returns false if the audio session/engine couldn't start, so the caller can
    /// leave its "listening" UI instead of getting stranded (see VoiceChatView.startTurn).
    @discardableResult
    func startListening() -> Bool {
        guard authorized, !isListening else { return false }
        stopSpeaking()
        transcript = ""

        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .spokenAudio,
                                    options: [.duckOthers, .defaultToSpeaker, .allowBluetooth])
            try session.setActive(true, options: .notifyOthersOnDeactivation)

            let req = SFSpeechAudioBufferRecognitionRequest()
            req.shouldReportPartialResults = true
            req.taskHint = .dictation
            // On-device recognition when the device supports it: lower latency, works
            // offline, and no audio leaves the phone. Falls back to server otherwise.
            if recognizer?.supportsOnDeviceRecognition == true {
                req.requiresOnDeviceRecognition = true
            }
            if #available(iOS 16.0, *) { req.addsPunctuation = true }
            // Bias the recognizer toward the words this app cares about.
            req.contextualStrings = ["O-AI", "Instagram", "WhatsApp", "YouTube", "Spotify",
                                     "Google", "Gmail", "PC", "open", "search", "message", "call"]
            request = req

            let input = audioEngine.inputNode
            let format = input.outputFormat(forBus: 0)
            input.removeTap(onBus: 0)
            // Capture `req` directly so the real-time audio thread never touches the
            // @MainActor-isolated `request` property (that would be a data race).
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
                req.append(buffer)
                self?.updateLevel(buffer)
            }
            audioEngine.prepare()
            try audioEngine.start()
            isListening = true
            resetSilenceTimer()   // long initial window; tightens once you start talking

            task = recognizer?.recognitionTask(with: req) { [weak self] result, error in
                guard let self else { return }
                if let result {
                    Task { @MainActor in
                        self.transcript = result.bestTranscription.formattedString
                        self.resetSilenceTimer()   // we have words → tighten the end-of-speech gap
                    }
                }
                if error != nil || (result?.isFinal ?? false) {
                    Task { @MainActor in self.finishListening() }
                }
            }
            return true
        } catch {
            // Audio session/engine failed to start (a call/Siri is holding the session,
            // permission was revoked, etc.). Tear down anything half-set-up and report
            // failure so the caller can drop its "Listening…" state instead of freezing.
            audioEngine.inputNode.removeTap(onBus: 0)
            if audioEngine.isRunning { audioEngine.stop() }
            request?.endAudio(); request = nil
            task?.cancel(); task = nil
            isListening = false
            audioLevel = 0
            return false
        }
    }

    func stopListening() { finishListening() }

    private func finishListening() {
        guard isListening else { return }
        silenceTimer?.invalidate(); silenceTimer = nil
        audioEngine.inputNode.removeTap(onBus: 0)
        if audioEngine.isRunning { audioEngine.stop() }
        request?.endAudio()
        task?.cancel()
        request = nil; task = nil
        isListening = false
        audioLevel = 0

        let final = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        if !final.isEmpty { onFinalTranscript?(final) }
    }

    private func resetSilenceTimer() {
        silenceTimer?.invalidate()
        // Give the user up to ~5s to START talking, but once there are words, end the
        // turn after a natural ~1.8s pause. This stops it from cutting people off
        // mid-sentence (a big cause of "it didn't understand me").
        let hasSpeech = !transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let interval: TimeInterval = hasSpeech ? 1.8 : 5.0
        silenceTimer = Timer.scheduledTimer(withTimeInterval: interval, repeats: false) { [weak self] _ in
            Task { @MainActor in self?.finishListening() }
        }
    }

    nonisolated private func updateLevel(_ buffer: AVAudioPCMBuffer) {
        guard let ch = buffer.floatChannelData?[0] else { return }
        let n = Int(buffer.frameLength)
        guard n > 0 else { return }
        var sum: Float = 0
        for i in 0..<n { let s = ch[i]; sum += s * s }
        let rms = sqrt(sum / Float(n))
        let level = min(1.0, Double(rms) * 12)
        Task { @MainActor in self.audioLevel = level }
    }

    // MARK: Speaking

    func speak(_ text: String) {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        do {
            let session = AVAudioSession.sharedInstance()
            // .voicePrompt mode gives the assistant a clearer, more present timbre than
            // .spokenAudio. NOTE: .defaultToSpeaker is ONLY valid with .playAndRecord — using
            // it with .playback makes setCategory throw, so we don't. .playback already routes
            // to the speaker; we still nudge the port to the speaker to be safe hands-free.
            try session.setCategory(.playback, mode: .voicePrompt, options: [.duckOthers])
            try session.setActive(true)
            try? session.overrideOutputAudioPort(.speaker)
        } catch {
            print("[oai] speak: audio session setup failed: \(error.localizedDescription)")
        }
        let u = AVSpeechUtterance(string: clean)
        u.voice = preferredVoice ?? AVSpeechSynthesisVoice(language: "en-US")
        // Natural cadence: a touch slower than the robotic default, neutral pitch, and a
        // small lead-in so the first word isn't clipped.
        u.rate = AVSpeechUtteranceDefaultSpeechRate * 0.96
        u.pitchMultiplier = 1.0
        u.postUtteranceDelay = 0.05
        u.preUtteranceDelay = 0.02
        isSpeaking = true
        synth.speak(u)
    }

    func stopSpeaking() {
        if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
        isSpeaking = false
    }
}

extension SpeechManager: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.isSpeaking = false }
    }
    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.isSpeaking = false }
    }
}
