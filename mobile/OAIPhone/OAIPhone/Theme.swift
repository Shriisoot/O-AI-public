//
//  Theme.swift
//  O-AI Phone
//
//  One place for the app's premium look — colors, gradients, and reusable
//  styling. Everything reads from here so the app feels like one system.
//

import SwiftUI

enum OAITheme {
    // Core palette — indigo → violet → pink, with a cyan accent for "listening".
    static let indigo = Color(red: 0.40, green: 0.35, blue: 0.96)
    static let violet = Color(red: 0.62, green: 0.35, blue: 0.95)
    static let pink   = Color(red: 0.92, green: 0.38, blue: 0.80)
    static let cyan   = Color(red: 0.28, green: 0.78, blue: 0.98)

    static var brand: LinearGradient {
        LinearGradient(colors: [indigo, violet, pink],
                       startPoint: .topLeading, endPoint: .bottomTrailing)
    }
    static var brandSoft: LinearGradient {
        LinearGradient(colors: [indigo.opacity(0.9), violet.opacity(0.9)],
                       startPoint: .topLeading, endPoint: .bottomTrailing)
    }

    /// Full-screen ambient backdrop (adapts to light/dark).
    static func backdrop(_ scheme: ColorScheme) -> some View {
        ZStack {
            (scheme == .dark ? Color(white: 0.04) : Color(white: 0.97)).ignoresSafeArea()
            // soft brand glows in the corners
            Circle().fill(indigo.opacity(scheme == .dark ? 0.30 : 0.18))
                .frame(width: 420, height: 420).blur(radius: 120)
                .offset(x: -160, y: -260)
            Circle().fill(pink.opacity(scheme == .dark ? 0.24 : 0.14))
                .frame(width: 380, height: 380).blur(radius: 130)
                .offset(x: 170, y: 320)
        }
        .ignoresSafeArea()
    }
}

// MARK: - Reusable styling

extension View {
    /// Frosted card surface.
    func glassCard(cornerRadius: CGFloat = 20) -> some View {
        self
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(.white.opacity(0.12), lineWidth: 1)
            )
    }
}

/// Big, gradient, tappable primary button.
struct BrandButtonStyle: ButtonStyle {
    var enabled: Bool = true
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .fontWeight(.semibold)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 15)
            .foregroundStyle(.white)
            .background(
                enabled ? AnyShapeStyle(OAITheme.brand) : AnyShapeStyle(Color.gray.opacity(0.4)),
                in: RoundedRectangle(cornerRadius: 16, style: .continuous)
            )
            .shadow(color: enabled ? OAITheme.violet.opacity(0.4) : .clear, radius: 14, y: 6)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }
}
