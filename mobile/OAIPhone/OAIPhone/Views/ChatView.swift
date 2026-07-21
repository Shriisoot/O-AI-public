//
//  ChatView.swift
//  O-AI Phone
//
//  The messages/ relay as a chat. Each Firestore doc is one exchange:
//    • the user's `text`  -> a trailing (blue) bubble
//    • the PC's `reply`   -> a leading (gray) bubble, once status flips to
//                            "answered"; if "error", the reply text shows in red.
//  While status == "pending" we show a "waiting for the PC…" indicator.
//

import SwiftUI

struct ChatView: View {
    @EnvironmentObject private var service: FirebaseService
    @State private var draft = ""
    @FocusState private var inputFocused: Bool

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                messagesList
                inputBar
            }
            .navigationTitle("Chat")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 1) {
                        Text("O-AI on your PC").font(.headline)
                        Text(pcStatusText)
                            .font(.caption2)
                            .foregroundStyle(pcOnline ? .green : .secondary)
                    }
                }
            }
        }
    }

    // MARK: Messages

    private var messagesList: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 14) {
                    if service.messages.isEmpty {
                        emptyState.padding(.top, 60)
                    }
                    ForEach(service.messages) { msg in
                        MessageRow(message: msg, pcOnline: pcOnline).id(msg.id)
                    }
                    Color.clear.frame(height: 1).id(bottomAnchor)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 16)
            }
            .onChange(of: service.messages) { _ in scrollToBottom(proxy) }
            .onAppear { scrollToBottom(proxy, animated: false) }
            .scrollDismissesKeyboard(.interactively)
        }
    }

    private var emptyState: some View {
        VStack(spacing: 10) {
            Image(systemName: "bubble.left.and.bubble.right")
                .font(.system(size: 42))
                .foregroundStyle(.secondary)
            Text("Say hello to your PC")
                .font(.headline)
            Text("Your message is answered by the model loaded in O-AI on your PC. Make sure the PC's network toggle and Phone link are ON.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
            Text("Try “open google”, “search cat videos”, or “open instagram on my phone”.")
                .font(.caption)
                .foregroundStyle(.tertiary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
        }
    }

    // MARK: Input

    private var inputBar: some View {
        HStack(alignment: .bottom, spacing: 10) {
            TextField("Message", text: $draft, axis: .vertical)
                .lineLimit(1...5)
                .focused($inputFocused)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(.quaternary.opacity(0.4), in: Capsule())

            Button {
                let text = draft
                draft = ""
                service.send(text)
            } label: {
                Image(systemName: "arrow.up.circle.fill")
                    .font(.system(size: 30))
            }
            .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
    }

    // MARK: Helpers

    private let bottomAnchor = "bottom-anchor"

    private func scrollToBottom(_ proxy: ScrollViewProxy, animated: Bool = true) {
        guard !service.messages.isEmpty else { return }
        if animated {
            withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(bottomAnchor, anchor: .bottom) }
        } else {
            proxy.scrollTo(bottomAnchor, anchor: .bottom)
        }
    }

    private var pcOnline: Bool { service.pcOnline }

    private var pcStatusText: String {
        pcOnline ? "online" : "offline — replies wait until it's back"
    }
}

// MARK: - One exchange (user bubble + optional reply / status)

private struct MessageRow: View {
    let message: ChatMessage
    var pcOnline: Bool = true

    var body: some View {
        VStack(spacing: 8) {
            bubble(message.text, mine: true)

            switch message.status {
            case .pending:
                pendingIndicator
            case .answered:
                if let reply = message.reply {
                    bubble(reply, mine: false)
                }
            case .error:
                bubble(message.reply ?? "The PC reported an error.", mine: false, isError: true)
            }
        }
    }

    private func bubble(_ text: String, mine: Bool, isError: Bool = false) -> some View {
        HStack {
            if mine { Spacer(minLength: 40) }
            Text(text)
                .foregroundStyle(mine ? .white : (isError ? .white : .primary))
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(bubbleBackground(mine: mine, isError: isError))
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                .textSelection(.enabled)
            if !mine { Spacer(minLength: 40) }
        }
    }

    @ViewBuilder
    private func bubbleBackground(mine: Bool, isError: Bool) -> some View {
        if isError { Color.red.opacity(0.85) }
        else if mine { Color.accentColor }
        else { Color.gray.opacity(0.22) }
    }

    private var pendingIndicator: some View {
        HStack(spacing: 8) {
            if pcOnline {
                ProgressView().scaleEffect(0.8)
                Text("Waiting for the PC to answer…")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                Image(systemName: "wifi.slash").font(.caption)
                Text("Your PC is offline. It'll answer when it's back — check the PC app is open with Phone link ON.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 40)
        }
        .padding(.leading, 4)
    }
}
