//
//  OnDeviceLLM.swift
//  O-AI Phone
//
//  A small on-device brain for the phone's own assistant. Prefers Apple's
//  on-device model (FoundationModels, iOS 26+ on Apple-Intelligence devices) and
//  falls back to a fast built-in rule parser everywhere else — so "open instagram"
//  or "search pizza near me" still turns into a real action with no network and no
//  big model download.
//

import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

@MainActor
final class OnDeviceLLM {
    enum Backend: String {
        case appleOnDevice = "Apple on-device model"
        case ruleBased     = "Built-in parser"
    }

    private(set) var backend: Backend = .ruleBased

    init() {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            if case .available = SystemLanguageModel.default.availability {
                backend = .appleOnDevice
            }
        }
        #endif
    }

    /// Interpret free text as a single device action.
    func interpret(_ text: String) async -> DeviceAction {
        if let quick = Self.ruleParse(text) { return quick }   // unambiguous fast path
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *), backend == .appleOnDevice {
            if let a = await foundationInterpret(text) { return a }
        }
        #endif
        return .none
    }

    /// Optional free-form on-device answer (Apple model only; nil if unavailable).
    /// `userName` (if known, synced from the PC) lets it address the user personally.
    func chat(_ text: String, userName: String = "") async -> String? {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *), backend == .appleOnDevice {
            do {
                let session = LanguageModelSession()
                let who = userName.isEmpty ? "" : "The user's name is \(userName); use it naturally. "
                let prompt = """
                You are O-AI, a warm, concise voice assistant on the user's phone, connected to their PC. \
                Answer in 1–3 natural spoken sentences. Never mention being an AI model. \(who)\
                User said: \(text)
                """
                let r = try await session.respond(to: prompt)
                let c = r.content.trimmingCharacters(in: .whitespacesAndNewlines)
                return c.isEmpty ? nil : c
            } catch { return nil }
        }
        #endif
        return nil
    }

    /// A last-resort conversational reply that always returns something natural to say —
    /// used when neither the PC nor an Apple on-device model is available, so a voice
    /// chat never dead-ends. Deliberately human and brief (this is spoken aloud).
    static func smallTalk(_ raw: String, userName: String = "") -> String {
        let t = raw.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        func has(_ words: [String]) -> Bool { words.contains { t.contains($0) } }
        let comma = userName.isEmpty ? "" : ", \(userName)"

        if t.isEmpty { return "I'm listening\(comma) — what would you like to do?" }
        if has(["my name", "what's my name", "whats my name", "who am i"]) {
            return userName.isEmpty
                ? "I don't have your name yet — set it in O-AI on your PC and it'll sync over to me."
                : "You're \(userName), of course!"
        }
        if has(["how are you", "how's it going", "how are u", "how you doing"]) {
            return "I'm doing great, thanks for asking\(comma)! How are you?"
        }
        if has(["hello", "hey", "hi ", "yo ", "what's up", "whats up"]) || t == "hi" || t == "hey" {
            return "Hey\(comma)! Good to hear you. What can I help you with?"
        }
        if has(["your name", "who are you", "what are you"]) {
            return "I'm O-AI, your assistant. I can chat, and when your PC is online I can use its bigger model too."
        }
        if has(["connected to my phone", "connected to phone", "are you connected", "on my phone"]) {
            return "Yes — I'm running right here on your phone and linked to your PC through O-AI."
        }
        if has(["control my pc", "control my computer", "control the pc"]) {
            return "Yes — with your PC online I can open apps and search the web on it. Try 'open google' or 'open notepad'."
        }
        if has(["thank", "thanks", "thx"]) { return "Anytime! Happy to help." }
        if has(["bye", "goodbye", "see you", "good night", "goodnight"]) {
            return "Talk soon! I'm here whenever you need me."
        }
        if has(["joke", "make me laugh"]) {
            return "Why did the phone go to therapy? It lost its sense of a-drone. I'm here all week."
        }
        if has(["time"]) {
            let f = DateFormatter(); f.timeStyle = .short
            return "It's \(f.string(from: Date())) right now."
        }
        if has(["date", "today"]) {
            let f = DateFormatter(); f.dateStyle = .full
            return "Today is \(f.string(from: Date()))."
        }
        if has(["love you"]) { return "That's sweet — I'm glad I can help you out." }
        if t.hasSuffix("?") {
            return "Good question. For a detailed answer I'd lean on your PC's model — make sure it's online with Phone link on, and I'll get you a full response. Anything I can open or search in the meantime?"
        }
        return "Got it. I can open apps, search the web, or hand a bigger question to your PC's model when it's online. What would you like to do?"
    }

    // MARK: FoundationModels

    #if canImport(FoundationModels)
    @available(iOS 26.0, *)
    private func foundationInterpret(_ text: String) async -> DeviceAction? {
        let prompt = """
        Convert this phone command into ONE action. Reply with exactly one line:
        KIND | TARGET
        KIND ∈ {openApp, openURL, search, maps, call, message, none}.
        TARGET is the app name, url, search query, place, or phone number.
        Command: \(text)
        """
        do {
            let session = LanguageModelSession()
            let r = try await session.respond(to: prompt)
            return Self.parseKindLine(r.content)
        } catch { return nil }
    }
    #endif

    // MARK: Rule parser (mirrors the PC's intent parser)

    static func ruleParse(_ raw: String) -> DeviceAction? {
        let body = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        func after(_ pattern: String) -> String? {
            guard let r = body.range(of: pattern, options: [.regularExpression, .caseInsensitive]) else { return nil }
            let rest = String(body[r.upperBound...]).trimmingCharacters(in: .whitespaces)
            return rest.isEmpty ? nil : rest
        }
        if let q = after("^(?:search|google|look up|find)\\s+(?:for\\s+)?") { return DeviceAction(kind: .search, target: q) }
        if let q = after("^(?:play)\\s+")                                    { return DeviceAction(kind: .search, target: q + " song") }
        if let q = after("^(?:navigate to|directions to|take me to|map)\\s+"){ return DeviceAction(kind: .maps,   target: q) }
        if let q = after("^(?:call|dial)\\s+")                               { return DeviceAction(kind: .call,   target: q) }
        if let q = after("^(?:text|message|sms)\\s+")                        { return DeviceAction(kind: .message,target: q) }
        if let q = after("^(?:open|launch|start|go to|visit)\\s+") {
            let t = q.lowercased()
            if t.contains(".") && !t.contains(" ") { return DeviceAction(kind: .openURL, target: q) }
            return DeviceAction(kind: .openApp, target: q)
        }
        return nil
    }

    static func parseKindLine(_ s: String) -> DeviceAction? {
        let line = s.split(separator: "\n").first.map(String.init) ?? s
        let parts = line.split(separator: "|", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
        guard parts.count == 2, let kind = DeviceActionKind(rawValue: normalizeKind(parts[0])) else { return nil }
        if kind == .none { return DeviceAction.none }
        return DeviceAction(kind: kind, target: parts[1])
    }

    static func normalizeKind(_ k: String) -> String {
        switch k.lowercased() {
        case "openapp", "app":                      return "openApp"
        case "openurl", "url", "website", "web":    return "openURL"
        case "search", "google":                    return "search"
        case "maps", "map", "navigate", "directions": return "maps"
        case "call", "dial", "phone":               return "call"
        case "message", "text", "sms":              return "message"
        default:                                     return "none"
        }
    }
}
