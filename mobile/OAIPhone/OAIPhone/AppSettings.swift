//
//  AppSettings.swift
//  O-AI Phone
//
//  Small persisted preferences (currently just the phone's display name, which
//  the user can override since iOS hides the real device name).
//

import Foundation

enum AppSettings {
    private static let nameKey = "oai.deviceName"

    /// Display name written into users/{uid}/devices/{deviceId}.name.
    /// Defaults to the OS device name; user-editable in the Devices tab.
    static var deviceName: String {
        get { UserDefaults.standard.string(forKey: nameKey) ?? DeviceIdentity.defaultName }
        set {
            let trimmed = newValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty {
                UserDefaults.standard.removeObject(forKey: nameKey)
            } else {
                UserDefaults.standard.set(trimmed, forKey: nameKey)
            }
        }
    }
}
