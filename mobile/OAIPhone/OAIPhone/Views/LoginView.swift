//
//  LoginView.swift
//  O-AI Phone
//
//  FirebaseAuth email/password sign-in. Use the SAME account you signed into on
//  the PC (Settings → Privacy → O-AI Phone) — same account = shared data.
//

import SwiftUI

struct LoginView: View {
    @EnvironmentObject private var service: FirebaseService

    @State private var email = ""
    @State private var password = ""
    @State private var isSignUp = false
    @FocusState private var focused: Field?

    private enum Field { case email, password }

    private var canSubmit: Bool {
        !email.trimmingCharacters(in: .whitespaces).isEmpty
            && password.count >= 6
            && !service.busy
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 24) {
                    header

                    VStack(spacing: 14) {
                        TextField("Email", text: $email)
                            .textContentType(.username)
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focused, equals: .email)
                            .submitLabel(.next)
                            .onSubmit { focused = .password }
                            .padding(14)
                            .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 12))

                        SecureField(isSignUp ? "Password (min 6 characters)" : "Password", text: $password)
                            .textContentType(isSignUp ? .newPassword : .password)
                            .focused($focused, equals: .password)
                            .submitLabel(.go)
                            .onSubmit { if canSubmit { submit() } }
                            .padding(14)
                            .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 12))
                    }

                    if let error = service.authError {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(.red)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    Button(action: submit) {
                        HStack {
                            if service.busy { ProgressView().tint(.white) }
                            Text(isSignUp ? "Create account" : "Sign in")
                                .fontWeight(.semibold)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(!canSubmit)

                    Button(isSignUp ? "Have an account? Sign in"
                                    : "Need an account? Create one") {
                        withAnimation { isSignUp.toggle(); service.authError = nil }
                    }
                    .font(.footnote)

                    Text("Sign in with the SAME O-AI account you used on the PC. Messages you send here are answered by the model running on your PC.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.top, 8)
                }
                .padding(24)
            }
            .navigationTitle(isSignUp ? "Create account" : "Sign in")
            .scrollDismissesKeyboard(.interactively)
        }
    }

    private var header: some View {
        VStack(spacing: 10) {
            Image(systemName: "bubble.left.and.text.bubble.right.fill")
                .font(.system(size: 52))
                .foregroundStyle(Color.accentColor)
            Text("O-AI Phone")
                .font(.largeTitle.bold())
            Text("Chat with the O-AI on your PC")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        .padding(.top, 24)
    }

    private func submit() {
        focused = nil
        let mail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        if isSignUp {
            service.signUp(email: mail, password: password)
        } else {
            service.signIn(email: mail, password: password)
        }
    }
}
