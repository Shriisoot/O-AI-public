//
//  DeviceIdentity.swift
//  O-AI Phone
//
//  Stable identity for THIS phone, matching the protocol:
//    deviceId  ->  "ios-<identifierForVendor>"   (PC uses "pc-<hash>")
//    type/platform -> "ios"
//

import UIKit

enum DeviceIdentity {
    private static let fallbackKey = "oai.deviceId.fallback"

    /// Stable per-device id, e.g. "ios-5F2C...". identifierForVendor can be nil
    /// briefly right after install, so we persist a UUID fallback to stay stable.
    static var deviceId: String {
        if let vendor = UIDevice.current.identifierForVendor?.uuidString {
            return "ios-" + vendor
        }
        let defaults = UserDefaults.standard
        if let saved = defaults.string(forKey: fallbackKey) {
            return "ios-" + saved
        }
        let fresh = UUID().uuidString
        defaults.set(fresh, forKey: fallbackKey)
        return "ios-" + fresh
    }

    /// "1.0 (1)" — shown in the device registry alongside the PC's app version.
    static var appVersion: String {
        let info = Bundle.main.infoDictionary
        let short = info?["CFBundleShortVersionString"] as? String ?? "1.0"
        let build = info?["CFBundleVersion"] as? String ?? "1"
        return "\(short) (\(build))"
    }

    /// The OS default device name (e.g. "iPhone"). iOS 16+ hides the user-set name
    /// without a special entitlement, so users can override this in the Devices tab.
    static var defaultName: String { UIDevice.current.name }
}
