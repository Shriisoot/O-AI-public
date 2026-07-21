//
//  SetupNeededView.swift
//  O-AI Phone
//
//  Shown when the bundled GoogleService-Info.plist is still the placeholder we
//  ship. Guides the user through adding their own from the SAME Firebase project
//  the PC uses (that shared project is what makes phone<->PC work).
//

import SwiftUI

struct SetupNeededView: View {
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Label("Firebase not configured", systemImage: "exclamationmark.triangle.fill")
                        .font(.title2.bold())
                        .foregroundStyle(.orange)

                    Text("Add your project's GoogleService-Info.plist so this phone can reach the same Firebase project as your PC.")
                        .foregroundStyle(.secondary)

                    VStack(alignment: .leading, spacing: 14) {
                        step(1, "In the Firebase console, open the **same project** you configured on the PC (Settings → Privacy → O-AI Phone).")
                        step(2, "Add an **iOS app**. Use this app's bundle identifier as the iOS bundle ID.")
                        step(3, "Download **GoogleService-Info.plist**.")
                        step(4, "In Xcode, drag it into the **OAIPhone** group, replacing the placeholder (check *Copy items if needed*).")
                        step(5, "Rebuild and launch. You'll get the sign-in screen.")
                    }
                    .padding()
                    .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 14))

                    Text("Both devices signing into the same project + same account is what links them — no direct PC connection needed.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .padding()
            }
            .navigationTitle("Setup")
        }
    }

    private func step(_ n: Int, _ markdown: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text("\(n)")
                .font(.subheadline.bold())
                .foregroundStyle(.white)
                .frame(width: 26, height: 26)
                .background(Color.accentColor, in: Circle())
            Text(.init(markdown))
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
