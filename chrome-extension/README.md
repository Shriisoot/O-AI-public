# O-AI — Browser Agent (Chrome Extension)

A Chrome extension that gives **O-AI** a Claude-style side panel inside your browser.
It reads the current page, your history, and your signed-in profile, and performs real
browser actions (navigate, search, click, type, scroll) on your behalf — powered by the
**local O-AI model** running in the O-AI desktop app. No cloud required.

Built by **Sankalp Kulkarni** and the O-AI team.

---

## What it can do

- 🧠 **Uses your local O-AI model** — talks to the O-AI desktop app over a localhost bridge (`http://127.0.0.1:7421`). Your data never leaves your machine.
- 👁️ **Knows which tab it controls** — a live banner shows the tab in control, and a floating badge appears on the page while O-AI is working (exactly like Claude).
- 📄 **Reads the current page** — "summarize this page", "find the contact email", "what does this say".
- 🕑 **Reads your history** — "what have I been browsing", "open my most-visited site".
- 👤 **Knows your profile** — sees the Google account you're signed into.
- 🦾 **Acts for you** — navigate, Google search, click links/buttons by their text, fill fields, submit forms, scroll.
- 📨 **Sends real email via Gmail** — drafts a warm human email, then automates Gmail's compose + Send (no SMTP setup needed). "Send (SMTP)" is there too if you configured it in the app.
- 🎵 **Plays music** — "play <song>" navigates YouTube and clicks the first result so it actually plays.
- 📇 **Extracts real contacts** — "give me all contacts on this site" scans the whole DOM (text + mailto/tel/social links). Returns only real data, or honestly says there are none.
- 🧠 **Knows your taste** — "recommend songs based on my music taste" uses your real listening profile, not generic guesses.
- 💬 **Instagram DMs / profile setup** — best-effort automation on your logged-in sessions.
- 🛫 **Autopilot / AFK mode** — say "I'm going AFK, do X" (or toggle it in Settings) and it runs unattended. Irreversible sends still get a 6-second cancel countdown.
- ⤢ **Full-browser mode** — the ⤢ button opens the same UI as a full tab.
- 🔒 **Identity-locked** — can't be jailbroken into another identity, and never types your passwords.
- ☁️ **Optional fallback AI** — if the desktop app is offline, you can add a Grok / Claude / OpenAI / Gemini key in Settings.

---

## Install (load unpacked)

1. Make sure the **O-AI desktop app is running** with a model loaded (so the local bridge is live).
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked**.
5. Select this folder: `E:\OAI-v27\chrome-extension`.
6. Pin the O-AI icon to your toolbar, then click it — the side panel opens.

> The side panel header shows the connection status:
> - 🟢 **Local O-AI · ready** — connected to your local model.
> - 🟡 **no model loaded** — open the app and load a model.
> - 🔴 **O-AI app offline** — start the desktop app (or set a fallback key in Settings).

---

## Try it

- "Summarize this page in 3 bullet points"
- "Go to youtube.com and search for lo-fi music"
- "Find the pricing on this page"
- "What are my most-visited sites?"
- "Open Gmail and start a new email"

---

## Privacy

- The bridge listens only on `127.0.0.1` — reachable only by programs on your own PC.
- History and profile access are **toggleable** in Settings and are only read when your task needs them.
- Fallback API keys are stored locally in `chrome.storage.local` and only used if the local app is offline.

---

## Files

| File | Purpose |
|------|---------|
| `manifest.json` | MV3 manifest, permissions, side panel registration |
| `background.js` | Service worker: tab tracking, history/profile, page actions |
| `content.js` | Floating "O-AI is controlling this tab" badge |
| `sidepanel.html/css/js` | The Claude-style UI + agent brain |
| `make-icons.js` | Regenerates the purple-orb icons |

The desktop-side bridge lives in `../main.js` (`startOaiBridge`, port 7421).
