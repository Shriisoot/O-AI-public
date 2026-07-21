//
//  LoadingView.swift
//  O-AI Phone
//
//  Premium launch/splash screen: an animated O-AI mark over an ambient brand
//  backdrop. Shown briefly on cold start while Firebase restores the session.
//

import SwiftUI

struct LoadingView: View {
    @Environment(\.colorScheme) private var scheme
    @State private var appear = false
    @State private var spin = false
    @State private var pulse = false

    var body: some View {
        ZStack {
            OAITheme.backdrop(scheme)

            VStack(spacing: 26) {
                ZStack {
                    Circle()
                        .fill(OAITheme.brand)
                        .frame(width: 150, height: 150)
                        .blur(radius: 40)
                        .opacity(pulse ? 0.85 : 0.5)

                    Circle()
                        .trim(from: 0, to: 0.7)
                        .stroke(OAITheme.brand, style: StrokeStyle(lineWidth: 5, lineCap: .round))
                        .frame(width: 118, height: 118)
                        .rotationEffect(.degrees(spin ? 360 : 0))

                    Text("O")
                        .font(.system(size: 62, weight: .heavy, design: .rounded))
                        .foregroundStyle(OAITheme.brand)
                        .scaleEffect(pulse ? 1.06 : 0.98)
                }
                .scaleEffect(appear ? 1 : 0.7)
                .opacity(appear ? 1 : 0)

                VStack(spacing: 6) {
                    Text("O-AI Phone")
                        .font(.title.bold())
                    Text("Connecting to your PC")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .opacity(appear ? 1 : 0)
                .offset(y: appear ? 0 : 12)
            }
        }
        .onAppear {
            withAnimation(.spring(response: 0.6, dampingFraction: 0.7)) { appear = true }
            withAnimation(.linear(duration: 1.1).repeatForever(autoreverses: false)) { spin = true }
            withAnimation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true)) { pulse = true }
        }
    }
}
