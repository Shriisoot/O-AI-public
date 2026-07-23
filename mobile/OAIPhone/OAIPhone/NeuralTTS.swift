//
//  NeuralTTS.swift
//  O-AI Phone
//
//  A REAL human voice — not AVSpeechSynthesizer. This streams speech from OpenAI's neural TTS
//  (`/v1/audio/speech`, the same voice ChatGPT's app uses) and plays it back. The API key comes
//  from the PC over the O-AI link (UserProfile.voice), so there's nothing to set up on the phone.
//
//  For fast first-audio it synthesizes sentence-by-sentence: the first sentence starts playing
//  while the rest are still being fetched, so it feels responsive instead of waiting for the whole
//  reply. If synthesis fails (no key, offline, API error) the caller falls back to on-device TTS.
//

import Foundation
import AVFoundation

/// Plays a reply using OpenAI neural TTS. One instance per SpeechManager.
@MainActor
final class NeuralTTS: NSObject {
    private let session = URLSession(configuration: .default)
    private var player: AVAudioPlayer?
    private var queue: [Data] = []          // synthesized audio chunks waiting to play, in order
    private var fetching = false
    private var cancelled = false
    private var pendingCount = 0            // sentences still expected (fetching or queued)
    private var onDone: (() -> Void)?

    /// True while audio is playing or chunks are still queued/fetching.
    private(set) var isActive = false

    /// Speak `text` with the given voice config. `onFirstAudio` fires when the first chunk starts
    /// (so the UI can flip to "speaking"); `onFinished` fires when the whole reply is done or
    /// stopped; `onFailure` fires if we couldn't synthesize at all (caller should fall back).
    func speak(_ text: String, config: VoiceConfig,
               onFirstAudio: @escaping () -> Void,
               onFinished: @escaping () -> Void,
               onFailure: @escaping () -> Void) {
        cancelled = false
        queue.removeAll()
        isActive = true
        onDone = onFinished
        var firstFired = false
        let firstAudio = { if !firstFired { firstFired = true; onFirstAudio() } }

        let sentences = Self.split(text)
        guard !sentences.isEmpty else { isActive = false; onFailure(); return }
        pendingCount = sentences.count

        Task {
            var anySucceeded = false
            for (i, sentence) in sentences.enumerated() {
                if cancelled { break }
                do {
                    let audio = try await synthesize(sentence, config: config)
                    if cancelled { break }
                    anySucceeded = true
                    queue.append(audio)
                    firstAudio()
                    playNextIfIdle()
                } catch {
                    // First sentence failed with nothing playing yet → true failure, let caller fall back.
                    if i == 0 && !anySucceeded {
                        isActive = false
                        onFailure()
                        return
                    }
                    // A later sentence failed — skip it, keep the conversation going.
                }
                pendingCount = max(0, pendingCount - 1)
            }
            if !anySucceeded && !cancelled {
                isActive = false
                onFailure()
            } else {
                finishIfDrained()
            }
        }
    }

    func stop() {
        cancelled = true
        queue.removeAll()
        pendingCount = 0
        player?.stop()
        player = nil
        if isActive { isActive = false; onDone?(); onDone = nil }
    }

    // MARK: playback

    private func playNextIfIdle() {
        guard player == nil, !cancelled, !queue.isEmpty else { return }
        let data = queue.removeFirst()
        do {
            let p = try AVAudioPlayer(data: data)
            p.delegate = self
            player = p
            p.prepareToPlay()
            p.play()
        } catch {
            player = nil
            playNextIfIdle()   // bad chunk → skip to the next
        }
    }

    private func finishIfDrained() {
        if !cancelled && player == nil && queue.isEmpty && pendingCount == 0 && isActive {
            isActive = false
            onDone?(); onDone = nil
        }
    }

    // MARK: OpenAI neural TTS

    private func synthesize(_ text: String, config: VoiceConfig) async throws -> Data {
        var req = URLRequest(url: URL(string: "https://api.openai.com/v1/audio/speech")!)
        req.httpMethod = "POST"
        req.timeoutInterval = 25
        req.setValue("Bearer \(config.key)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        // aac plays natively in AVAudioPlayer and is small; instruct a warm, natural delivery.
        let body: [String: Any] = [
            "model": config.model.isEmpty ? "gpt-4o-mini-tts" : config.model,
            "voice": config.name.isEmpty ? "nova" : config.name,
            "input": text,
            "response_format": "aac",
            "instructions": "Speak in a warm, natural, expressive human tone — like a friendly person talking, not a robot."
        ]
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse, http.statusCode == 200, !data.isEmpty else {
            throw NSError(domain: "NeuralTTS", code: (resp as? HTTPURLResponse)?.statusCode ?? -1)
        }
        return data
    }

    /// Split into sentence-ish chunks for fast first audio (kept reasonably sized).
    private static func split(_ text: String) -> [String] {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return [] }
        var out: [String] = []
        var cur = ""
        for ch in clean {
            cur.append(ch)
            if ch == "." || ch == "!" || ch == "?" || ch == "\n" {
                let s = cur.trimmingCharacters(in: .whitespacesAndNewlines)
                if s.count >= 2 { out.append(s); cur = "" }
            }
        }
        let tail = cur.trimmingCharacters(in: .whitespacesAndNewlines)
        if !tail.isEmpty { out.append(tail) }
        return out.isEmpty ? [clean] : out
    }
}

extension NeuralTTS: AVAudioPlayerDelegate {
    nonisolated func audioPlayerDidFinishPlaying(_ p: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in
            self.player = nil
            self.playNextIfIdle()
            self.finishIfDrained()
        }
    }
}
