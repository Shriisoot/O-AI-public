# O-AI — Build Progress

> What has actually been built, how far along each part is, and how much of it has been proven to work.
> Snapshot: master @ `2ea8102` (last commit 2026-10-06). 265 commits since the first on 2026-06-21.

This file is about **progress and status**. For the full feature manifest see [`O-AI.md`](O-AI.md) (written at `b1769e0`, before the UI rebuild and the Instagram work below — where the two disagree, this file and the code win).

---

## 1. At a glance

| | |
|---|---|
| **What it is** | A local-first AI assistant for Windows (Electron) that talks, acts on your PC, remembers you, and — via a spare Instagram account — can call you, answer your calls and reply to your DMs. Plus **O-AI Studio**, a platform that designs and trains custom models. |
| **Size** | `main.js` ≈ 7.8k lines · `src/index.html` ≈ 11.2k lines · `core/` ≈ 27 modules · `src/ui/` (new design layer) · Chrome extension · iOS companion (backend side) |
| **Tests** | **2,067 passing across 39 suites**, 0 failing; a release gate blocks on any failure |
| **Design system** | "Console": warm black + paper + one signal-orange, Bricolage Grotesque + JetBrains Mono, bundled locally (works offline) |
| **Brains supported** | Local GGUF (llama.cpp), remote worker, and cloud keys — NVIDIA NIM, Claude, GPT, Gemini, Grok, Groq, DeepSeek, OpenRouter… |

### Proof level — read this before trusting any checkbox

Three different levels of "done" are used below:

- ✅ **Tested** — unit/integration tests pass (most things).
- 🖥️ **Seen running** — verified in a browser harness that renders the real `index.html` against a stubbed bridge (UI work).
- 📞 **Live-verified** — exercised against the real outside world. **Only these:** the Instagram sign-in window, finding the DM thread, and placing a call that rang and was answered (two real test calls, run at the owner's request).

**Nothing in this project has been verified end-to-end inside a launched Electron app by me.** Everything Electron-side (IPC, tray, windows, TTS playback, Whisper) is covered by tests and code review, not by a live launch. Treat first launch as a test.

---

## 2. Timeline

| When | Milestone |
|---|---|
| Jun 2026 | First commits. Local chat, model manager, agent mode, voice. |
| Jun–Aug | Sessions 4–17: agent step types, screen vision, identity lock, social accounts, Take Over PC mode, multilingual Whisper, JARVIS persona, honest-outcome verdicts, GPU+CPU hybrid compute. M1–M24 refactor of the core into `core/*`. |
| Jul | Marketing/SEO push (Product Hunt, dev.to, portfolio). |
| Aug–Sep | O-AI Studio (M25), cloud keys, PC control with consent, chess engine, Search Console, phone relay (PC side), HAZEL-style streaming voice, O-AI Cursor. `O-AI.md` manifest. |
| **Oct 4** | **Full UI rebuild** on the Console design system; companion "Bit"; NVIDIA NIM + frontier gate; reminders; "Reach me" Instagram calls; extension synced. |
| **Oct 5** | Fixes to data loss ("app forgets everything"); Instagram sign-in; cloud models made O-AI-aware; **calls that actually ring**; call answering; hidden-browser Instagram; call transcripts; PDF export; tool-call translation; three independent review rounds (≈41 real bugs found and fixed). |
| **Oct 6** | Silent-call fix; Instagram replies 60 s → ~8 s; "say O-AI once". |

---

## 3. What is built — by area

### 3.1 The chat brain
- **Brain selection** — one routing path (`llmChat`): cloud key → remote worker → local model, network-gated. Falls back with an honest on-screen message instead of silently answering with a weaker model.
- **Streaming** — all brains stream into a live bubble; markdown rendered as it arrives; reasoning ("thinking") is split out and shown as a collapsible *Thought for Ns* section, never spoken, never saved into history.
- **NVIDIA NIM** — key entry, curated model list with *frontier* tier chips (e.g. Nemotron 3 Ultra 550B, Kimi K3, GLM 5.3), live model listing (↻), Test button. ✅ *The curated IDs were written from memory; use ↻ to load the real list.*
- **"Frontier" gate** — features that act on your behalf (calls, answering, DM replies) unlock only when a very capable model is the active brain (`core/models/catalog.js`, `isHighEnd`).
- **Provider hardening** — SSE streaming, one smart retry, `max_completion_tokens` for newer OpenAI models, empty-reply detection, key stripping of invisible characters.
- **O-AI knows it is O-AI** — every cloud/remote request is prefixed with a runtime primer: identity, the time, the user's name, every feature, where each setting lives, and **which surface it is on** (app / voice call / Instagram / extension / phone) with matching style. Two variants: one that teaches action tags, one that doesn't (for callers that can't run them).
- **Tool-call translation** — models that answer with their own JSON tool call (`call_user`, `set_reminder`, `send_email`…) are translated into real actions; JSON merely shown in prose is never executed or deleted. (`core/calls/toolcalls.js`)
- **Speed** — web search only when a question needs fresh facts (small talk and "won't" no longer trigger it), hard timeout on search, trimmed memory/history, a "answer directly" nudge for simple messages, local-model prompt keeps head + tail instead of dropping everything after 2,500 chars.

### 3.2 The new UI (Oct 4)
- **Design layer** `src/ui/`: `tokens.css` (palette, type, spacing, motion; legacy-token aliases so the 400+ old inline styles re-theme), `app.css`, `markdown.js` (escape-first renderer, code blocks with copy, tables), `companion.js`, `app-ui.js` (glue). A `window.OAIApp` bridge exposes the renderer's closure to the glue layer.
- **Shell**: monochrome traffic lights, titlebar *brain badge* (which model is answering + tier), online/offline switch tied to the real network gate, sidebar with collapsible Library, command palette (Ctrl+K), reminders popover.
- **Chat**: centred reading column, calm empty state with starters, Copy / Read aloud on replies, one-click "New chat" that names itself, **call and Instagram turns appear in the chat, labelled**.
- **Settings** restructured into a split view: General · Brain · Reach me · Voice · Performance · Privacy · Connections · Appearance · Data.
- **Companion "Bit"** — a tiny paper-and-OLED device beside the prompt: idle / listening / thinking / speaking / sleeping / offline, moods (happy, excited, sad, error, success), blink, eye tracking, speech bubble; reacts to failures honestly rather than celebrating them.
- **Removed**: JARVIS HUD and boot splash, accent-colour picker (it overrode the brand signal), dead voice picker, boot-sequence button. Double-clap-to-wake is now opt-in.
- 🖥️ Every screen was checked in the browser harness at 1280×800.

### 3.3 Reminders
- Natural-language time parsing, runs on-device with no model: "in 20 minutes", "tomorrow at 9", "every weekday at 8", "on October 7 at 3pm", "the 12th". Ambiguous `10/12` is **never guessed**; impossible dates are rejected; "don't call me after 10", "cancel my reminder" and questions are **not** turned into new reminders.
- Main-process scheduler: fires with the window hidden, survives restarts, snooze/cancel, missed-while-closed handling (never places a late call for a stale reminder).
- Slash commands `/remind`, `/call`, `/reminders`; model can set/list/cancel via action tags; shared with the extension.

### 3.4 "Reach me" — Instagram calls, DMs and answering
A spare Instagram account that **you sign into yourself** (O-AI never sees the password) is used to reach you. Everything runs in O-AI's own **hidden** browser — no pop-up windows; progress is shown in the app instead.

| Capability | Status |
|---|---|
| Sign in to the spare account (visible window, plain browser, no scripts injected) | 📞 |
| Find your DM thread (profile → Message → Expand; remembered after the first time) | 📞 |
| **Place a call** — presses *Audio call*, then *Start call* in the call lobby; reports "answered" only on positive evidence | 📞 *(rang and was answered)* |
| Outgoing call is a **real conversation** (it used to replay one line on a loop) — says why it rang once, then listens and replies | ✅ tested, not re-verified live after the rewrite |
| **Voice on the call** — O-AI's Kokoro voice is the call microphone; armed on page load; playback awaited; silent failures reported ("NOTHING WAS SPOKEN — why") | ✅ tested; **user reported silent calls twice — latest fix not yet confirmed by a live call** |
| **Hearing you** — energy VAD on the call's remote audio → Whisper → brain → voice | ✅ tested; not live-verified |
| **Answer when you call the spare account** — recognises the owner, picks up | ⚠️ implemented + logged heavily, **has never been observed to pick up a real call**; detection of Instagram's ring UI is a best guess |
| **Reply to your DMs** — one persistent hidden window parked on your thread, ~8 s polling; replies in place; handles bursts; position-based message identity; "say O-AI once" opens a 30-minute conversation, "bye" closes it | ✅ tested; user confirmed *"if I msg him he replies"* |
| Read the spare account's inbox ("any messages?") — read-only | ✅ tested |
| Call you from chat ("call me", or the model's `call_me_now`) | ✅ user confirmed it works |
| Away detection (OS idle/locked) → call for reminders; "tell me when it's done" DM for long agent tasks | ✅ tested |
| Live **transcript** of every call/DM turn in the app chat | 🖥️ |

**Safety design (enforced in code, not left to the model):**
- Only the **owner handle from Settings** can ever be called, messaged or answered — the model/renderer cannot choose a target.
- Frontier-brain gate; rate limits; quiet hours (urgent overrides); history counts only real attempts.
- **Call passcode** (4–8 digits, salted scrypt hash): nothing happens on the PC from a call or DM until it is spoken/sent; 3 wrong tries locks a call, 5 in 24 h locks actions until reset at the PC. No passcode ⇒ chat only.
- Emails and multi-step agent tasks are **read back and need a clean spoken "yes"** ("okay, hold on" is not a yes). Shell commands and file deletion are **never** allowed from a call/DM, and agent tasks started from a call refuse shell/delete/kill steps.
- Page→main messages carry a per-session nonce; the Instagram window's permissions are denied except the microphone for instagram.com.
- **Deliberately not done:** disguising O-AI, spoofing a user-agent or evading Instagram's bot detection. If Instagram's check blocks sign-in, the answer is Instagram's own email/SMS code.

### 3.5 Things O-AI can do from chat, call or DM
Reminders · calls · read/answer Instagram · open apps/sites · read web pages · send email (with read-back) · create/read/write files · run multi-step **agent tasks** · **research → PDF on the Desktop** (real PDF export; the planner now does *research then save_pdf* instead of claiming a file exists) · summary cards (render as images).

### 3.6 Data safety (the "everything reset" report — six root causes)
1. No single-instance lock → tray + relaunch started a **second** copy overwriting the first. Fixed.
2. The new brain badge could write empty pre-load state over the store. Fixed (writes only after load; partial writes merge).
3. **Saving with a blank key box deleted the saved API key** (the box is always blank after a restart). Blank now means *keep*; a **Remove key** button is the only way to delete.
4. The renderer's launch-time snapshot reverted anything main saved since (Studio AIs, MCP servers, installed tools…). Store writes are now a **three-way merge** — only keys the renderer actually changed apply.
5. Non-atomic writes and a damaged `users.json` being **reset to `[]` (deleting every account)**. Now tmp+rename with a rolling `.bak`, recovered automatically.
6. Random UI port ⇒ new origin each launch ⇒ empty localStorage. Now prefers a fixed port.

### 3.7 Chrome extension (v1.1.0)
Same brain as the app (bridge `/chat` uses `llmChat`, so cloud-key users work), `/status` reports the active brain, reminders typed in the browser go to the app's scheduler (`/remind`), side panel restyled on the Console system with bundled fonts. Unchanged: page reading, browsing, search, forms, history profile, music, GitHub.

### 3.8 Everything from before the rebuild (still present — see `O-AI.md` for detail)
Agent mode (≈40 step types, honest outcome verdicts, `_planSane` guards) · screen vision · O-AI Cursor overlay · Take Over PC mode · consent-gated mouse/keyboard control · persistent memory + relevance-ranked recall + learned facts · multilingual voice (English/Hindi/Marathi) · Toolhub / MCP / Co-Work / VMs · O-Code coding agent · perft-correct chess engine · **O-AI Studio** (prompt → blueprint → build/validate/certify/package/library; Kaggle QLoRA pipeline) · Search Console · phone relay (PC side) · local-model manager with hybrid CPU+GPU compute.

---

## 4. Quality & process

- **Test suites (39):** the 24 original core/feature suites plus, added in this push — `catalog`, `providers`, `scheduler`, `calls`, `call_agent`, `toolcalls`, `markdown`, `companion`, `ui_integrity`. Several suites **live-extract functions from `main.js`/`index.html`** and run them against mocks, so refactors that break a handler fail the gate.
- **UI integrity suite** checks: the renderer parses, every element the glue touches exists, every bridge call exists in `preload.js`, settings tabs ↔ panes match, no blue/violet/cyan in the new layer.
- **Review passes:** after each large push an independent multi-agent review traced bugs and a second set of agents tried to refute each one. Three rounds found and fixed ≈41 real bugs, including several I introduced that day. Notable catches:
  - *"why does shutdown take 5 min on this laptop?"* **actually shut the PC down** (unanchored matcher, pre-existing); first-word typo-correction turned "will this work?" into `kill`.
  - Tool-call parsing flattened all code indentation and could execute a tool call that was only being *quoted*.
  - An unlinked-account check leaked a lock that **wedged all Instagram until restart**.
  - Messages keyed by text meant a repeated "yes" was ignored; a wake word sent as its own message was dropped.
- **Lesson recorded:** two consecutive reviews each found roughly a dozen genuine bugs in work I had just finished. Fresh code here should be treated as unreviewed until a review pass has run.

---

## 5. Known issues and honest limits

**Reported by the owner and not yet confirmed fixed**
- Calls going **silent** (even the test line) — two stacked faults fixed on Oct 6, awaiting a live call.
- O-AI **not picking up** when the owner calls the spare account — unresolved; needs the `[ig-listen]` log lines to see what the page actually shows.
- Chat replies "very slow" — several causes removed (4-fetch web search, prompt size, truncation bug); real latency on the owner's model/hardware not yet re-measured.

**Fragile by nature**
- All Instagram automation depends on instagram.com's web markup (button labels, call-screen text). It was verified once; Instagram can change it at any time. Calls fall back to a DM when the call can't start.
- Instagram's "I'm not a robot" check may still block sign-in from an embedded browser; that is Instagram's decision.

**Still missing / partial**
- In-app one-click "prompt → trained model" (pipeline works via CLI on Kaggle).
- In-VM guest execution (needs guest credentials).
- iOS app (PC-side relay done; needs Xcode on a Mac).
- Cursor v2 (pointing at a specific on-screen element).
- DPO pass in Studio.
- The Chrome extension's fallback keys are still stored in extension storage (optional path).

**Operational**
- Two separate safety-classifier interruptions occurred while driving live Instagram sessions; those parts are now developed by code + logging + the owner testing, rather than automated probing of Instagram.
- Several untracked scratch/asset files (`_box_*.txt`, `_liquid_*.txt`, logos, pitch deck) sit in the repo root and are not part of the app.

---

## 6. What to do next (suggested order)

1. **Launch the app once and run a real call** — confirm voice, pickup and conversation; send `[call]` / `[ig-listen]` log lines if anything is off.
2. Settings → Brain: set NVIDIA active, ↻ load the real model list, pick a large model, Test.
3. Fix whatever the first real call reveals (the answer-my-call detector is the likeliest).
4. Review pass over older command handlers (`parseSingleCommand` decided what runs on your PC before the model was consulted and had two dangerous bugs).
5. Re-measure chat latency on the owner's actual model.
6. Then: Studio one-click flow, Cursor v2, iOS app.

---

_Maintenance: update the snapshot line and §2/§5 after each push. If anything here disagrees with the code, the code wins — fix this file._
