//
//  FirebaseBootstrap.swift
//  O-AI Phone
//
//  Wraps FirebaseApp.configure() so we never call it with our shipped placeholder
//  plist (which would let the app "run" but silently fail every network call).
//

import Foundation
import FirebaseCore

enum FirebaseBootstrap {
    /// Configures Firebase iff a real GoogleService-Info.plist is present.
    /// Returns false when the plist is missing or still the placeholder we ship,
    /// so the app can show a Setup screen instead.
    @discardableResult
    static func configureIfPossible() -> Bool {
        guard let path = Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist"),
              let dict = NSDictionary(contentsOfFile: path),
              let projectId = dict["PROJECT_ID"] as? String,
              let apiKey = dict["API_KEY"] as? String,
              !projectId.isEmpty, !apiKey.isEmpty,
              !isPlaceholder(projectId), !isPlaceholder(apiKey)
        else {
            return false
        }

        if FirebaseApp.app() == nil {
            FirebaseApp.configure()
        }
        return true
    }

    private static func isPlaceholder(_ value: String) -> Bool {
        let v = value.uppercased()
        return v.contains("REPLACE_ME") || v.contains("YOUR_") || v.contains("PLACEHOLDER")
    }
}
