//
//  PCChatsView.swift
//  O-AI Phone
//
//  Browses the PC's actual chat history — read-only. The desktop app pushes
//  store.projects[] into users/{uid}/projects/{id} on its 5s relay tick whenever
//  a project's content changes (see main.js: _syncProjectsToFirebase). This view
//  just reflects whatever's there; it never writes back to these documents.
//

import SwiftUI

struct PCChatsView: View {
    @EnvironmentObject private var service: FirebaseService

    var body: some View {
        NavigationStack {
            Group {
                if service.projects.isEmpty {
                    emptyState
                } else {
                    List(service.projects) { project in
                        NavigationLink {
                            PCChatDetailView(project: project)
                        } label: {
                            row(for: project)
                        }
                    }
                }
            }
            .navigationTitle("PC Chats")
        }
    }

    private func row(for project: PCProject) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(project.name).font(.body.weight(.medium))
                Spacer()
                Text(project.updatedAt.formatted(.relative(presentation: .named)))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            Text(project.lastMessagePreview)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .lineLimit(2)
            if !project.module.isEmpty {
                Text(project.module)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Color.accentColor)
            }
        }
        .padding(.vertical, 2)
    }

    private var emptyState: some View {
        VStack(spacing: 10) {
            Image(systemName: "laptopcomputer.and.iphone")
                .font(.system(size: 42))
                .foregroundStyle(.secondary)
            Text("No PC chats yet")
                .font(.headline)
            Text("Chats you have on your PC will show up here once it syncs them. Make sure Phone link is on in the PC's Settings.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - Detail (read-only thread)

private struct PCChatDetailView: View {
    let project: PCProject

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 14) {
                    ForEach(project.messages) { msg in
                        bubble(msg).id(msg.id)
                    }
                }
                .padding(12)
            }
            .onAppear {
                if let last = project.messages.last { proxy.scrollTo(last.id, anchor: .bottom) }
            }
        }
        .navigationTitle(project.name)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func bubble(_ msg: PCChatMessage) -> some View {
        HStack {
            if msg.isUser { Spacer(minLength: 40) }
            Text(msg.content)
                .foregroundStyle(msg.isUser ? .white : .primary)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(msg.isUser ? Color.accentColor : Color.gray.opacity(0.22))
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                .textSelection(.enabled)
            if !msg.isUser { Spacer(minLength: 40) }
        }
    }
}
