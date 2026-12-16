# O-AI Phone (iOS)

SwiftUI app — the **phone half** of the O-AI phone↔PC relay described in
[`../PROTOCOL.md`](../PROTOCOL.md). It talks to the SAME Firebase project the PC's
O-AI uses: you sign in with the same account, send a message, and the model
running on your PC answers it through Firestore. No direct PC connection needed —
Firebase is the middleman.

Built against the already-shipped PC backend (`core/integrations/firebase-sync.js`
+ `main.js` relay loop) — field-for-field to that protocol.

## Features

- **Chat** — message the model on your PC (the `messages/` relay). While the PC is
  offline the chat says so plainly instead of spinning forever.
- **Action commands** — say/type "open google", "search cat videos", "open notepad"
  and the PC opens it (via the desktop's `shell`/app-launch). Add "on my phone"
  ("open instagram on my phone and message mom") and the PC hands the whole natural-
  language task to the phone's **background brain**, which carries out what iOS allows
  (Siri Shortcuts / app URL schemes / web).
- **Voice** — a premium hands-free mode: you speak (on-device speech with punctuation),
  it answers out loud in the most natural voice your device has, with an animated orb
  that reacts to your voice. **It always replies:** the PC's model when it's online,
  otherwise the phone's own on-device brain — so a conversation never dead-ends.
- **PC Chats** — read-only browse of the PC's real chat history (`projects/`).
- **Models** — see the models installed on the PC and switch which one is loaded
  (writes a `pcCommands` doc; the PC loads it and re-publishes state).
- **Background brain (no tab)** — Apple's on-device model on iOS 26 where available,
  else a built-in parser. It has no screen of its own; it runs behind the scenes to
  carry out PC→phone commands and to answer voice when the PC is unreachable.
- **Premium loading screen** + a cohesive themed UI (`Theme.swift`).

### Most realistic voice
The app auto-selects the highest-quality English voice **installed** on the device, then
speaks **sentence by sentence with real prosody** — pitch/rate vary per sentence, questions
lift at the end, exclamations get more energy, and there are natural pauses between
sentences instead of one flat monotone block.

For the truly natural neural voices, download a *Premium* (or *Enhanced*) voice once, in
**Settings → Accessibility → Spoken Content → Voices → English** — the app uses it
automatically the next time it speaks. This is the single biggest upgrade to how human it
sounds; iOS ships only a compact voice by default.

### Barge-in — it stops talking when you start
While the assistant is speaking, the mic stays live with **echo cancellation** (the audio
session runs `.playAndRecord` in `.voiceChat` mode, so its own voice is cancelled out of the
input). When it hears *you* start talking, it stops mid-sentence and immediately starts
listening — just interrupt it like a person.

### "Is the PC online?" — heartbeat-observed, not clock-compared
Presence deliberately does **not** compare the PC's self-reported `lastSeen` against the
phone's clock: if the two machines' clocks differ by even a minute, every fresh heartbeat
would look "stale" and the PC would read as offline forever *while still replying* — the
exact bug this replaced. Instead the phone records the **phone-local time it last watched a
device's heartbeat value change**. A device is online iff it claims online *and* its
heartbeat has moved in the last 60 s. That is immune to clock skew, and a closed PC/Mac ages
out within about a minute.

Each machine registers under its own device id, so a Windows PC and a MacBook are separate
rows — only the one that is actually running shows as online.

### Shared memory across PC · Mac · phone
The desktop publishes the essentials — your **name** and your **saved memories** — to
`users/{uid}/userData/profile`, and every signed-in machine merges that back into its own
local store. So a name set on the Windows PC shows up on the Mac and on the phone, and the
model greets you by name and answers "what's my name?" on any of them. Memories are merged
as a union (never clobbered), and the name is last-writer-wins.

The relay also gives the PC model a proper system prompt, so when you message it from the
phone it knows it's O-AI, knows it is *currently connected to your phone*, and knows it can
really open apps/websites on the PC — instead of replying that it's "just a chatbot".

### iOS sandbox reality (important)
An iOS app can open URLs, web/Maps searches, `tel:`/`sms:`, known apps via their URL
scheme, and named Shortcuts — but it **cannot silently launch arbitrary apps or invoke
Siri in the background**. So "control the phone" covers the first set; for anything
else the Assistant falls back to a web search rather than failing silently. Also, the
phone can only *act* on a PC command while the app is in the foreground.

## What's here

```
OAIPhone.xcodeproj          Xcode project (Firebase added via Swift Package Manager)
OAIPhone/
  OAIPhoneApp.swift         @main — configure Firebase, loading screen, route to app
  FirebaseBootstrap.swift   Safe FirebaseApp.configure() (skips placeholder plist)
  FirebaseService.swift     Auth, devices, messages, projects, models, phoneCommands
  Models.swift              Firestore doc mirrors + DeviceAction / ModelInfo / PhoneCommand
  DeviceIdentity.swift      "ios-<identifierForVendor>", app version
  AppSettings.swift         Editable device display name
  Theme.swift               Colors, gradients, reusable styling (the premium look)
  SpeechManager.swift       On-device STT (SFSpeechRecognizer) + TTS (AVSpeechSynthesizer)
  OnDeviceLLM.swift         FoundationModels (iOS 26) + rule-based fallback → DeviceAction
  DeviceActionExecutor.swift Runs a DeviceAction within iOS limits (open URL/app/maps/…)
  Views/
    RootView.swift          Tabs: Chat · Voice · PC Chats · Devices
    LoadingView.swift       Animated premium splash
    LoginView.swift         Email/password sign in / create account
    ChatView.swift          The messages/ flow as a chat
    VoiceChatView.swift     Premium hands-free voice conversation (animated orb)
    PCChatsView.swift       Read-only browser for the PC's projects/ (real chat history)
    ModelsView.swift        List PC models + switch the loaded one
    DevicesView.swift       devices/ registry + Models link + rename + sign out
    SetupNeededView.swift   Shown until you add a real GoogleService-Info.plist
  GoogleService-Info.plist  Your local Firebase config (not included; see setup below)
```

## Firestore collections (all under `users/{uid}/`)

| Collection | Direction | Purpose |
|---|---|---|
| `messages/` | phone → PC (PC answers in place) | chat + action commands |
| `devices/` | both | device registry + online/lastSeen heartbeat |
| `projects/` | PC → phone (read-only) | PC's real chat history |
| `models/state` | PC → phone (read-only) | installed + loaded models |
| `userData/profile` | PC ↔ PC, → phone | shared name + memories (merged on every device) |
| `pcCommands/` | phone → PC | control the PC (switch model) |
| `phoneCommands/` | PC → phone | control the phone (open app/search/…) |

Every relay query uses a **single** equality filter (`status == 'pending'`) with no
`orderBy`, so nothing needs a hand-created Firestore composite index. (The original
two-filter + `orderBy` query silently 400'd without one — that was the "waiting for
your desktop to reply" bug.)

## One-time setup

You need the **same Firebase project** your PC uses (PC: Settings → Privacy →
O-AI Phone). In the [Firebase console](https://console.firebase.google.com):

1. Open that project. (Auth → Email/Password should already be enabled, and the
   Firestore rules from `PROTOCOL.md` already published — the PC setup did this.)
2. **Add an iOS app.** For the iOS bundle ID, use this project's bundle
   identifier: **`com.oai.phone`**
   (or change it in Xcode → target *OAIPhone* → Signing & Capabilities, and use
   your value in Firebase instead — the two must match).
3. Download **`GoogleService-Info.plist`**.
4. In Xcode, drag it into the **`OAIPhone`** group. This repository does not ship
   a real configuration file. Tick *Copy items if needed*, target *OAIPhone*,
   and keep the downloaded file untracked.

Until you do step 4, the app shows a **Setup** screen instead of trying to
connect with fake credentials.

## Build & run

Requires Xcode 15+ (built and verified on Xcode 26).

```bash
open OAIPhone.xcodeproj
```

- Xcode auto-resolves the Firebase SPM packages on first open (Firebase 11.x:
  FirebaseCore, FirebaseAuth, FirebaseFirestore).
- Pick a Simulator or your device, press **Run**.
- To run on a physical device, set your Team under *Signing & Capabilities*
  (automatic signing).

CLI build (what CI / this repo used to validate):

```bash
xcodebuild build -project OAIPhone.xcodeproj -scheme OAIPhone \
  -destination 'platform=iOS Simulator,name=iPhone 17'
```

## Using it

1. **Sign in** with the same O-AI account as the PC.
2. On the PC: make sure the **network toggle is ON** and **Phone link is ON**
   (Settings → Privacy → O-AI Phone). The PC only answers when both are on.
3. **Chat** tab → send a message. It's written to `messages/` as
   `{ toDevice:"desktop", status:"pending" }`; the PC's 5 s poll answers in place,
   and the reply appears the instant `status` flips to `answered`.
   Errors come back as a red bubble.
4. **Devices** tab → see this phone + the PC (online/offline, last seen),
   rename this phone, or sign out.

## How it maps to the protocol

| Protocol (`PROTOCOL.md`)                                   | Where in the app |
|-----------------------------------------------------------|------------------|
| Sign in (shared account)                                  | `FirebaseService.signIn/signUp` |
| Register + heartbeat in `devices/` (`online`/`lastSeen` ~20 s) | `registerDevice` / `heartbeat` (`Timer`) + scene-phase hooks |
| `deviceId` = `ios-<identifierForVendor>`, `type`/`platform` = `ios` | `DeviceIdentity` |
| Send `{ fromDevice, toDevice:"desktop", text, status:"pending", ts }` | `FirebaseService.send` |
| Listen for `status → answered` / `error`, show `reply`    | messages snapshot listener → `ChatView` |
| Show `devices/` list                                      | `DevicesView` |

Timestamps (`ts`, `lastSeen`, `replyTs`) are epoch **millis as integers** —
matching the PC's `Date.now()`.

## Notes

- **Never commit your real `GoogleService-Info.plist`** — it identifies your
  project. The one in the repo is a harmless placeholder.
- iOS 16+ hides the real device name, so the phone's name defaults to the model
  ("iPhone"); rename it in the Devices tab.
- Firestore offline persistence is on by default, so recent chats show instantly
  on relaunch.
