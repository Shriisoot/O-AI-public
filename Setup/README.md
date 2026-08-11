# O-AI — QA Setup Package

Welcome, tester. This folder is everything you need to install and run O-AI Alpha on Windows. You don't need to touch the source repo.

## What's in this folder

| File | What it is |
|---|---|
| `O-AI-Setup-{version}.exe` | The installer. Run it — you'll get an "O-AI" shortcut on your desktop and in Start Menu. |
| `QA-CHECKLIST.md` | The list of things we need you to verify. Walk through it top-to-bottom on a fresh install. |
| `FIRST-RUN.md` | Step-by-step for the very first launch — model download, permissions, first chat. |
| `KNOWN-ISSUES.md` | Things we already know about. Please don't re-report these. |
| `HOW-TO-REPORT.md` | How to file a bug so we can actually reproduce it. |

## Quick start (2 minutes)

1. **Double-click `O-AI-Setup-{version}.exe`.**
   - Windows SmartScreen may say "unrecognized publisher" — that's expected for alpha (no code-signing yet). Click *More info* → *Run anyway*.
2. **Follow the installer.** Accept the default install location unless your C: is tight on space.
3. **Launch O-AI** from the Desktop shortcut or Start Menu.
4. **First-run flow**: pick a model (the app will guide you), grant mic + screen permissions when it asks, done.
5. Open `FIRST-RUN.md` and `QA-CHECKLIST.md` and start testing.

## System requirements

| | Minimum | Recommended |
|---|---|---|
| OS | Windows 10 (64-bit) 21H2+ | Windows 11 |
| RAM | 16 GB | 32 GB |
| Disk | 20 GB free (for models) | 60 GB free |
| GPU | Any DirectX 11+ | NVIDIA RTX 20-series or newer (4 GB+ VRAM) |
| CPU | 4-core x64 | 8-core x64 (Ryzen 5+ / i5-11th gen+) |

## Uninstalling

Settings → Apps → O-AI → Uninstall. Your models and chat history under `%APPDATA%/O-AI/` are preserved by default (change during uninstall if you want a clean wipe).

## Something broke?

See `HOW-TO-REPORT.md` — please include `%APPDATA%/O-AI/oai-debug.log` with any bug report.
