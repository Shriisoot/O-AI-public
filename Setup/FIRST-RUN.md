# O-AI — First Run Guide

The first launch downloads a model and asks for a few permissions. Budget ~10 minutes on a decent connection.

## 1. Launch

Click the **O-AI** desktop shortcut. On first launch:
- You may see a Windows Defender / SmartScreen warning — click *More info* → *Run anyway* (alpha isn't code-signed yet).
- The window opens to a dark UI with a glowing emerald orb in the center.

## 2. Pick a model

O-AI runs models fully on your machine. You'll be prompted to pick one:

- **Best for 4-8 GB VRAM (most laptops)**: `Qwen2.5-7B-Instruct Q4_K_M` (~4.5 GB download)
- **Best for 12 GB+ VRAM**: `Qwen2.5-14B-Instruct Q4_K_M` (~9 GB)
- **Coding-heavy work**: `Qwen2.5-Coder-7B` (~4.5 GB)
- **Bring your own**: point at any local `.gguf` file

If you'd like to test **Shadow Run** (the accelerated cascade), the app will also ask for a *small draft model* (~1-3 GB) after the main one — pick `Qwen2.5-1.5B` or similar.

## 3. Permissions

O-AI will ask for some or all of these — grant them or the corresponding features won't work:

| Permission | Needed for |
|---|---|
| **Microphone** | Voice input |
| **Screen recording** | Agent Mode (watches the screen) |
| **Mouse + keyboard control** | Agent Mode (types + clicks for you) |
| **Camera** | Nothing right now — you can decline |

Everything is opt-in and can be revoked from Settings.

## 4. First chat

Type "Hi, who are you?" and press Enter. You should get a response within ~2-15 seconds depending on your hardware. The bottom of the window shows tokens/sec.

## 5. First agent task

Try one of these to test Agent Mode:
- "Open Notepad and type 'hello from O-AI'"
- "Take a screenshot and describe what's on my screen"
- "Search Google for 'best local LLMs 2026' and summarize the top 3 results"

When agent mode kicks in, **your whole screen** should get a soft emerald glow border — that's the "I'm in control" signal. Say "stop" or press `Esc` to end an agent run.

## 6. Enable Shadow Run (optional — try this)

Settings → Performance → **Shadow Run**. This is the accelerated cascade — a small local draft model proposes tokens, the big model verifies. On most hardware it gives 3–10× faster responses on typical chat, with negligible quality loss.

## What to expect

- **First tokens are slow** — the model has to load into memory. Subsequent responses are much faster.
- **The pet** (small emerald orb) may appear on your desktop after a while — that's normal, you can drag it or right-click to hide.
- **The extension** — install the Chrome extension from `chrome-extension/` in the repo if you want O-AI to control your browser (not in this Setup package for QA yet).
