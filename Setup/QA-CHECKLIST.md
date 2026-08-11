# O-AI Alpha — QA Checklist

Walk this top-to-bottom on a fresh install. Anything with ❌ needs a bug report — see `HOW-TO-REPORT.md`.

## A. Install & launch

- [ ] Installer runs without errors
- [ ] Desktop + Start Menu shortcuts created
- [ ] App launches within 5 seconds of clicking shortcut
- [ ] The dark UI with emerald orb renders (no white flash, no console errors visible)
- [ ] The app doesn't crash within the first 60 seconds of idle

## B. Model load

- [ ] Model picker opens on first launch
- [ ] Downloading a model shows a progress bar with realistic ETA
- [ ] Model loads successfully (bottom-status changes from "loading" to "ready")
- [ ] Point-at-existing-`.gguf` also works

## C. Chat

- [ ] Typing → Enter sends a message
- [ ] Response streams in (not one big blob at the end)
- [ ] `tokens/sec` counter appears and updates
- [ ] Message history persists after closing + reopening the app
- [ ] Copy-to-clipboard button on messages works

## D. Voice input

- [ ] Microphone permission is requested (not silently denied)
- [ ] Mic button toggles listening state visually
- [ ] Speech is transcribed within ~2 seconds of stopping
- [ ] Language matches the app's selected language

## E. Voice output

- [ ] Toggle "Speak responses aloud" in Settings
- [ ] AI response is spoken with the Kokoro neural voice (not the tinny system voice)
- [ ] Voice can be interrupted (send a new message → old speech stops)

## F. Agent Mode

- [ ] Say / type "Open Notepad and type hello" — agent takes over
- [ ] **The whole screen** gets an emerald border overlay (not just the app window)
- [ ] Each step shows in the chat as a card (READ / CLICK / TYPE / VERIFY)
- [ ] Agent asks for confirmation before anything irreversible (sending email, deletion)
- [ ] Pressing Esc or clicking Stop actually stops the agent within ~1 second
- [ ] The border overlay disappears when the agent stops

## G. Auto agent-mode detection

- [ ] "What's 2+2?" → chat reply (no agent)
- [ ] "Explain photosynthesis" → chat reply (no agent)
- [ ] "Open my email" → auto-switches to agent
- [ ] "Search Google for X and summarize" → auto-switches to agent

## H. Shadow Run

- [ ] Setting exists under Settings → Performance
- [ ] Enabling it, then chatting, produces noticeably higher tokens/sec
- [ ] Quality doesn't obviously degrade vs. the same prompt without Shadow Run
- [ ] Disabling it reverts to the baseline speed cleanly

## I. Studio (Build-your-own-AI)

- [ ] Studio tab opens without error
- [ ] "Blueprint" from a plain prompt works end-to-end
- [ ] Built AI appears in Library
- [ ] Using a Library AI actually loads it as the active chat model

## J. Chrome extension (if installed)

- [ ] Extension side-panel opens with the emerald theme
- [ ] Connects to the local bridge (dot goes green)
- [ ] Basic prompt through extension gets forwarded to the desktop app

## K. Silent Listen

- [ ] Enabling Silent Listen adds a subtle indicator (not intrusive)
- [ ] It correctly ignores general conversation
- [ ] It triggers on the wake phrase and only then

## L. Uninstall

- [ ] Uninstall from Windows Settings completes cleanly
- [ ] Shortcuts are removed
- [ ] `%APPDATA%/O-AI/` is preserved (default) OR wiped (if you opted in)

---

## Reporting

For each ❌, please file a bug per `HOW-TO-REPORT.md` and include:
- Which item failed
- Exact steps to reproduce
- Screenshot / screen recording
- Contents of `%APPDATA%/O-AI/oai-debug.log`
