//
//  RootView.swift
//  O-AI Phone
//
//  Switches between the login screen and the signed-in tabs.
//  Tabs: Chat · Voice · PC Chats · Devices.
//  (The on-device model has no tab — it runs in the background to carry out
//   PC→phone commands and to answer voice when the PC is offline.)
//

import SwiftUI

struct RootView: View {
    @EnvironmentObject private var service: FirebaseService

    var body: some View {
        Group {
            if service.isSignedIn {
                TabView {
                    ChatView()
                        .tabItem { Label("Chat", systemImage: "bubble.left.and.bubble.right.fill") }
                    VoiceChatView()
                        .tabItem { Label("Voice", systemImage: "waveform") }
                    PCChatsView()
                        .tabItem { Label("PC Chats", systemImage: "laptopcomputer.and.iphone") }
                    DevicesView()
                        .tabItem { Label("Devices", systemImage: "desktopcomputer") }
                }
                .tint(OAITheme.violet)
                .overlay(alignment: .top) { commandToast }
            } else {
                LoginView()
            }
        }
        .animation(.default, value: service.isSignedIn)
    }

    /// Small banner when the PC drives an action on this phone.
    @ViewBuilder private var commandToast: some View {
        if let toast = service.lastCommandToast {
            Text(toast)
                .font(.footnote.weight(.medium))
                .padding(.horizontal, 16).padding(.vertical, 10)
                .glassCard(cornerRadius: 14)
                .padding(.top, 8)
                .transition(.move(edge: .top).combined(with: .opacity))
                .task(id: toast) {
                    try? await Task.sleep(nanoseconds: 3_500_000_000)
                    withAnimation { service.lastCommandToast = nil }
                }
        }
    }
}
