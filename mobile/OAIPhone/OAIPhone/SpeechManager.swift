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

    override init() {
        super.init()
        synth.delegate = self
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

    func startListening() {
        guard authorized, !isListening else { return }
        stopSpeaking()
        transcript = ""

        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .spokenAudio,
                                    options: [.duckOthers, .defaultToSpeaker, .allowBluetooth])
            try session.setActive(true, options: .notifyOthersOnDeactivation)

            let req = SFSpeechAudioBufferRecognitionRequest()
            req.shouldReportPartialResults = true
            request = req

            let input = audioEngine.inputNode
            let format = input.outputFormat(forBus: 0)
            input.removeTap(onBus: 0)
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
                self?.request?.append(buffer)
                self?.updateLevel(buffer)
            }
            audioEngine.prepare()
            try audioEngine.start()
            isListening = true
            resetSilenceTimer()

            task = recognizer?.recognitionTask(with: req) { [weak self] result, error in
                guard let self else { return }
                if let result {
                    Task { @MainActor in
                        self.transcript = result.bestTranscription.formattedString
                        self.resetSilenceTimer()
                    }
                }
                if error != nil || (result?.isFinal ?? false) {
                    Task { @MainActor in self.finishListening() }
                }
            }
        } catch {
            isListening = false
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
        silenceTimer = Timer.scheduledTimer(withTimeInterval: 1.6, repeats: false) { [weak self] _ in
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
            try session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
            try session.setActive(true)
        } catch {}
        let u = AVSpeechUtterance(string: clean)
        u.voice = AVSpeechSynthesisVoice(language: "en-US")
        u.rate = 0.52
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
