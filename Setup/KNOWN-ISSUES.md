# Known Issues — O-AI Alpha

Please don't re-report these. If you can add repro info, drop a note in the tracker referring to the existing issue.

## Installer

- **SmartScreen "unrecognized publisher"** — alpha builds are not code-signed. Click *More info* → *Run anyway*. Signing is planned before public beta.

## Model loading

- **Very first token after loading a fresh model is slow (10-30 s)** — expected. The model is being paged into VRAM/RAM and the KV cache is being allocated.
- **Some very old NVIDIA drivers (< 511.xx) miss half the GPU offload** — please update driver if `tokens/sec` looks abnormally low.

## Agent Mode

- **Full-screen border overlay doesn't appear on multi-monitor setups** — only on the primary display. Multi-monitor support is in progress.
- **Agent may stall on a modal dialog it doesn't recognize** — press Esc, tell the agent what it should have done, try again.

## Shadow Run

- **First few tokens after enabling Shadow Run may look "hesitant"** — the draft/target agreement rate needs a few samples to calibrate. Speed evens out after ~30 tokens.

## Voice

- **Kokoro TTS voices load lazily** — the first sentence spoken after enabling voice output may take 3-4 seconds; subsequent are instant.
- **Non-English languages fall back to system voice** — Kokoro is English-only right now.

## Studio

- **Training tab loads slowly on first open** — WebGL initialization. Once loaded, it's snappy.

## Extension

- **Extension won't be shipped in this QA package** — install manually from the repo's `chrome-extension/` folder if you want to test browser control.
