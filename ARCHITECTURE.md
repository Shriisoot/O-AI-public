# O-AI — Architecture & How It Works

*Written as a technical reference — accurate to the actual codebase, not marketing copy.*

---

## 1. What O-AI is

O-AI is a **local-first AI desktop assistant** (Electron app, Windows/macOS/Linux) with an
**iOS companion app** that talks to the desktop over Firebase. The core idea: your AI brain
runs on *your* machine by default (a local GGUF model via `llama.cpp`), with an *optional*
escape hatch to a cloud model (your own API key) or a remote worker machine when you want more
power. On top of that sits a second, much bigger idea: **O-AI Studio**, an in-app system that
takes a plain-English description ("an AI cybersecurity expert") and builds a working,
specialized AI around it — and a standalone **GPU training pipeline** that goes a step further
and produces an actual fine-tuned model file for a specific topic.

Three physical pieces:

| Piece | Tech | Role |
|---|---|---|
| **Desktop app** | Electron (Node.js main process + Chromium renderer) | The whole product — chat, agent, voice, tools, Studio, settings |
| **iOS app** | Swift / SwiftUI | Companion — chat with the PC's brain remotely, voice mode, PC control |
| **Firebase (Firestore)** | Google Cloud | The *only* server in the system — a relay/mailbox between phone and PC, not a brain |

Nothing about the assistant's intelligence runs on a company server. Firebase only ever
carries messages back and forth; the actual model — local or your own API key — always runs on
the desktop.

---

## 2. Desktop app — process architecture

Standard Electron split, but the renderer is unusually large because there's no framework
(no React/Vue) — it's one deliberately dependency-light HTML file.

```
main.js            Electron MAIN process   — ~6,200 lines
                    Node.js runtime, full OS access, owns:
                      - the local LLM engine (via engine.mjs / node-llama-cpp)
                      - all IPC handlers (ipcMain.handle, ~250+ endpoints)
                      - the Firebase phone-relay loop
                      - every core/* subsystem's initialization
                      - the on-disk store (store.json) — settings, projects, memories, keys

preload.js          contextBridge IPC surface — ~220 lines
                    The ONLY thing the renderer can call into main with.
                    No direct Node/OS access is ever exposed to the page.

src/index.html      Renderer (the actual UI) — ~10,000 lines
                    Single HTML file: markup + CSS + all client-side JS.
                    Chat, Settings, Studio UI, O-Code, voice, memory, agent —
                    everything the user sees and clicks.

engine.mjs           Wraps node-llama-cpp: load/unload a GGUF model, run chat()
                     completions, GPU layer offload, context-size handling.
```

**Why one giant renderer file instead of React/Webpack?** Zero build step — the exact file
that ships is the exact file you edit, no bundler, no source maps needed to debug in
production. The tradeoff is discoverability (grep instead of imports) — acceptable at this
project's stage, and a known one, not an oversight.

### The local model path (fully offline)

```
GGUF model file (downloaded via Model Manager, stored in oai-models/)
   → engine.mjs loads it with node-llama-cpp
   → GPU layers offloaded per Settings → Performance (CUDA / Metal / CPU-only)
   → chat(messages, maxTokens) — the same function signature every other
     brain in the app also implements, so the rest of the code never needs
     to know whether it's talking to a local model, a cloud API, or a remote worker
```

### The cloud / remote path (optional, opt-in)

`llmChat()` in main.js is the single entry point every feature calls to "talk to the brain."
It tries, in order:

1. **Cloud provider** (if the user picked one in Settings and pasted a key) — Anthropic,
   OpenAI, **Google AI Studio / Gemini**, OpenRouter, Groq, or DeepSeek. Each provider's
   request/response shape is normalized into one internal format.
2. **Remote worker** — another machine running O-AI's own lightweight HTTP bridge
   (`/chat` endpoint) that this PC can offload to.
3. **Local model** — the GGUF loaded in step above.

If the active choice fails, it **falls back down the list** rather than just erroring — the
user experience is "it always answers something," not "cloud API down, chat broken."

A dedicated identity layer sits on top of every response path: a strengthened system prompt
plus a regex-based self-identification scrubber makes sure the model always says "I'm O-AI,"
never leaks that it's secretly Claude/GPT/Gemini underneath, and error messages never name the
provider either — the abstraction is real, not just cosmetic.

---

## 3. The `core/` subsystem layer

Everything below `main.js`'s IPC handlers is organized as ~25 independent modules under
`core/`, each with its own `interfaces.js` (a lightweight duck-typed contract) and a
`*-service.js` facade. main.js wires them together at boot (`startOaiBridge()`) and exposes
each as both direct IPC calls and a versioned `/api/v1/*` REST surface.

| Module | What it actually does |
|---|---|
| `core/rag` | Real retrieval-augmented generation: `Chunker` → `EmbeddingManager` (Xenova/bge-small, runs locally) → SQLite vector store → `Retriever` (cosine + keyword + recency + trust scoring, token-budgeted context assembly with citations). Used by O-AI Studio's "Ground on My Data" and by the researcher agent. |
| `core/agents` | A small multi-agent `Orchestrator` + `Blackboard` (shared scratchpad) + `AgentRegistry`. Agents act only through the `ToolRegistry`, never directly on each other. |
| `core/toolhub` | A 130+ tool catalog, MCP (Model Context Protocol) client, VM detection/control, and "Co-Work" — a background task runner that can plan+execute multi-step goals (build files, run shell steps) without the chat UI open. |
| `core/governance` | Permission engine + audit log + policy/risk/consent layer that gates anything side-effecting (running a shell command, sending email, installing a tool) — default-allow but every decision is logged. |
| `core/desktop` / `core/browser` | Real OS control (mouse/keyboard/window/files) and real browser automation, each behind an interface so the "driver" can be swapped/mocked. |
| `core/vision` | OCR + document parsing + basic UI understanding — offline heuristic provider by default, pluggable to a real model. |
| `core/voice` | STT/TTS abstractions (the desktop renderer's actual voice code lives in `index.html`; this is the shared-interface layer + a voice command framework). |
| `core/sync` | End-to-end-encrypted device sync engine (AES-GCM, conflict resolution) — opt-in, not required for normal use. |
| `core/sdk` | The `/api/v1` surface itself — auth, versioning, OpenAPI generation — so O-AI's own capabilities are externally scriptable. |
| `core/studio` | **The in-app "AI that builds AIs."** Covered in detail below. |
| `core/training` | **The in-app training *orchestrator*** — separate from, and a layer above, the standalone GPU script below. Covered in detail below. |

Every module follows the same shape on purpose: constructor-injected dependencies,
an `interfaces.js` contract, a `*-service.js` facade that gates side effects through
governance, and an `_emit()`/`_log()` pair into a shared event bus + audit log. That
consistency is what makes ~25 subsystems maintainable by one person.

---

## 4. Phone ↔ PC relay (Firebase)

The iOS app and the desktop share one Firestore project. There is **no custom backend
server** — Firestore *is* the entire "server," and it only ever stores relay documents
(messages, device heartbeats, phone commands), never model weights or conversation
intelligence.

```
Phone writes: users/{uid}/messages/{id}  { text, status:'pending', ts }
     ↓  (adaptive poll: 1.2s while a conversation is active, backs off to 6s when idle)
Desktop relay tick (main.js, every 1.2–6s):
     1. Deterministic fast-path — "open X", "search Y", "email Z" execute
        directly with NO model call (instant, and works even with no brain configured)
     2. Otherwise → the TOOL-CALLING AGENT:
          - native OpenAI-style function calling if the active provider supports it
          - a model-agnostic ReAct text protocol otherwise (local model, Claude, Gemini)
          - real tools: web_search, send_email, control_pc, remember, get_datetime
     3. Reply written back onto the SAME message doc → phone's live listener
        sees status:'answered' instantly
```

Presence ("is my PC online?") is **clock-skew-immune by design**: instead of comparing the
PC's `lastSeen` timestamp against the phone's own clock (which breaks the instant the two
clocks disagree by even a minute), the phone tracks the *phone-local time it last watched the
PC's heartbeat value change*. A device is "online" iff it claims online **and** its heartbeat
has moved in the last 60 seconds — immune to clock drift between machines.

The iOS app also has an on-device fallback brain (Apple's on-device model where available,
else a small rule-based parser) so voice mode never dead-ends if the PC is offline.

---

## 5. O-AI Studio — the in-app "AI builder"

This is the answer to *"can O-AI build other AIs?"* at the everyday scale — seconds to
minutes, not GPU hours.

**Pipeline** (`core/studio/builder.js`):

```
description ("an AI cybersecurity expert")
   → RequirementExtractor + GoalAnalyzer   (parse intent)
   → 8 independent PLANNERS run over that intent, each with its own reasoning:
        knowledge · RAG · memory · tools · workflows · agents · model · deployment
   → a TRAINING DECISION ENGINE decides — honestly — whether fine-tuning would even
     help this task, or whether prompt+RAG grounding is already sufficient
     (most tasks: no training needed — that's a deliberate, stated design choice)
   → Blueprint  (editable, shows its reasoning, estimated cost/time)
   → user reviews → Build:
        - real knowledge indexing if the user attached files (wired into core/rag,
          scoped by owner so one built AI only ever retrieves ITS OWN documents)
        - packaging, validation (a real quality/certification score), documentation
        - stored in the AI Library, versioned
```

A built AI becomes an actual selectable module in Chat — asking it a question triggers a
scoped RAG query against just its own uploaded documents before the model answers, so
"ground it on my data" is a real retrieval path, not a decorative upload button.

**Four creation methods**, all hitting the same pipeline: describe-and-auto-plan, ground on
uploaded data, start from a template, or hand off to the real GPU trainer below when the task
genuinely needs a from-scratch fine-tune.

---

## 6. The big one — the standalone GPU training pipeline

This is the literal answer to *"a model that builds other fine-tuned models."*
`training/oai_studio_train.py` — a self-contained ~850-line script built for a single rented
GPU (the reference target is a 20 GB A100 partition, e.g. a free IndiaAI/Kaggle slot), no API
key required anywhere in the loop.

```
python oai_studio_train.py auto --task "<any topic in plain English>" --preset max
```

**What "auto" actually does, in order:**

1. **DISCOVER** — checks the Hugging Face Hub for an existing dataset that already fits the
   task, before trying to build one from scratch.
2. **SYNTHESIZE** — if nothing suitable exists, it *makes* a dataset itself:
   - a **teacher LLM** (loaded in 4-bit) is asked to name 3 orthogonal *dimensions of
     variation* for the task (difficulty, phrasing style, edge cases…) — this is
     dimension-based synthetic data generation, deliberately designed to cover the
     *failure space*, not just repeat easy happy-path examples
   - it generates realistic instruction/response pairs across that space, **grounded on
     real web research** when available
   - a **binary Pass/Fail critic pass** (a second LLM call, judging strictly — not a noisy
     1–5 score) filters out anything factually wrong or low quality
   - near-duplicates are removed (3-gram Jaccard similarity)
   - generation runs **batched** (several examples per model call, not one at a time — the
     single biggest speed lever on a fixed GPU) and **every example is checkpointed to disk
     the instant it's made** — an interrupted run resumes from the last few seconds of
     progress, not from zero
3. **TRAIN** — 4-bit QLoRA (rank-32, rsLoRA for stability at that rank), NEFTune noise
   injection (a free quality boost), completion-only loss (the model learns to produce
   answers, not to memorize the prompt), gradient checkpointing + a paged 8-bit optimizer to
   fit the GPU's memory, automatic checkpoint-resume, and a hard **time-budget guard** — it
   self-stops and exports whatever it has rather than getting killed by a session limit with
   nothing to show.
4. **EVALUATE** — a binary Pass/Fail LLM-judge on a held-out split, reporting the *lift*
   between the base model and the fine-tuned one, so "did this actually help" is measured,
   not assumed.
5. **EXPORT** — converts to GGUF (via `llama.cpp`) so the result drops straight into O-AI's
   own Model Manager and runs fully offline afterward.

**Presets** trade model size for what fits the GPU: `fast` (3B, smoke-test only) →
`balanced` (7B) → `max` (14B, same-size 14B teacher — the practical ceiling for a 20 GB card)
→ `ultra` (32B via CPU offload — an explicitly-labeled long shot, not a guaranteed path).

**Honest scope, stated plainly (this is the part worth saying out loud in an interview):**
fine-tuning shapes a model's *style, persona, and how it applies knowledge it already has* —
it does not implant reasoning capability a base model doesn't have the seeds of. A 7–32B
local fine-tune will not out-reason a frontier model at a genuinely hard subject like physics,
no matter how good the dataset is. Real frontier-level results at that kind of task require:
distilling from the *strongest available teacher* (not just a same-size local one), grounding
on real primary sources via RAG, and — the technique that actually moves the needle beyond
fine-tuning volume — reasoning-focused reinforcement learning (the family of techniques behind
o1/o3/DeepSeek-R1), at a scale that needs a real multi-GPU cluster, not a single rented card.
The pipeline above is real and it works; it is honestly scoped to "a genuinely useful
specialist model," not "beats GPT-4 at physics."

### How this relates to `core/training` (the in-app orchestrator)

`core/training` is a separate, smaller in-app system with its own honest design principle:
it detects real hardware (`hardware.js`), and if **no local GPU can run the job**, it does
**not fake success** — it explains why, recommends compatible providers, and **exports a
portable, resumable training job** rather than pretending to train. That exported job is
exactly what the standalone script above is built to consume on a rented GPU. The two are
currently independent, honestly-labeled systems (the in-app orchestrator does not yet
auto-invoke the Python script) — a real next integration step, not something already silently
wired together.

---

## 7. iOS companion app

SwiftUI, `@MainActor` service layer, Firebase Auth + Firestore SPM packages. Talks to
whichever desktop machine (Windows PC or Mac) is currently online via the relay above. Voice
mode uses on-device speech recognition, optional real neural TTS (via a key shared from the
PC, never stored a second time on the phone) with an on-device fallback, and barge-in
(interrupting the assistant mid-sentence) via hardware echo cancellation.

---

## 8. The honest state of the whole system

Worth being direct about, since this is for an interview:

- **Fully wired and working today:** local model chat, cloud provider chat (5 providers),
  phone↔PC relay with tool-calling, O-AI Studio's describe/template/dataset-grounded build
  paths with real RAG retrieval, the standalone GPU training pipeline end-to-end.
- **Deliberately not auto-wired yet:** O-AI Studio's "training strategy" decision doesn't
  currently trigger the GPU pipeline automatically — that hand-off is manual today, by design
  (a multi-hour GPU job is not something to fire blind from a UI click).
- **Governance is default-allow, not default-deny:** the permission/audit layer logs and can
  gate every side-effecting action, but ships permissive by default — a deliberate product
  choice for a personal assistant, worth being able to explain either way if asked.

This is a large, genuinely multi-subsystem codebase (main.js alone is ~6,200 lines; the
renderer ~10,000; `core/` spans 25 modules) built and iterated by one person across many
sessions — the architecture choices above (interface-per-module, honest-failure over
fake-success, a single `llmChat()` abstraction over every brain) are the throughlines that
keep that scale coherent.
