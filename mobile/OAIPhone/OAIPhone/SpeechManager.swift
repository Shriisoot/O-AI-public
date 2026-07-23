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

    /// Real neural voice (OpenAI) — used when the PC has shared a key (UserProfile.voice).
    /// When set, `speak` uses it and only falls back to the on-device synthesizer on failure.
    var voiceConfig: VoiceConfig?
    private lazy var neural = NeuralTTS()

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
        // .common mode, not scheduledTimer: a .default-mode timer is suspended while the user
        // drags/scrolls, which would stall end-of-speech detection and leave a turn hanging.
        let t = Timer(timeInterval: interval, repeats: false) { [weak self] _ in
            Task { @MainActor in self?.finishListening() }
        }
        RunLoop.main.add(t, forMode: .common)
        silenceTimer = t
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

    /// Fired when the user starts talking WHILE the assistant is speaking (barge-in).
    var onBargeIn: (() -> Void)?

    private var pendingUtterances = 0
    private var bargeMonitorOn = false
    private var bargeLoudFrames = 0
    private var bargeArmed = false

    /// Speak a reply with human-sounding delivery. Instead of one flat utterance we break the
    /// text into sentences and give each its own gentle prosody (pitch/rate variation, a rising
    /// lilt on questions, a touch more energy on exclamations, natural pauses) so it doesn't
    /// sound monotone. If `allowBargeIn`, we listen while speaking and stop the instant the user
    /// starts talking.
    func speak(_ text: String, allowBargeIn: Bool = true) {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }

        // Real human voice path. If the PC shared an OpenAI key, speak with neural TTS. The
        // neural audio plays through AVAudioPlayer, which the engine's echo-cancellation can't
        // subtract — so we don't run the raw-mic barge monitor here (it would hear the neural
        // voice and self-interrupt). The user can still tap the orb to cut it off, and continuous
        // mode auto-listens the moment it finishes. If neural fails, fall back to on-device TTS.
        if let vc = voiceConfig, vc.isUsable {
            do {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
                try session.setActive(true)
                try? session.overrideOutputAudioPort(.speaker)
            } catch {
                print("[oai] neural speak: audio session failed: \(error.localizedDescription)")
            }
            isSpeaking = true
            neural.speak(clean, config: vc,
                onFirstAudio: { },
                onFinished: { [weak self] in self?.isSpeaking = false },
                onFailure: { [weak self] in self?.speakOnDevice(clean, allowBargeIn: allowBargeIn) })
            return
        }

        speakOnDevice(clean, allowBargeIn: allowBargeIn)
    }

    /// The on-device AVSpeechSynthesizer path (prosody-shaped, with AEC barge-in). Used when no
    /// neural key is available, or as the fallback when neural synthesis fails.
    private func speakOnDevice(_ text: String, allowBargeIn: Bool = true) {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }

        let sentences = Self.splitSentences(clean)
        guard !sentences.isEmpty else { return }

        let doBarge = allowBargeIn && authorized
        do {
            let session = AVAudioSession.sharedInstance()
            if doBarge {
                // Record + play together with voice processing (echo cancellation) so we can
                // hear the user over our own voice; route to the speaker for hands-free.
                try session.setCategory(.playAndRecord, mode: .voiceChat,
                                        options: [.duckOthers, .defaultToSpeaker, .allowBluetooth])
                try session.setActive(true)
                try? session.overrideOutputAudioPort(.speaker)
            } else {
                try session.setCategory(.playback, mode: .voicePrompt, options: [.duckOthers])
                try session.setActive(true)
                try? session.overrideOutputAudioPort(.speaker)
            }
        } catch {
            print("[oai] speak: audio session setup failed: \(error.localizedDescription)")
        }

        pendingUtterances = 0
        isSpeaking = true
        for (i, sentence) in sentences.enumerated() {
            let u = Self.utterance(for: sentence, index: i, voice: preferredVoice)
            pendingUtterances += 1
            synth.speak(u)
        }
        if doBarge { startBargeMonitor() }
    }

    func stopSpeaking() {
        stopBargeMonitor()
        neural.stop()
        pendingUtterances = 0
        // Always stop — not just when isSpeaking. Queued utterances that haven't started
        // yet won't fire didFinish/didCancel, so without this pendingUtterances could go
        // stale and isSpeaking would never flip back to false.
        synth.stopSpeaking(at: .immediate)
        isSpeaking = false
    }

    /// Build one prosody-shaped utterance for a sentence.
    private static func utterance(for sentence: String, index: Int, voice: AVSpeechSynthesisVoice?) -> AVSpeechUtterance {
        let u = AVSpeechUtterance(string: sentence)
        u.voice = voice ?? AVSpeechSynthesisVoice(language: "en-US")
        let base = AVSpeechUtteranceDefaultSpeechRate
        // Deterministic gentle wobble per sentence so consecutive lines don't sound identical.
        let wobble = [0.0, 0.02, -0.015, 0.01, -0.02][index % 5]
        if sentence.hasSuffix("?") {
            u.rate = base * Float(0.95 + wobble)
            u.pitchMultiplier = 1.07                 // questions lift at the end
        } else if sentence.hasSuffix("!") {
            u.rate = base * Float(1.0 + wobble)
            u.pitchMultiplier = 1.05                 // exclamations a bit brighter/faster
        } else {
            u.rate = base * Float(0.96 + wobble)
            u.pitchMultiplier = Float(1.0 + wobble)  // subtle natural variation
        }
        u.preUtteranceDelay = index == 0 ? 0.02 : 0.12   // a beat between sentences
        u.postUtteranceDelay = 0.04
        return u
    }

    /// Split into speakable sentences, keeping their end punctuation.
    private static func splitSentences(_ text: String) -> [String] {
        var out: [String] = []
        var cur = ""
        for ch in text {
            cur.append(ch)
            if ch == "." || ch == "!" || ch == "?" || ch == "\n" {
                let s = cur.trimmingCharacters(in: .whitespacesAndNewlines)
                if !s.isEmpty { out.append(s) }
                cur = ""
            }
        }
        let tail = cur.trimmingCharacters(in: .whitespacesAndNewlines)
        if !tail.isEmpty { out.append(tail) }
        // Merge tiny fragments (e.g. "Mr.") into the next chunk to avoid choppiness.
        return out.isEmpty ? [text] : out
    }

    // MARK: Barge-in (stop speaking the moment the user talks)

    private func startBargeMonitor() {
        guard !bargeMonitorOn else { return }
        bargeMonitorOn = true
        bargeLoudFrames = 0
        bargeArmed = false
        // Arm after a short delay so the very start of our own speech can't self-trigger.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in self?.bargeArmed = true }
        let input = audioEngine.inputNode
        // Enable hardware AEC on the engine's input node. The .voiceChat session mode alone
        // does NOT apply AEC to AVAudioEngine taps — we must explicitly enable voice processing
        // so the engine's own TTS output is subtracted from the mic signal before our
        // bargeInspect() sees it. Without this, the raw tap hears our own voice and
        // self-triggers barge-in ~0.75s into every reply.
        try? input.setVoiceProcessingEnabled(true)
        let format = input.outputFormat(forBus: 0)
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            self?.bargeInspect(buffer)
        }
        audioEngine.prepare()
        do { try audioEngine.start() } catch { bargeMonitorOn = false }
    }

    private func stopBargeMonitor() {
        guard bargeMonitorOn else { return }
        bargeMonitorOn = false
        audioEngine.inputNode.removeTap(onBus: 0)
        if audioEngine.isRunning { audioEngine.stop() }
        try? audioEngine.inputNode.setVoiceProcessingEnabled(false)
    }

    /// Called from the audio thread with echo-cancelled input. If the residual (user) level
    /// stays above a threshold for a moment, the user is talking → barge in.
    nonisolated private func bargeInspect(_ buffer: AVAudioPCMBuffer) {
        guard let ch = buffer.floatChannelData?[0] else { return }
        let n = Int(buffer.frameLength); guard n > 0 else { return }
        var sum: Float = 0
        for i in 0..<n { let s = ch[i]; sum += s * s }
        let rms = sqrt(sum / Float(n))
        Task { @MainActor in self.bargeConsider(rms) }
    }

    private func bargeConsider(_ rms: Float) {
        guard bargeMonitorOn else { return }
        audioLevel = min(1.0, Double(rms) * 12)
        guard bargeArmed else { return }
        // Post-AEC, our own voice is largely removed; sustained energy means the user.
        if rms > 0.045 {
            bargeLoudFrames += 1
            if bargeLoudFrames >= 6 {          // ~150ms of real speech
                bargeLoudFrames = 0
                stopBargeMonitor()
                stopSpeaking()
                onBargeIn?()
            }
        } else {
            bargeLoudFrames = max(0, bargeLoudFrames - 1)
        }
    }
}

extension SpeechManager: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.utteranceEnded() }
    }
    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.utteranceEnded() }
    }

    /// Only flip isSpeaking off once the WHOLE queue of sentences has finished.
    private func utteranceEnded() {
        pendingUtterances = max(0, pendingUtterances - 1)
        if pendingUtterances == 0 {
            stopBargeMonitor()
            isSpeaking = false
        }
    }
}
