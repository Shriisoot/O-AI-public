# Building the O-AI QA package

The tracked contents of `Setup/` are the QA docs. The **built app** (the `portable/` folder + the `O-AI-Setup-*.exe` installer) is a build artifact — regenerate it whenever you want to hand a fresh drop to QA.

## One-time setup (on the build machine)

```bash
cd path/to/OAI-v27
npm install                  # installs electron, electron-builder, all app deps
```

## Every time you want a QA drop

```bash
cd path/to/OAI-v27
npm run dist:win             # → dist/win-unpacked/  +  dist/O-AI-Setup-1.0.0.exe  +  dist/O-AI-Setup-1.0.0.zip
```

Then copy the output into `Setup/`:

```bash
cp -r dist/win-unpacked Setup/portable                    # portable version (~2 GB)
cp dist/O-AI-Setup-*.exe Setup/                           # NSIS installer
```

Zip the whole `Setup/` folder and send it to QA. Everything they need — the app, the checklist, the reporting guide — is inside.

## Memory requirements

`electron-builder` packing the ASAR + producing NSIS needs **~4-8 GB free RAM** during the final step. On lower-memory machines the process gets killed near the end; the portable `win-unpacked/` folder is still produced fine — you can zip that manually if the installer step OOMs.

## What's in the build config (`package.json → "build"`)

- Excludes: docs, tests, training, TrailFULL, chrome-extension, `.gguf` model files (users download those on first run), the `Setup/` folder itself, and dev logs.
- Windows targets: NSIS installer + a ZIP fallback.
- Icon: `build/icon.png` (which is a copy of the canonical `O-ai logo.png`).
