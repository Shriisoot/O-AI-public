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
    func chat(_ text: String) async -> String? {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *), backend == .appleOnDevice {
            do {
                let session = LanguageModelSession()
                let r = try await session.respond(to: text)
                return r.content
            } catch { return nil }
        }
        #endif
        return nil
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
        if kind == .none { return .none }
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
