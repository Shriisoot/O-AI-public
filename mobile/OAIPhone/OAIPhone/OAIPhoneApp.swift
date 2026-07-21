//
//  OAIPhoneApp.swift
//  O-AI Phone
//
//  Entry point. Configures Firebase from the bundled GoogleService-Info.plist,
//  shows a premium loading screen while the session restores, then hands off to
//  the app UI. If the plist is still the placeholder we ship, we show a Setup
//  screen instead of crashing on a bogus config.
//
//  This app is the phone half of the O-AI phone<->PC relay described in
//  mobile/PROTOCOL.md. It talks to the SAME Firebase project as the PC:
//    - Auth: one shared email/password account.
//    - Firestore: users/{uid}/devices, messages, projects, models, phoneCommands.
//

import SwiftUI

@main
struct OAIPhoneApp: App {
    @StateObject private var service = FirebaseService()
    @Environment(\.scenePhase) private var scenePhase

    /// True once FirebaseApp.configure() ran against a real (non-placeholder) plist.
    private let configured: Bool
    @State private var booting = true

    init() {
        configured = FirebaseBootstrap.configureIfPossible()
    }

    var body: some Scene {
        WindowGroup {
            Group {
                if !configured {
                    SetupNeededView()
                } else if booting {
                    LoadingView()
                        .task {
                            service.start()
                            try? await Task.sleep(nanoseconds: 1_400_000_000)
                            withAnimation(.easeInOut(duration: 0.45)) { booting = false }
                        }
                } else {
                    RootView()
                        .environmentObject(service)
                        .transition(.opacity)
                }
            }
        }
        .onChange(of: scenePhase) { phase in
            guard configured else { return }
            switch phase {
            case .active:     service.onForeground()
            case .background: service.onBackground()
            default:          break
            }
        }
    }
}
