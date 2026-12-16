# O-AI — Local Intelligence System

> **An AI desktop assistant with local models, optional cloud providers, and tools for your own computer.**

![Version](https://img.shields.io/badge/version-1.1.0-blue)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)
![License](https://img.shields.io/badge/license-MIT-green)
![Built with](https://img.shields.io/badge/built%20with-Electron%20%2B%20llama.cpp-orange)

---

## What is O-AI?

O-AI is a fully local AI desktop assistant built on **Electron** + **llama.cpp** (via `node-llama-cpp`). It runs open-source LLMs entirely on your PC — no Ollama, no external server, no API keys, no internet connection required for the AI itself.

It speaks, listens, controls your PC, browses the web on your behalf, sends emails, remembers your preferences, and has a JARVIS-style HUD overlay. Local model inference works offline; web, email, optional cloud models, and Firebase phone sync require their respective services and configuration.

This is an experimental project. Review computer-control actions and use a test environment for important files or accounts. See [Setup/KNOWN-ISSUES.md](Setup/KNOWN-ISSUES.md) for current limitations.

---

## Features

| Category | What it does |
|---|---|
| **Local LLM** | Runs GGUF models via llama.cpp — GPU + CPU + RAM hybrid compute |
| **Voice** | Wake word ("O-AI"), mic input, TTS output, double-clap activation |
| **JARVIS Mode** | Arc-reactor HUD overlay, British voice, boot sequence, "sir" persona |
| **Agent** | Plans and executes multi-step tasks on your PC autonomously |
| **PC Control** | Opens apps, moves cursor, types, takes screenshots, manages files |
| **Email** | Sends emails via Gmail SMTP on your behalf |
| **Web Research** | Reads websites, searches the web, saves research to files |
| **Memory** | Persistent cross-session memory, agentNotes, conversation history |
| **Background Research** | Proactively researches topics you care about every 25 min |
| **Hindi / Marathi** | Full mic transcription + TTS in Hindi and Marathi |
| **Browser History** | Reads your Chrome/Edge history for context-aware answers |
| **Social Accounts** | Remembers and opens your social media profiles |
| **Desktop Pet** | Animated SVG companion (cat/dog/robot/ghost) with moods |
| **Model Manager** | Download, load, delete GGUF models from inside the app |
| **Privacy** | Local inference and local storage by default; optional integrations send data to the services you configure |

---

## Quick Start

### Prerequisites

- **Node.js v18+** — [nodejs.org](https://nodejs.org)
- **Git** — [git-scm.com](https://git-scm.com)
- A modern Windows / macOS / Linux PC (4 GB RAM minimum, 8 GB recommended)

### Install & Run

**Windows (one-click):**
```
Double-click install-and-run.bat
```

**macOS / Linux:**
```bash
chmod +x install-and-run.sh
./install-and-run.sh
```

**Manual:**
```bash
git clone https://github.com/Shriisoot/O-AI-public.git
cd O-AI-public
npm install
npm start
```

### Build a native app (macOS / Windows)

O-AI is the same Electron app on every OS — `npm start` already runs it natively on a
Mac. To build a distributable **macOS app** (or a Windows installer):

```bash
npm install
npm run dist:mac     # → dist/O-AI-*.dmg  and  dist/O-AI-*-mac.zip  (arm64 + x64)
npm run dist:win     # → dist/O-AI Setup *.exe   (run on Windows)
```

The Mac and Windows builds share the same UI and the same account. **Sign in to the same
O-AI account on both and each machine registers itself as its own device** — your phone's
**Devices** tab picks up the new Mac (or PC) automatically, live, within a few seconds.

### Download a Model

1. Launch O-AI
2. Open **Model Manager** from the sidebar
3. Click **Download** next to any model (LLaMA 3.2 3B recommended — 2 GB, free)
4. Once downloaded, click **Load**
5. Start chatting — everything runs 100% on your machine

---

## Recommended Models

| Model | Size | RAM | Best for |
|---|---|---|---|
| LLaMA 3.2 3B ⭐ | 2.0 GB | 4 GB | Best starting point |
| Phi-3 Mini | 2.2 GB | 4 GB | Smart reasoning |
| Gemma 2 2B | 1.6 GB | 4 GB | Creative writing |
| LLaMA 3.2 1B | 0.8 GB | 2 GB | Fast / low-spec PCs |
| Mistral 7B | 4.1 GB | 8 GB | Advanced tasks |
| LLaMA 3.1 8B | 4.7 GB | 8 GB | Best quality |

Models are free GGUF files downloaded from HuggingFace directly by O-AI.

---

## How It Works

```
Your PC
└── O-AI (Electron app)
    ├── main.js          — Electron main process (IPC, model loading, GPU/CPU)
    ├── src/index.html   — Renderer (all UI + agent logic)
    ├── preload.js       — Secure contextBridge IPC
    ├── node-llama-cpp   — llama.cpp engine, compiled for your platform
    ├── GGUF models      — stored in ~/.config/O-AI/oai-models/
    └── Your data        — stored in ~/.config/O-AI/oai-data/
```

### Agent Architecture

```
User speaks/types
    → Fast-path check (deterministic handlers for known tasks)
    → If no fast-path: LLM plans a JSON step sequence
    → _planSane() validates plan (rejects hallucinations/placeholder URLs)
    → executeAgentStep() runs each step
    → summariseAgentOutcome() gives an honest verdict (never lies about success)
```

---

## Performance Tips

- Enable **⚡ Turbo (GPU+CPU)** in Settings → Performance for maximum speed
- Turbo uses all CPU cores + maximum GPU offload + full RAM — requires a model reload
- Smaller models (1B–3B) respond faster; larger (7B–8B) are smarter but slower
- First load of a model takes 10–30 seconds; subsequent loads are faster

---

## Privacy

- **Zero telemetry** — no analytics, no usage tracking, no crash reports sent anywhere
- **Local inference** — GGUF models run on your CPU/GPU; optional cloud providers use the API key you supply
- **Optional accounts** — local app accounts and Firebase phone sync have separate configuration
- **Local storage** — app data is stored at `%APPDATA%\O-AI\` (Windows) or `~/.config/O-AI/` (Mac/Linux); enabled sync also stores selected data in Firebase
- Online features, downloads, browser tools, cloud voice/models, research, and email can make network requests when enabled

## Configuration and development

No real API keys or Firebase app configuration are included. Add provider keys through the app's settings. Follow [the iOS setup guide](mobile/OAIPhone/README.md) and [website Firebase setup](website/FIREBASE_SETUP.md) for optional integrations. Keep your real configuration and generated training data out of Git.

Local admin access is optional: set `OAI_ADMIN_EMAIL` before launching the app to designate your local admin account. Set `OAI_ADMIN_PASS` only if you want that account pre-seeded; there is no default admin password. The app does not automatically load `.env` files.

Run the dependency-free test suite with `node test/run-all.js`. The public-host DNS check requires network access. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) before submitting changes or security reports.

---

## Project Structure

```
O-AI/
├── main.js              — Electron main: model loading, IPC handlers, GPU ladder
├── preload.js           — contextBridge: secure renderer↔main IPC
├── src/
│   ├── index.html       — Main UI + all agent/voice/memory logic (~7000 lines)
│   └── pet.html         — Floating desktop pet window
├── scanner.js           — PC app scanner (Get-StartApps, app list)
├── auth.js              — Gmail OAuth / SMTP auth
├── engine.mjs           — LLM engine helpers
├── mediactrl.js         — Media control (play/pause/skip)
├── models.mjs           — Model download + management
├── imggen.js            — Image generation helper
├── launch.js            — App launcher utility
├── pet-preload.js       — Pet window preload
├── install-and-run.bat  — Windows one-click installer
├── install-and-run.sh   — macOS/Linux one-click installer
├── test/
│   └── agent_routing_test.js  — 101-test harness (routing, hallucination guards, verdict)
└── package.json
```

---

## License

MIT — see [LICENSE](LICENSE)

---

## Disclaimer

See [DISCLAIMER.md](DISCLAIMER.md) for important information about intended use, limitations, and liability.

---

*O-AI v1.1.0 — Built with Electron + llama.cpp (via node-llama-cpp)*  
*Created by [Shriisoot](https://github.com/Shriisoot)*
