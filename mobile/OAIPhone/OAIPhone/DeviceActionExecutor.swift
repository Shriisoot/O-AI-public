//
//  DeviceActionExecutor.swift
//  O-AI Phone
//
//  Runs a DeviceAction on THIS phone, within what iOS actually allows an app to do:
//  open URLs, web/Maps searches, tel:/sms:, known apps via their URL scheme, and
//  named Shortcuts (the supported way to "hand off to Siri/Shortcuts"). iOS does not
//  let an app silently launch arbitrary apps or run Siri in the background, so for an
//  unknown app we fall back to a web search rather than failing silently.
//

import UIKit

@MainActor
enum DeviceActionExecutor {

    /// Common app deep-link schemes. Try the app first; fall back to web if missing.
    private static let appSchemes: [String: String] = [
        "instagram": "instagram://", "youtube": "youtube://", "twitter": "twitter://", "x": "twitter://",
        "spotify": "spotify://", "whatsapp": "whatsapp://", "maps": "maps://", "google maps": "comgooglemaps://",
        "facebook": "fb://", "messenger": "fb-messenger://", "netflix": "nflx://", "gmail": "googlegmail://",
        "telegram": "tg://", "snapchat": "snapchat://", "tiktok": "snssdk1128://", "uber": "uber://",
        "reddit": "reddit://", "music": "music://", "apple music": "music://", "settings": "App-Prefs:",
        "calendar": "calshow://", "notes": "mobilenotes://", "photos": "photos-redirect://",
        "phone": "tel://", "mail": "message://", "safari": "https://www.google.com",
    ]

    @discardableResult
    static func execute(_ action: DeviceAction) async -> (ok: Bool, detail: String) {
        switch action.kind {
        case .openURL:
            return await open(normalizedURL(action.target), label: action.target)
        case .search:
            return await open(searchURL(action.target), label: "“\(action.target)”")
        case .maps:
            let q = encoded(action.target)
            return await open(URL(string: "http://maps.apple.com/?q=\(q)"), label: "Maps")
        case .call:
            let digits = action.target.filter { $0.isNumber || $0 == "+" }
            return await open(URL(string: "tel://\(digits)"), label: "call")
        case .message:
            let digits = action.target.filter { $0.isNumber || $0 == "+" }
            return await open(URL(string: "sms:\(digits)"), label: "Messages")
        case .shortcut:
            let name = encoded(action.target)
            return await open(URL(string: "shortcuts://run-shortcut?name=\(name)"), label: "Shortcut")
        case .openApp:
            return await openApp(action.target)
        case .speak, .none:
            return (false, "Nothing to open")
        }
    }

    // MARK: helpers

    private static func openApp(_ name: String) async -> (ok: Bool, detail: String) {
        let key = name.lowercased().trimmingCharacters(in: .whitespaces)
        if let scheme = appSchemes[key], let url = URL(string: scheme), await tryOpen(url) {
            return (true, "Opened \(name)")
        }
        if let web = searchURL(name), await tryOpen(web) {
            return (true, "Couldn’t open the \(name) app — searched the web instead")
        }
        return (false, "Couldn’t open \(name)")
    }

    private static func open(_ url: URL?, label: String) async -> (ok: Bool, detail: String) {
        guard let url else { return (false, "Invalid target") }
        let ok = await tryOpen(url)
        return (ok, ok ? "Opened \(label)" : "Couldn’t open \(label)")
    }

    private static func tryOpen(_ url: URL) async -> Bool {
        await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            UIApplication.shared.open(url, options: [:]) { c.resume(returning: $0) }
        }
    }

    private static func searchURL(_ q: String) -> URL? {
        URL(string: "https://www.google.com/search?q=\(encoded(q))")
    }

    private static func encoded(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
    }

    private static func normalizedURL(_ s: String) -> URL? {
        var t = s.trimmingCharacters(in: .whitespaces)
        if !t.lowercased().hasPrefix("http") { t = "https://" + t }
        return URL(string: t)
    }
}
