//
//  Models.swift
//  O-AI Phone
//
//  Swift mirrors of the Firestore docs defined in mobile/PROTOCOL.md.
//  Timestamps (ts / lastSeen / replyTs) are epoch MILLIS stored as integers —
//  the PC writes Date.now(), so we read them as numbers and divide by 1000.
//

import Foundation

// MARK: - Device  (users/{uid}/devices/{deviceId})

struct DeviceInfo: Identifiable, Equatable {
    let id: String          // doc id == deviceId, e.g. "pc-abc" / "ios-…"
    let name: String
    let type: String        // "desktop" | "ios"
    let platform: String    // "win32" | "ios"
    let appVersion: String
    let online: Bool
    let lastSeen: Date

    init(id: String, data: [String: Any]) {
        self.id = id
        self.name = data["name"] as? String ?? id
        self.type = data["type"] as? String ?? "?"
        self.platform = data["platform"] as? String ?? "?"
        self.appVersion = data["appVersion"] as? String ?? ""
        self.online = data["online"] as? Bool ?? false
        self.lastSeen = Date(millis: data["lastSeen"])
    }

    var isDesktop: Bool { type == "desktop" }

    /// A device counts as online only if it *claims* to be online AND its heartbeat is
    /// fresh. Both the PC and phone heartbeat every ~20s, so anything older than this
    /// window means the app was closed / crashed / lost network — even though the last
    /// `online:true` it wrote is still sitting in Firestore. This is what makes the phone
    /// stop saying "connected" the moment the PC app is actually gone.
    static let freshnessWindow: TimeInterval = 50

    func isOnline(asOf now: Date = Date()) -> Bool {
        online && now.timeIntervalSince(lastSeen) < DeviceInfo.freshnessWindow
    }

    /// Human "last seen 2m ago" for offline devices.
    func lastSeenText(asOf now: Date = Date()) -> String {
        let secs = max(0, now.timeIntervalSince(lastSeen))
        if secs < 60 { return "just now" }
        if secs < 3600 { return "\(Int(secs / 60))m ago" }
        if secs < 86400 { return "\(Int(secs / 3600))h ago" }
        return "\(Int(secs / 86400))d ago"
    }

    /// Platform → friendly OS label for the Devices list.
    var platformLabel: String {
        switch platform {
        case "darwin": return "macOS"
        case "win32":  return "Windows"
        case "linux":  return "Linux"
        case "ios":    return "iOS"
        default:       return platform
        }
    }
}

// MARK: - Message  (users/{uid}/messages/{msgId})

enum MessageStatus: String {
    case pending, answered, error
}

struct ChatMessage: Identifiable, Equatable {
    let id: String
    let fromDevice: String
    let text: String        // the user's message
    let status: MessageStatus
    let reply: String?      // filled in by the PC
    let ts: Date
    let replyTs: Date?

    init(id: String, data: [String: Any]) {
        self.id = id
        self.fromDevice = data["fromDevice"] as? String ?? ""
        self.text = data["text"] as? String ?? ""
        self.status = MessageStatus(rawValue: data["status"] as? String ?? "pending") ?? .pending
        let rawReply = data["reply"] as? String
        self.reply = (rawReply?.isEmpty == false) ? rawReply : nil
        self.ts = Date(millis: data["ts"])
        if let ms = ChatMessage.millis(data["replyTs"]), ms > 0 {
            self.replyTs = Date(timeIntervalSince1970: ms / 1000.0)
        } else {
            self.replyTs = nil
        }
    }

    /// A reply that came back (answered or error carries text in `reply` too).
    var hasReply: Bool { reply != nil }

    fileprivate static func millis(_ any: Any?) -> Double? {
        if let n = any as? NSNumber { return n.doubleValue }
        if let d = any as? Double { return d }
        if let i = any as? Int { return Double(i) }
        return nil
    }
}

// MARK: - PC Project  (users/{uid}/projects/{projectId})
// Mirrors the PC's actual chat history (store.projects[] in main.js) — pushed
// one-way (PC -> cloud) by the desktop relay. Read-only on the phone.

struct PCChatMessage: Identifiable, Equatable {
    let id = UUID()
    let role: String        // "user" | "assistant" | "system"
    let content: String

    init?(raw: Any) {
        guard let dict = raw as? [String: Any] else { return nil }
        self.role = dict["role"] as? String ?? "assistant"
        self.content = dict["content"] as? String ?? ""
    }

    var isUser: Bool { role == "user" }
}

struct PCProject: Identifiable, Equatable {
    let id: String
    let name: String
    let module: String
    let messages: [PCChatMessage]
    let updatedAt: Date

    init(id: String, data: [String: Any]) {
        self.id = id
        self.name = data["name"] as? String ?? "Untitled"
        self.module = data["module"] as? String ?? ""
        let rawMessages = data["messages"] as? [Any] ?? []
        self.messages = rawMessages.compactMap { PCChatMessage(raw: $0) }
        self.updatedAt = Date(millis: data["updatedAt"])
    }

    static func == (lhs: PCProject, rhs: PCProject) -> Bool {
        lhs.id == rhs.id && lhs.updatedAt == rhs.updatedAt && lhs.messages.count == rhs.messages.count
    }

    var lastMessagePreview: String {
        messages.last?.content.trimmingCharacters(in: .whitespacesAndNewlines) ?? "No messages yet"
    }
}

// MARK: - Device action  (shared by the on-device agent + phoneCommands executor)

enum DeviceActionKind: String {
    case openURL, search, openApp, maps, call, message, shortcut, speak, none
}

struct DeviceAction: Equatable {
    let kind: DeviceActionKind
    let target: String
    var say: String? = nil

    static let none = DeviceAction(kind: .none, target: "")
    var isNone: Bool { kind == .none }
}

// MARK: - Model registry  (users/{uid}/models/state — published by the PC)

struct ModelInfo: Identifiable, Equatable {
    var id: String { path.isEmpty ? filename : path }
    let filename: String
    let path: String
    let sizeBytes: Int64

    var displayName: String {
        filename.replacingOccurrences(of: ".gguf", with: "")
    }
    var sizeLabel: String {
        sizeBytes > 0 ? ByteCountFormatter.string(fromByteCount: sizeBytes, countStyle: .file) : ""
    }
}

struct ModelsState: Equatable {
    let installed: [ModelInfo]
    let loadedPath: String
    let loadedName: String
    let updatedAt: Date

    static let empty = ModelsState(installed: [], loadedPath: "", loadedName: "", updatedAt: .distantPast)

    private init(installed: [ModelInfo], loadedPath: String, loadedName: String, updatedAt: Date) {
        self.installed = installed; self.loadedPath = loadedPath
        self.loadedName = loadedName; self.updatedAt = updatedAt
    }

    init(data: [String: Any]) {
        let raw = data["installed"] as? [[String: Any]] ?? []
        self.installed = raw.map {
            ModelInfo(filename: $0["filename"] as? String ?? "model.gguf",
                      path: $0["path"] as? String ?? "",
                      sizeBytes: ($0["sizeBytes"] as? NSNumber)?.int64Value ?? 0)
        }
        self.loadedPath = data["loadedPath"] as? String ?? ""
        self.loadedName = data["loadedName"] as? String ?? ""
        self.updatedAt = Date(millis: data["updatedAt"])
    }

    func isLoaded(_ model: ModelInfo) -> Bool {
        !loadedPath.isEmpty && (model.path == loadedPath || model.filename == loadedName)
    }
}

// MARK: - Phone command  (users/{uid}/phoneCommands/{id} — PC controls the phone)

struct PhoneCommand: Identifiable, Equatable {
    let id: String
    let type: String
    let payload: String
    let label: String
    let status: String
    let toDevice: String     // "" = any phone; otherwise the specific ios-… device id
    let ts: Date

    init(id: String, data: [String: Any]) {
        self.id = id
        self.type = data["type"] as? String ?? ""
        self.payload = data["payload"] as? String ?? ""
        self.label = data["label"] as? String ?? ""
        self.status = data["status"] as? String ?? "pending"
        self.toDevice = data["toDevice"] as? String ?? ""
        self.ts = Date(millis: data["ts"])
    }

    /// Is this command meant for the given device? Empty target = broadcast to any phone.
    func targets(_ deviceId: String) -> Bool { toDevice.isEmpty || toDevice == deviceId }

    var asAction: DeviceAction {
        switch type {
        case "open_url":  return DeviceAction(kind: .openURL,  target: payload)
        case "search":    return DeviceAction(kind: .search,   target: payload)
        case "open_app":  return DeviceAction(kind: .openApp,  target: payload)
        case "maps":      return DeviceAction(kind: .maps,     target: payload)
        case "call":      return DeviceAction(kind: .call,     target: payload)
        case "message":   return DeviceAction(kind: .message,  target: payload)
        case "shortcut":  return DeviceAction(kind: .shortcut, target: payload)
        case "speak":     return DeviceAction(kind: .speak,    target: payload)
        default:          return .none
        }
    }
}

// MARK: - User profile  (users/{uid}/userData/profile — published by the PC)
// The "essential data of the user" the PC shares so the phone knows who it's talking to
// (name + a few remembered facts). Kept small and non-sensitive.

/// Neural-voice config the PC shares (its own OpenAI key) so the phone can speak with a real
/// human voice instead of the robotic on-device synthesizer. Nil when the PC has no key set.
struct VoiceConfig: Equatable {
    let provider: String   // "openai"
    let key: String
    let name: String       // e.g. "nova", "shimmer"
    let model: String      // e.g. "gpt-4o-mini-tts"
    var isUsable: Bool { provider == "openai" && !key.isEmpty }
}

struct UserProfile: Equatable {
    let name: String
    let memories: [String]
    let email: String
    let updatedAt: Date
    let voice: VoiceConfig?

    static let empty = UserProfile(name: "", memories: [], email: "", updatedAt: .distantPast, voice: nil)

    private init(name: String, memories: [String], email: String, updatedAt: Date, voice: VoiceConfig?) {
        self.name = name; self.memories = memories; self.email = email; self.updatedAt = updatedAt; self.voice = voice
    }

    init(data: [String: Any]) {
        self.name = (data["userName"] as? String ?? data["name"] as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let raw = data["memories"] as? [Any] ?? []
        self.memories = raw.compactMap { item in
            if let s = item as? String { return s }
            if let m = item as? [String: Any] { return m["text"] as? String }
            return nil
        }.filter { !$0.isEmpty }
        self.email = data["email"] as? String ?? ""
        self.updatedAt = Date(millis: data["updatedAt"])
        if let v = data["voice"] as? [String: Any],
           let key = (v["key"] as? String), !key.isEmpty {
            self.voice = VoiceConfig(provider: v["provider"] as? String ?? "openai",
                                     key: key,
                                     name: v["name"] as? String ?? "nova",
                                     model: v["model"] as? String ?? "gpt-4o-mini-tts")
        } else {
            self.voice = nil
        }
    }

    var hasName: Bool { !name.isEmpty }
    /// A compact greeting-friendly first name.
    var firstName: String { name.split(separator: " ").first.map(String.init) ?? name }
}

// MARK: - Helpers

extension Date {
    /// Build a Date from a Firestore epoch-millis value (Int/Double/NSNumber).
    init(millis any: Any?) {
        let ms = ChatMessage.millis(any) ?? 0
        self = Date(timeIntervalSince1970: ms / 1000.0)
    }

    /// Current time as epoch millis (Int) — matches JS `Date.now()` on the PC.
    static var nowMillis: Int { Int(Date().timeIntervalSince1970 * 1000) }
}
