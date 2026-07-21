//
//  AssistantView.swift
//  O-AI Phone
//
//  The phone's own on-device assistant. Type or speak an instruction ("open
//  instagram", "search pizza near me", "call 5551234") and a small on-device model
//  turns it into an action this phone runs — no PC needed. Your PC can also drive
//  this same executor by sending phoneCommands (handled in FirebaseService); those
//  land here as toast + log entries too.
//
//  iOS sandbox note (shown in-app): an app can open URLs, web/Maps searches,
//  tel:/sms:, known apps via their URL scheme, and named Shortcuts. It cannot
//  silently launch arbitrary apps or run Siri in the background.
//

import SwiftUI

struct AssistantView: View {
    @EnvironmentObject private var service: FirebaseService
    @StateObject private var speech = SpeechManager()
    @State private var brain = OnDeviceLLM()

    @State private var input = ""
    @State private var log: [LogEntry] = []
    @State private var working = false
    @FocusState private var focused: Bool

    struct LogEntry: Identifiable {
        let id = UUID()
        let command: String
        let result: String
        let ok: Bool
        let source: String   // "You" or "PC"
    }

    var body: some View {
        NavigationStack {
            ZStack {
                OAITheme.backdrop(.dark).opacity(0.001) // keep system background; backdrop optional
                List {
                    Section {
                        backendBadge
                        inputRow
                        suggestionChips
                    }

                    if !log.isEmpty {
                        Section("Recent") {
                            ForEach(log) { entry in logRow(entry) }
                        }
                    }

                    Section {
                        Text("This phone can open URLs, searches, Maps, calls/texts, known apps (via their app link), and named Shortcuts. It can't silently open arbitrary apps or trigger Siri in the background — those are iOS limits.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle("Assistant")
            .onAppear { Task { await speech.requestAuthorization(); speech.onFinalTranscript = { t in input = t; run() } } }
            .onChange(of: service.lastCommandToast) { toast in
                if let toast { log.insert(.init(command: "From PC", result: toast, ok: !toast.lowercased().contains("fail"), source: "PC"), at: 0) }
            }
        }
    }

    private var backendBadge: some View {
        HStack(spacing: 8) {
            Image(systemName: brain.backend == .appleOnDevice ? "cpu.fill" : "text.magnifyingglass")
                .foregroundStyle(OAITheme.violet)
            VStack(alignment: .leading, spacing: 1) {
                Text("On-device brain").font(.subheadline.weight(.medium))
                Text(brain.backend.rawValue).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private var inputRow: some View {
        HStack(spacing: 10) {
            TextField("Tell your phone to do something…", text: $input, axis: .vertical)
                .lineLimit(1...4)
                .focused($focused)
                .submitLabel(.go)
                .onSubmit(run)

            Button {
                if speech.isListening { speech.stopListening() } else { speech.startListening() }
            } label: {
                Image(systemName: speech.isListening ? "waveform.circle.fill" : "mic.circle.fill")
                    .font(.system(size: 26))
                    .foregroundStyle(speech.isListening ? OAITheme.pink : OAITheme.indigo)
            }

            Button(action: run) {
                Image(systemName: "arrow.up.circle.fill").font(.system(size: 26))
            }
            .disabled(input.trimmingCharacters(in: .whitespaces).isEmpty || working)
        }
    }

    private var suggestionChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(["open instagram", "search near me coffee", "open youtube", "maps central park"], id: \.self) { s in
                    Button {
                        input = s; run()
                    } label: {
                        Text(s).font(.caption).padding(.horizontal, 12).padding(.vertical, 7)
                            .background(OAITheme.indigo.opacity(0.15), in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .listRowInsets(EdgeInsets(top: 4, leading: 8, bottom: 4, trailing: 8))
    }

    private func logRow(_ entry: LogEntry) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: entry.ok ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                .foregroundStyle(entry.ok ? .green : .orange)
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.command).font(.subheadline.weight(.medium))
                Text(entry.result).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Text(entry.source).font(.caption2).foregroundStyle(.tertiary)
        }
    }

    private func run() {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        focused = false
        working = true
        input = ""
        Task {
            let action = await brain.interpret(text)
            if action.isNone {
                log.insert(.init(command: text, result: "I couldn't turn that into an action.", ok: false, source: "You"), at: 0)
                working = false
                return
            }
            let (ok, detail) = await DeviceActionExecutor.execute(action)
            log.insert(.init(command: text, result: detail, ok: ok, source: "You"), at: 0)
            working = false
        }
    }
}
