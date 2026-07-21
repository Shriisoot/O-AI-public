# O-AI Phone ↔ PC — backend protocol (built on Windows, app to be built on macOS)

This is the contract the **iOS app** must follow to talk to the PC's O-AI. The PC side
(`core/integrations/firebase-sync.js` + `main.js` relay loop) is done and speaks exactly this.
Build the SwiftUI app on the Mac against this spec and the two halves will line up.

## Big picture
- **One Firebase project. One shared account.** The user signs in with the SAME email/password
  on the PC (Settings → Privacy → O-AI Phone) and on the iOS app.
- **Firebase is the relay.** The phone never connects to the PC directly (PC is behind NAT).
  The phone writes a message doc to Firestore; the PC (polling every 5 s) picks it up, answers
  with its loaded model via `llmChat`, and writes the reply back onto the same doc.
- **Gated:** the PC only answers when its **network toggle is ON** AND **Phone link is ON**
  (both in Settings). If either is off, messages sit `pending` until it's back on.

## Firebase console setup (the user does this once — see Settings → O-AI Phone → "Setup steps")
1. Create a Firebase project.
2. Authentication → enable **Email/Password**.
3. Firestore Database → create (production mode).
4. Firestore → Rules → paste the rules below → Publish.
5. Add a **Web app** → copy `apiKey` + `projectId` into the PC Settings.
6. For iOS: add an **iOS app** in the same project → download `GoogleService-Info.plist` →
   drop it into the Xcode project. (Same project = same data, so both devices share it.)

## Security rules (already provided in-app via the "Copy security rules" button)
```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{uid}/{document=**} {
      allow read, write: if request.auth != null && request.auth.uid == uid;
    }
  }
}
```
Every doc lives under the signed-in user's own `uid`; cross-account access is denied.

## Firestore data model (all under `users/{uid}/`)

### `users/{uid}/devices/{deviceId}`
Registry of every device on the account. The PC writes its own doc on sign-in + heartbeats
`online`/`lastSeen` every ~20 s. The iOS app should do the same for the phone.
```
{
  name:       string   // e.g. "Sankalp-PC" or "Sankalp's iPhone"
  type:       string   // "desktop" | "ios"
  platform:   string   // "win32" | "ios"
  appVersion: string
  online:     bool
  lastSeen:   number    // epoch millis
}
```
- PC deviceId format: `pc-<hash>`. iOS should use a stable id, e.g. `ios-<identifierForVendor>`.
- Show the device list in the app by reading this collection (the PC shows it too).

### `users/{uid}/messages/{msgId}`
The chat relay. **The phone creates the doc; the PC answers in place.**
```
{
  fromDevice: string   // the phone's deviceId
  fromName:   string   // phone display name (optional)
  toDevice:   "desktop"   // MUST be the literal string "desktop" so the PC picks it up
  text:       string   // the user's message
  status:     "pending"   // phone sets this; PC changes it to "answered" or "error"
  ts:         number    // epoch millis (used for ordering)
  // ---- the PC fills these in when it replies: ----
  reply:      string
  replyTs:    number
}
```

### iOS app flow (what to build on the Mac)
1. **Sign in** with FirebaseAuth (same account as PC).
2. **Register/heartbeat** the phone in `devices/`.
3. **Send a message:** add a doc to `messages/` with `toDevice:"desktop"`, `status:"pending"`,
   `text`, `ts`, `fromDevice`.
4. **Listen** on that doc (Firestore snapshot listener) — when `status` flips to `answered`,
   show `reply`. If `error`, show `reply` as the error text.
5. Optionally show which devices are `online` from the `devices/` collection.

> The PC only ever answers messages with `toDevice == "desktop"` and `status == "pending"`,
> ordered by `ts` ascending, ≤5 per poll. Keep messages small; the PC caps replies at ~800 tokens.

## PC side (already built & unit-verified on Windows; NOT runtime-verified — no Firebase creds here)
- `core/integrations/firebase-sync.js` — dependency-free REST (auth + Firestore typed-value I/O).
- `main.js` — IPC (`firebase-config-set/get`, `firebase-login/logout`, `firebase-devices`,
  `firebase-link-set`, `firebase-rules`) + the 5 s relay poll loop, resumed on boot, gated on
  `_networkAllowed()` + `phoneLink`, secrets via `_encSecret` (safeStorage), password never stored.
- Settings UI: Privacy → "O-AI Phone" (config, sign-in, device list, phone-link toggle).

## When you open this on the Mac
Point Claude Code here, read this file, then build the SwiftUI app: FirebaseAuth +
FirebaseFirestore SPM packages, a login screen, a chat screen using the `messages/` flow above,
and a devices screen from `devices/`. The backend won't need to change — just match this protocol.
