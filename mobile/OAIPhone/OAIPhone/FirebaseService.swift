//
//  FirebaseService.swift
//  O-AI Phone
//
//  The whole phone-side protocol in one object:
//    • Auth   — sign in / up / out against the shared O-AI account.
//    • Devices— register this phone in users/{uid}/devices and heartbeat every ~20s
//               (online/lastSeen), exactly like the PC does.
//    • Messages— write a doc to users/{uid}/messages with toDevice:"desktop",
//               status:"pending"; the PC answers IN PLACE (reply/status/replyTs).
//               We keep a live snapshot listener so replies appear the instant the
//               PC's 5s poll writes them back.
//
//  See mobile/PROTOCOL.md for the field-by-field contract.
//

import Foundation
import FirebaseAuth
import FirebaseFirestore

@MainActor
final class FirebaseService: ObservableObject {

    // Auth / session
    @Published private(set) var user: User?
    @Published var authError: String?
    @Published private(set) var busy = false

    // Live data
    @Published private(set) var messages: [ChatMessage] = []
    @Published private(set) var devices: [DeviceInfo] = []
    @Published private(set) var projects: [PCProject] = []
    @Published private(set) var models: ModelsState = .empty
    @Published var lastCommandToast: String?
    @Published private(set) var sending = false

    /// Ticks every ~15s so online status re-evaluates even when no Firestore change fires
    /// (e.g. the PC silently went away and stopped heartbeating).
    @Published private(set) var clock = Date()
    private var clockTimer: Timer?

    /// Essential user data (name, memories) synced from the PC — so the phone knows the user.
    @Published private(set) var userProfile = UserProfile.empty

    /// The on-device brain — used in the background to carry out PC→phone commands
    /// ("open insta on my phone and message X") via Siri/Shortcuts or the small model.
    private let brain = OnDeviceLLM()

    // ── Clock-skew-immune presence ───────────────────────────────────────────────
    // We do NOT compare another device's self-reported `lastSeen` against THIS phone's
    // clock (if the PC's clock runs even a bit behind, every fresh heartbeat would look
    // stale → "always offline" while it still replies). Instead we record the phone-LOCAL
    // time at which we last saw each device's heartbeat value advance. A device is online
    // iff it claims online AND we've watched its heartbeat move recently — no cross-device
    // clock comparison at all.
    private var lastSeenMillis: [String: Double] = [:]      // device id → last lastSeen we saw
    private var heartbeatObservedAt: [String: Date] = [:]   // device id → phone-local time it last changed
    private static let onlineWindow: TimeInterval = 60       // no heartbeat move in 60s → offline
    private static let initialGrace: TimeInterval = 90       // first sighting: trust lastSeen if within 1.5× window

    /// True presence for a device, skew-immune (see above).
    func isDeviceOnline(_ d: DeviceInfo) -> Bool {
        guard d.online, let observed = heartbeatObservedAt[d.id] else { return false }
        return clock.timeIntervalSince(observed) < Self.onlineWindow
    }

    /// Is at least one desktop truly reachable right now?
    var pcOnline: Bool { devices.contains { $0.isDesktop && isDeviceOnline($0) } }

    /// The primary desktop (if any), preferring an online one.
    var primaryDesktop: DeviceInfo? {
        devices.filter { $0.isDesktop }.sorted { isDeviceOnline($0) && !isDeviceOnline($1) }.first
    }

    /// Fold a fresh devices snapshot into the skew-immune presence tracking.
    private func trackPresence(_ list: [DeviceInfo]) {
        let now = Date()
        let liveIds = Set(list.map { $0.id })
        for d in list {
            let cur = d.lastSeen.timeIntervalSince1970 * 1000
            if let prev = lastSeenMillis[d.id] {
                if cur != prev { heartbeatObservedAt[d.id] = now }   // heartbeat advanced → alive
            } else {
                // First sighting: seed from absolute age (used ONCE, generously) so a long-dead
                // device with a stale online:true shows offline promptly, while a live one — even
                // with a skewed clock within the grace window — shows online right away.
                // Not abs(age): a future-dated lastSeen (clock skew, clock set wrong) must NOT
                // read as fresh — only a genuinely recent-past heartbeat earns the grace period.
                let age = now.timeIntervalSince(d.lastSeen)
                heartbeatObservedAt[d.id] = (age >= 0 && age < Self.initialGrace) ? now : Date.distantPast
            }
            lastSeenMillis[d.id] = cur
        }
        // Forget devices that dropped out of the account entirely.
        lastSeenMillis = lastSeenMillis.filter { liveIds.contains($0.key) }
        heartbeatObservedAt = heartbeatObservedAt.filter { liveIds.contains($0.key) }
    }

    /// On returning to the foreground, give currently-fresh devices the benefit of the doubt
    /// so a live PC shows online immediately instead of waiting for its next heartbeat snapshot.
    /// Only re-seeds a device whose lastSeen is genuinely recent (within the onlineWindow) —
    /// never resurrects a stale device with no new evidence.
    private func reseedPresence() {
        let now = Date()
        for d in devices {
            let age = now.timeIntervalSince(d.lastSeen)
            if age >= 0 && age < Self.onlineWindow {
                heartbeatObservedAt[d.id] = now
            }
        }
    }

    // Lazy so simply constructing this object (which SwiftUI does even on the
    // pre-configure Setup screen) never touches Firebase before FirebaseApp.configure().
    private lazy var db = Firestore.firestore()
    private var authHandle: AuthStateDidChangeListenerHandle?
    private var messagesListener: ListenerRegistration?
    private var devicesListener: ListenerRegistration?
    private var projectsListener: ListenerRegistration?
    private var modelsListener: ListenerRegistration?
    private var userDataListener: ListenerRegistration?
    private var phoneCommandsListener: ListenerRegistration?
    private var handledCommands = Set<String>()
    private var heartbeatTimer: Timer?
    private var started = false

    var uid: String? { user?.uid }
    var isSignedIn: Bool { user != nil }
    var thisDeviceId: String { DeviceIdentity.deviceId }

    // MARK: Lifecycle

    /// Called once, after Firebase is configured, from the app's first appearance.
    func start() {
        guard !started else { return }
        started = true
        // Reflect any already-restored session and react to future changes.
        authHandle = Auth.auth().addStateDidChangeListener { [weak self] _, user in
            Task { @MainActor in self?.handleAuthChange(user) }
        }
    }

    private func handleAuthChange(_ user: User?) {
        self.user = user
        if user != nil {
            attachListeners()
            Task { await registerDevice() }
            startHeartbeat()
        } else {
            detachEverything()
        }
    }

    // MARK: Auth

    func signIn(email: String, password: String) {
        runAuth { try await Auth.auth().signIn(withEmail: email, password: password) }
    }

    func signUp(email: String, password: String) {
        runAuth { try await Auth.auth().createUser(withEmail: email, password: password) }
    }

    func signOut() {
        Task {
            await markOffline()
            do { try Auth.auth().signOut() }
            catch { authError = friendly(error) }
        }
    }

    private func runAuth(_ op: @escaping () async throws -> AuthDataResult) {
        busy = true
        authError = nil
        Task {
            do { _ = try await op() }            // handleAuthChange does the rest
            catch { authError = friendly(error) }
            busy = false
        }
    }

    // MARK: Devices  (users/{uid}/devices/{deviceId})

    private func devicesRef(_ uid: String) -> CollectionReference {
        db.collection("users").document(uid).collection("devices")
    }

    /// Full write (create-or-replace) — mirrors the PC's registerDevice/setDoc.
    func registerDevice() async {
        guard let uid = uid else { return }
        let data: [String: Any] = [
            "name": AppSettings.deviceName,
            "type": "ios",
            "platform": "ios",
            "appVersion": DeviceIdentity.appVersion,
            "online": true,
            "lastSeen": Date.nowMillis
        ]
        do { try await devicesRef(uid).document(thisDeviceId).setData(data) }
        catch { print("[oai] registerDevice failed: \(error.localizedDescription)") }
    }

    /// Lightweight update — mirrors the PC's heartbeat/updateDoc (online + lastSeen).
    private func heartbeat() async {
        guard let uid = uid else { return }
        do {
            try await devicesRef(uid).document(thisDeviceId)
                .updateData(["online": true, "lastSeen": Date.nowMillis])
        } catch {
            // Doc may not exist yet if register lost a race — recreate it.
            await registerDevice()
        }
    }

    private func markOffline() async {
        guard let uid = uid else { return }
        try? await devicesRef(uid).document(thisDeviceId)
            .updateData(["online": false, "lastSeen": Date.nowMillis])
    }

    // MARK: Messages  (users/{uid}/messages/{msgId})

    private func messagesRef(_ uid: String) -> CollectionReference {
        db.collection("users").document(uid).collection("messages")
    }

    /// Send a message to the PC. Writes exactly the phone-authored fields from the
    /// protocol; the PC fills in reply/status/replyTs on the same doc.
    func send(_ raw: String) {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let uid = uid, !text.isEmpty else { return }
        sending = true
        let data: [String: Any] = [
            "fromDevice": thisDeviceId,
            "fromName": AppSettings.deviceName,
            "toDevice": "desktop",          // literal — the PC only answers this
            "text": text,
            "status": "pending",
            "ts": Date.nowMillis
        ]
        var ref: DocumentReference?
        ref = messagesRef(uid).addDocument(data: data) { [weak self] error in
            Task { @MainActor in
                self?.sending = false
                if let error = error {
                    self?.authError = "Couldn't send: \(error.localizedDescription)"
                }
            }
        }
        _ = ref
    }

    // MARK: PC Projects  (users/{uid}/projects/{projectId}) — read-only mirror of the
    // PC's local chat history, pushed one-way by the desktop relay (main.js).

    private func projectsRef(_ uid: String) -> CollectionReference {
        db.collection("users").document(uid).collection("projects")
    }

    // MARK: Listeners

    private func attachListeners() {
        guard let uid = uid else { return }
        detachListeners()

        // All messages, ordered oldest→newest (single-field order needs no index).
        messagesListener = messagesRef(uid)
            .order(by: "ts")
            .addSnapshotListener { [weak self] snapshot, _ in
                guard let docs = snapshot?.documents else { return }
                let all = docs.map { ChatMessage(id: $0.documentID, data: $0.data()) }
                Task { @MainActor in
                    // Show only this phone's own conversation.
                    let mine = all.filter { $0.fromDevice == DeviceIdentity.deviceId }
                    self?.messages = mine.isEmpty ? all : mine
                }
            }

        devicesListener = devicesRef(uid)
            .addSnapshotListener { [weak self] snapshot, _ in
                guard let docs = snapshot?.documents else { return }
                let list = docs.map { DeviceInfo(id: $0.documentID, data: $0.data()) }
                Task { @MainActor in
                    self?.trackPresence(list)          // update skew-immune presence first
                    // Desktops first, then by name.
                    self?.devices = list.sorted {
                        if $0.isDesktop != $1.isDesktop { return $0.isDesktop }
                        return $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
                    }
                }
            }

        projectsListener = projectsRef(uid)
            .addSnapshotListener { [weak self] snapshot, _ in
                guard let docs = snapshot?.documents else { return }
                let list = docs.map { PCProject(id: $0.documentID, data: $0.data()) }
                Task { @MainActor in
                    self?.projects = list.sorted { $0.updatedAt > $1.updatedAt }
                }
            }

        // What models the PC has installed / loaded (single doc).
        modelsListener = db.collection("users").document(uid).collection("models").document("state")
            .addSnapshotListener { [weak self] snapshot, _ in
                guard let data = snapshot?.data() else { return }
                let state = ModelsState(data: data)
                Task { @MainActor in self?.models = state }
            }

        // Essential user data the PC shares (name + remembered facts) so the phone knows the user.
        userDataListener = db.collection("users").document(uid).collection("userData").document("profile")
            .addSnapshotListener { [weak self] snapshot, _ in
                guard let data = snapshot?.data() else { return }
                let profile = UserProfile(data: data)
                Task { @MainActor in self?.userProfile = profile }
            }

        // Commands the PC sends to control this phone. Single equality filter → no index.
        phoneCommandsListener = db.collection("users").document(uid).collection("phoneCommands")
            .whereField("status", isEqualTo: "pending")
            .addSnapshotListener { [weak self] snapshot, _ in
                guard let docs = snapshot?.documents else { return }
                let cmds = docs.map { PhoneCommand(id: $0.documentID, data: $0.data()) }
                Task { @MainActor in await self?.runPhoneCommands(cmds) }
            }
    }

    private func detachListeners() {
        messagesListener?.remove(); messagesListener = nil
        devicesListener?.remove(); devicesListener = nil
        projectsListener?.remove(); projectsListener = nil
        modelsListener?.remove(); modelsListener = nil
        userDataListener?.remove(); userDataListener = nil
        phoneCommandsListener?.remove(); phoneCommandsListener = nil
    }

    private func detachEverything() {
        detachListeners()
        stopHeartbeat()
        messages = []
        devices = []
        projects = []
        models = .empty
        userProfile = .empty
        lastSeenMillis.removeAll()
        heartbeatObservedAt.removeAll()
        handledCommands.removeAll()
    }

    // MARK: PC → phone control  (users/{uid}/phoneCommands)

    private func runPhoneCommands(_ cmds: [PhoneCommand]) async {
        guard let uid = uid else { return }
        for cmd in cmds where !handledCommands.contains(cmd.id) {
            // Only run commands addressed to this device (or broadcast). Prevents a second
            // signed-in phone (e.g. an iPad) from also executing an "on my phone" action.
            guard cmd.targets(thisDeviceId) else { continue }
            handledCommands.insert(cmd.id)

            // "assist" carries a raw natural-language task ("open insta and message X").
            // The background brain (Apple on-device model, else the rule parser) turns it
            // into a concrete action; the executor prefers a Siri Shortcut when one fits,
            // else opens the app/URL — everything iOS actually permits.
            let action: DeviceAction
            if cmd.type == "assist" {
                action = await brain.interpret(cmd.payload)
            } else {
                action = cmd.asAction
            }

            let (ok, detail): (Bool, String)
            if action.isNone {
                (ok, detail) = (false, "Couldn't work out how to do that on the phone.")
            } else {
                (ok, detail) = await DeviceActionExecutor.execute(action)
            }
            lastCommandToast = ok ? detail : "PC command failed: \(detail)"
            try? await db.collection("users").document(uid).collection("phoneCommands").document(cmd.id)
                .updateData(["status": ok ? "done" : "error", "result": detail, "doneTs": Date.nowMillis])
        }
    }

    // MARK: On-device conversation (voice fallback when the PC is unreachable)

    /// Always returns something to say. Tries the PC's model first when it's online;
    /// otherwise (or on timeout/empty) answers with the on-device brain so a voice
    /// conversation never dead-ends on "your PC didn't answer".
    func converse(_ text: String) async -> (reply: String, source: String) {
        if pcOnline {
            let pc = await sendAndAwaitReply(text, timeout: 25)
            let trimmed = pc.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty && !pc.hasPrefix("Your PC didn't answer") {
                return (pc, "PC")
            }
        }
        if let local = await brain.chat(text, userName: userProfile.firstName), !local.isEmpty {
            return (local, "on-device")
        }
        return (OnDeviceLLM.smallTalk(text, userName: userProfile.firstName), "on-device")
    }

    // MARK: Model switching  (phone → PC, users/{uid}/pcCommands)

    func requestModelSwitch(to model: ModelInfo) {
        guard let uid = uid else { return }
        let id = "cmd-\(Date.nowMillis)-\(Int.random(in: 0..<1_000_000))"
        db.collection("users").document(uid).collection("pcCommands").document(id).setData([
            "type": "load_model", "payload": model.path, "label": model.filename,
            "status": "pending", "ts": Date.nowMillis, "fromDevice": thisDeviceId,
        ])
    }

    // MARK: Voice — send one message and await the PC's reply on that doc

    func sendAndAwaitReply(_ raw: String, timeout: TimeInterval = 90) async -> String {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let uid = uid, !text.isEmpty else { return "" }
        let ref = messagesRef(uid).document()
        let data: [String: Any] = [
            "fromDevice": thisDeviceId, "fromName": AppSettings.deviceName, "toDevice": "desktop",
            "text": text, "status": "pending", "ts": Date.nowMillis,
        ]
        do { try await ref.setData(data) } catch { return "Couldn't reach Firebase." }

        return await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
            var finished = false
            var reg: ListenerRegistration?
            reg = ref.addSnapshotListener { snapshot, _ in
                guard !finished, let d = snapshot?.data() else { return }
                let status = d["status"] as? String ?? "pending"
                if status == "answered" || status == "error" {
                    finished = true
                    reg?.remove()
                    cont.resume(returning: (d["reply"] as? String) ?? "")
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + timeout) {
                if !finished {
                    finished = true
                    reg?.remove()
                    cont.resume(returning: "Your PC didn't answer in time. Make sure it's online with Phone link on.")
                }
            }
        }
    }

    // MARK: Heartbeat timer

    private func startHeartbeat() {
        stopHeartbeat()
        // Re-evaluate freshness against the real current time NOW — Timer's first fire is
        // 15s away, and without this a stale `clock` (frozen while backgrounded) would show
        // a since-departed PC as "online" for up to 15s after returning to the foreground.
        clock = Date()
        // ~20s cadence, matching the PC.
        // CRITICAL: these go on the run loop in .common mode, NOT via Timer.scheduledTimer.
        // scheduledTimer registers in .default mode only, which is SUSPENDED while the user
        // is dragging/scrolling a UIScrollView (the run loop switches to .tracking). A user
        // scrolling the chat list would silently stop this phone's heartbeat, the PC would
        // age it out, and both ends would show "disconnected" a minute or two into a session
        // — while the app looked perfectly alive. .common covers .default AND .tracking.
        let hb = Timer(timeInterval: 20, repeats: true) { [weak self] _ in
            Task { @MainActor in await self?.heartbeat() }
        }
        RunLoop.main.add(hb, forMode: .common)
        heartbeatTimer = hb
        // A separate, faster clock so "PC online?" re-evaluates from lastSeen freshness
        // even when nothing changes in Firestore (the PC just vanished).
        let ck = Timer(timeInterval: 15, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.clock = Date() }
        }
        RunLoop.main.add(ck, forMode: .common)
        clockTimer = ck
    }

    private func stopHeartbeat() {
        heartbeatTimer?.invalidate()
        heartbeatTimer = nil
        clockTimer?.invalidate()
        clockTimer = nil
    }

    // MARK: Scene phase (from the App)

    func onForeground() {
        guard isSignedIn else { return }
        clock = Date()                 // recompute "PC online?" against real time immediately
        reseedPresence()               // let a currently-fresh PC show online right away
        Task { await heartbeat() }
        startHeartbeat()
    }

    func onBackground() {
        stopHeartbeat()
        Task { await markOffline() }
    }

    /// Re-register after the user renames this device.
    func updateDeviceName(_ name: String) {
        AppSettings.deviceName = name
        Task { await registerDevice() }
    }

    // MARK: Errors

    private func friendly(_ error: Error) -> String {
        let ns = error as NSError
        if let code = AuthErrorCode(rawValue: ns.code) {
            switch code {
            case .invalidEmail:        return "That email address looks invalid."
            case .wrongPassword,
                 .invalidCredential:   return "Wrong email or password."
            case .userNotFound:        return "No account for that email — try Create account."
            case .emailAlreadyInUse:   return "That email is already registered — try Sign in."
            case .weakPassword:        return "Password is too weak (min 6 characters)."
            case .networkError:        return "Network error — check your connection."
            case .tooManyRequests:     return "Too many attempts — wait a moment and retry."
            default: break
            }
        }
        return ns.localizedDescription
    }
}
