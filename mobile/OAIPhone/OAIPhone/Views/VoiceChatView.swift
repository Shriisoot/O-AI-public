//
//  VoiceChatView.swift
//  O-AI Phone
//
//  Hands-free voice conversation with the O-AI on your PC. You speak, it listens
//  (on-device speech), sends the text to the PC, then speaks the reply back — with
//  an animated orb that reacts to your voice and the current phase.
//

import SwiftUI

struct VoiceChatView: View {
    @EnvironmentObject private var service: FirebaseService
    @StateObject private var speech = SpeechManager()
    @Environment(\.colorScheme) private var scheme

    enum Phase { case idle, listening, thinking, speaking }
    @State private var phase: Phase = .idle
    @State private var userText = ""
    @State private var aiText = ""
    @State private var continuous = false
    @State private var wired = false
    @State private var turnTask: Task<Void, Never>?     // the in-flight converse() turn
    @State private var emptyStreak = 0                  // consecutive silent turns (continuous mode)
    private let maxEmptyStreak = 3                       // give up hands-free after this many silences

    var body: some View {
        ZStack {
            OAITheme.backdrop(scheme)

            VStack(spacing: 22) {
                header
                Spacer()
                VoiceOrb(level: speech.audioLevel, phase: phase)
                    .frame(height: 260)
                    .onTapGesture { toggle() }
                statusLine
                captions
                Spacer()
                controls
            }
            .padding(24)
        }
        .onAppear {
            wire()
            Task { await speech.requestAuthorization() }
        }
        .onDisappear {
            turnTask?.cancel()                 // don't let a reply arrive & speak after we leave
            turnTask = nil
            speech.stopListening()
            speech.stopSpeaking()
            phase = .idle
        }
        .onChange(of: service.userProfile) { profile in
            speech.voiceConfig = profile.voice             // pick up the neural key when it syncs from the PC
        }
        .onChange(of: speech.isSpeaking) { speaking in
            if !speaking, phase == .speaking {
                phase = .idle
                if continuous { startTurn() }
            }
        }
        .onChange(of: speech.isListening) { listening in
            // A listening turn ended. If a real transcript came in, handle() already moved
            // us to .thinking (guard below is false). If it ended empty and we're hands-free,
            // re-arm — up to a few silences — so a thinking pause doesn't kill the conversation.
            if !listening, phase == .listening {
                if continuous && emptyStreak < maxEmptyStreak {
                    emptyStreak += 1
                    startTurn(resetStreak: false)
                } else {
                    phase = .idle
                }
            }
        }
    }

    // MARK: pieces

    private var header: some View {
        VStack(spacing: 4) {
            Text("Voice").font(.largeTitle.bold())
            Text(voiceSubtitle)
                .font(.footnote)
                .foregroundStyle(pcOnline ? OAITheme.cyan : .secondary)
        }
    }

    private var statusLine: some View {
        Text(statusText)
            .font(.headline)
            .foregroundStyle(.secondary)
            .animation(.default, value: phase)
    }

    private var captions: some View {
        VStack(spacing: 12) {
            if !userText.isEmpty {
                caption(userText, tint: .primary, align: .trailing, tag: "You")
            }
            if !aiText.isEmpty {
                caption(aiText, tint: OAITheme.violet, align: .leading, tag: "O-AI")
            }
        }
        .frame(maxWidth: .infinity, minHeight: 90, alignment: .top)
        .animation(.easeInOut, value: aiText)
        .animation(.easeInOut, value: userText)
    }

    private func caption(_ text: String, tint: Color, align: HorizontalAlignment, tag: String) -> some View {
        VStack(alignment: align, spacing: 3) {
            Text(tag.uppercased()).font(.caption2.weight(.bold)).foregroundStyle(tint.opacity(0.8))
            Text(text).font(.callout).foregroundStyle(.primary)
                .multilineTextAlignment(align == .leading ? .leading : .trailing)
                .lineLimit(4)
        }
        .frame(maxWidth: .infinity, alignment: align == .leading ? .leading : .trailing)
        .padding(14)
        .glassCard(cornerRadius: 18)
    }

    private var controls: some View {
        VStack(spacing: 16) {
            Button(action: toggle) {
                Image(systemName: micIcon)
                    .font(.system(size: 30, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 78, height: 78)
                    .background(phase == .listening ? OAITheme.pink : OAITheme.indigo, in: Circle())
                    .shadow(color: OAITheme.violet.opacity(0.5), radius: 16, y: 6)
            }
            .disabled(!speech.authorized && !speech.authDenied)

            Toggle(isOn: $continuous) {
                Label("Continuous conversation", systemImage: "arrow.triangle.2.circlepath")
                    .font(.footnote)
            }
            .tint(OAITheme.violet)
            .padding(.horizontal, 40)

            if speech.authDenied {
                Text("Enable Microphone & Speech Recognition in Settings to use voice.")
                    .font(.caption).foregroundStyle(.orange).multilineTextAlignment(.center)
            }
        }
    }

    // MARK: logic

    private func wire() {
        guard !wired else { return }
        wired = true
        speech.voiceConfig = service.userProfile.voice     // real neural voice if the PC shared a key
        speech.onFinalTranscript = { text in handle(text) }
        // The user started talking over the assistant: it has already stopped speaking —
        // immediately take their turn. (This also pre-empts the isSpeaking→false handler,
        // since phase is no longer .speaking by the time that fires, so we don't double-start.)
        speech.onBargeIn = { startTurn() }
    }

    private func toggle() {
        switch phase {
        case .idle:      startTurn()
        case .listening: speech.stopListening()      // finalize now
        case .speaking:  speech.stopSpeaking(); phase = .idle
        case .thinking:  break
        }
    }

    private func startTurn(resetStreak: Bool = true) {
        guard speech.authorized else { return }
        if resetStreak { emptyStreak = 0 }       // a fresh, user-initiated turn
        aiText = ""
        userText = ""
        phase = .listening
        // If the mic/session can't start (call/Siri active, permission revoked…), don't
        // strand the UI on "Listening…" — drop straight back to idle.
        if !speech.startListening() { phase = .idle }
    }

    private func handle(_ text: String) {
        emptyStreak = 0                          // got real speech → reset the silence counter
        userText = text
        aiText = ""
        phase = .thinking
        turnTask?.cancel()
        turnTask = Task {
            // Always comes back with something to say: the PC's model when it's online,
            // otherwise the phone's own on-device brain — so voice never dead-ends.
            let (reply, _) = await service.converse(text)
            // The user may have left the screen (or started another turn) during the await.
            guard !Task.isCancelled, phase == .thinking else { return }
            aiText = reply
            if reply.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                phase = .idle                    // nothing to speak → don't get stuck on "speaking"
                if continuous { startTurn(resetStreak: false) }
            } else {
                phase = .speaking
                speech.speak(reply)
            }
        }
    }

    private var micIcon: String {
        switch phase {
        case .listening: return "stop.fill"
        case .speaking:  return "speaker.slash.fill"
        default:         return "mic.fill"
        }
    }

    private var statusText: String {
        switch phase {
        case .idle:      return speech.authDenied ? "Microphone off" : "Tap to speak"
        case .listening: return "Listening…"
        case .thinking:  return "Thinking…"
        case .speaking:  return "Speaking…"
        }
    }

    private var pcOnline: Bool { service.pcOnline }

    private var voiceSubtitle: String {
        let human = service.userProfile.voice?.isUsable == true
        let brain = pcOnline ? "your PC's model" : "on-device"
        return human ? "Human voice · \(brain)"
                     : (pcOnline ? "Using your PC's model" : "Offline — answering on-device")
    }
}

// MARK: - Animated orb

private struct VoiceOrb: View {
    let level: Double
    let phase: VoiceChatView.Phase

    @State private var breathe = false
    @State private var spin = false

    var body: some View {
        ZStack {
            Circle().fill(OAITheme.brand)
                .frame(width: 230, height: 230)
                .blur(radius: 55)
                .opacity(glow)

            ForEach(0..<3) { i in
                Circle()
                    .stroke(OAITheme.violet.opacity(0.4), lineWidth: 2)
                    .frame(width: 150 + CGFloat(i) * 44, height: 150 + CGFloat(i) * 44)
                    .scaleEffect(phase == .listening ? 1 + CGFloat(level) * 0.5 : 1)
                    .opacity(phase == .listening ? 0.7 - Double(i) * 0.2 : 0.08)
            }

            Circle()
                .fill(OAITheme.brand)
                .frame(width: 150, height: 150)
                .overlay(Circle().strokeBorder(.white.opacity(0.28), lineWidth: 1))
                .scaleEffect(coreScale)
                .shadow(color: OAITheme.violet.opacity(0.6), radius: 28)

            if phase == .thinking {
                Circle()
                    .trim(from: 0, to: 0.28)
                    .stroke(.white, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                    .frame(width: 178, height: 178)
                    .rotationEffect(.degrees(spin ? 360 : 0))
            }

            Image(systemName: coreIcon)
                .font(.system(size: 46, weight: .semibold))
                .foregroundStyle(.white)
        }
        .animation(.spring(response: 0.25, dampingFraction: 0.6), value: level)
        .animation(.easeInOut, value: phase)
        .onAppear {
            withAnimation(.easeInOut(duration: 2.2).repeatForever(autoreverses: true)) { breathe = true }
            withAnimation(.linear(duration: 0.9).repeatForever(autoreverses: false)) { spin = true }
        }
    }

    private var coreScale: CGFloat {
        switch phase {
        case .listening: return 1 + CGFloat(min(level, 1)) * 0.45
        case .speaking:  return breathe ? 1.09 : 0.95
        case .thinking:  return breathe ? 1.05 : 0.97
        case .idle:      return breathe ? 1.03 : 0.99
        }
    }
    private var glow: Double {
        switch phase {
        case .listening: return 0.55 + level * 0.4
        case .speaking:  return 0.6
        case .thinking:  return 0.45
        case .idle:      return 0.35
        }
    }
    private var coreIcon: String {
        switch phase {
        case .listening: return "waveform"
        case .thinking:  return "ellipsis"
        case .speaking:  return "speaker.wave.2.fill"
        case .idle:      return "mic.fill"
        }
    }
}
