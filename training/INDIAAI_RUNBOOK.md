# O-AI on IndiaAI / AIKosh A100 — the day-of runbook

**Your slot:** 2026-07-18, **10:00 IST → 08:00 IST (next day)** ≈ 22 hours, 20 GB A100 partition.
**File-copy window:** ~**08:30 IST on 2026-07-18** (status becomes *"Ready for File Copy"* ~1.5 h before the slot).

This is the exact, in-order plan. Everything is single-GPU, session-safe, and needs **no API key**.

---

## A. BEFORE the day — get these files ready (do this now)

From this repo's `training/` folder, have these 4 files on hand to upload:
1. **`oai_studio_train.py`** — the whole pipeline (the "AI that builds AIs").
2. **`requirements.txt`** — pinned libraries.
3. **`oai_seed.jsonl`** — the O-AI identity/persona/anti-jailbreak seed set (already built —
   22 examples). This is **merged into training via `--seed-file`**, not used as a replacement
   dataset, so the model gets broad synthesized coverage of the task AND a hardened persona.
   Rebuild it any time with:
   ```bash
   node build_dataset.js --out oai_seed.jsonl
   # optionally include YOUR personal O-AI data (learned facts, custom AIs) for a richer seed:
   node build_dataset.js --store "C:/Users/<you>/AppData/Roaming/O-AI/store.json" --out oai_seed.jsonl
   ```
4. *(optional)* **`oai_train.jsonl`** — only needed if you want to fully hand-supply the
   dataset via `--dataset` instead of synthesizing (see §D). Not the default plan.

**Decided task (broad O-AI assistant, per your earlier choice):**
> *"a helpful, general-purpose local AI assistant named O-AI — it chats naturally, remembers
> context, reasons clearly about everyday questions and requests, and writes, explains, and
> debugs code across languages"*

This is already baked into the Cell 2 command below — nothing to decide tomorrow.

---

## B. At ~08:30 IST (File Copy window) — copy artefacts in

When status = **"Ready for File Copy"**, upload `oai_studio_train.py`, `requirements.txt`,
and `oai_seed.jsonl` into the notebook's working directory.

---

## C. At 10:00 IST (slot starts) — run these cells in order

**Cell 1 — install (2–4 min).** Do NOT reinstall torch; it's already there.
```python
import numpy as _np_before
_np_before_ver = _np_before.__version__
!pip install -q -r requirements.txt
import torch; print("GPU:", torch.cuda.get_device_name(0), "| VRAM GB:", round(torch.cuda.get_device_properties(0).total_memory/1e9,1))
import numpy, importlib
if numpy.__version__ != _np_before_ver:
    print(f"⚠ numpy changed {_np_before_ver} → {numpy.__version__} — RESTART THE KERNEL NOW, then re-run Cell 1 (skip the pip install line the 2nd time) before Cell 1b. A hot-swapped numpy in a live kernel causes cryptic crashes.")
else:
    print("numpy unchanged — safe to continue.")
```
**If you see the numpy warning: restart the kernel, re-run this cell (the install line is idempotent —
safe to run again), confirm it now says "unchanged", then proceed to Cell 1b.**

**Cell 1b — SMOKE TEST first (~10 min, do NOT skip).** Confirms the environment + libraries
work before you commit hours. Watch the logs for **"completion-only loss ON"** and no errors.
```python
!python oai_studio_train.py auto --task "an AI that writes Python code" \
  --preset fast --n 40 --epochs 1 --no-export --seed-file oai_seed.jsonl \
  --out /kaggle/working/smoke --deadline-hours 1
```
(`--seed-file` is included here too, on purpose — it proves the merge path works before you
commit hours to it.) If that finishes and prints a pass-rate line, you're good. If it errors,
paste it to Sankalp's assistant (me) and I'll fix it — then run the real thing:

**Cell 2 — build the whole model, fully automatic.** One command does it all:
discover → synthesize a task-specific dataset (merged with the O-AI identity seed) → train →
evaluate (with base-vs-fine-tuned lift) → export GGUF. Uses dimension-based synthetic data +
a binary Pass/Fail judge + rank-32 rsLoRA + NEFTune + completion-only loss + best-checkpoint
selection. **This is the real run — the broad O-AI assistant, 14B, the safe/guaranteed target:**
```python
!python oai_studio_train.py auto \
  --task "a helpful, general-purpose local AI assistant named O-AI — it chats naturally, remembers context, reasons clearly about everyday questions and requests, writes, explains, and debugs code across languages, and can explain machine-learning concepts and write code to build and fine-tune AI models" \
  --preset max \
  --seed-file oai_seed.jsonl \
  --out /kaggle/working/oai-model --deadline-hours 18
```
Presets set sensible model/size defaults (any flag still overrides them):
- `--preset fast` → 3B, n=800 (smoke test only)
- `--preset balanced` → 7B-Coder, n=1500 (fallback if `max` OOMs — see below)
- `--preset max` → **14B-Coder + 32B teacher, n=3500 — this is Cell 2's actual plan**
  (best quality that safely fits 20 GB — see §E2; ~6–10 h)
- `--preset ultra` → **32B-Coder via CPU offload** (LONG-SHOT, may crash outright — see §E3;
  only try this *after* the 14B is safely downloaded, with hours you'd otherwise waste)
- `--deadline-hours 18` leaves a healthy safety margin inside your 22 h slot: it will **stop
  training early and still export** rather than get killed with nothing.
- Watch the timestamped logs. You'll see: discover → synthesize (generate + critic filter,
  merged with `oai_seed.jsonl`) → train → evaluate → export. Total for 3500 examples / 14B /
  3 epochs on an A100: ~**6–10 h** — well inside the slot, leaving spare hours for §E2/§E3.
- **If Cell 2 OOMs on the 14B:** re-run with `--preset balanced` (7B) instead — still a strong,
  fully-working O-AI, just smaller.

**Cell 3 — DOWNLOAD your model the moment it's ready (don't wait!).**
```python
import glob, os
ggufs = sorted(glob.glob('/kaggle/working/oai-model/*.gguf'), key=os.path.getsize, reverse=True)
for g in ggufs: print(f"{g}  ({os.path.getsize(g)/1e9:.2f} GB)")
print("MODEL_CARD:", glob.glob('/kaggle/working/oai-model/MODEL_CARD.md'))
```
Download **`OAI-Q4_K_M.gguf`** (the small, recommended one) **and `MODEL_CARD.md`** from the
Files/Output panel. On Colab you can force a download with:
```python
from google.colab import files; files.download(ggufs[0])   # Colab only; on Kaggle use the Output panel
```
**The session is temporary — anything not downloaded is lost when it ends. Pull the file the
instant the log prints `AUTO DONE`.**

> **If a cell crashed partway (train/export) — just re-run Cell 2 exactly as-is.** The script
> now **reuses the dataset it already synthesized** (the expensive multi-hour part) and resumes
> training from the last checkpoint, so a restart costs minutes, not hours. Only delete
> `/kaggle/working/oai-model/dataset.jsonl` if you deliberately want a fresh dataset.

---

## D. If you want to give it YOUR pre-made dataset instead of synthesizing
Note: `--dataset` **replaces** synthesis entirely (used as-is) — `--seed-file` is ignored in
this mode, since there's no synthesis step to merge it into. If you want your own dataset
AND the identity seed together, just `cat` them into one file beforehand.
```python
!python oai_studio_train.py auto --task "..." --dataset oai_train.jsonl \
  --base Qwen/Qwen2.5-Coder-7B-Instruct --out /kaggle/working/oai-model --deadline-hours 20
```

## E. Run stages one at a time (more control / debugging)
```python
# just see what public datasets exist:
!python oai_studio_train.py discover --task "medical question answering"

# make a dataset only (research + generate + critic filter + seed merge):
!python oai_studio_train.py synthesize --task "..." --data data.jsonl --n 1500 --teacher Qwen/Qwen2.5-7B-Instruct --seed-file oai_seed.jsonl

# train only:
!python oai_studio_train.py train --data data.jsonl --base Qwen/Qwen2.5-Coder-7B-Instruct --out /kaggle/working/oai-model --epochs 3

# export only:
!python oai_studio_train.py export --model /kaggle/working/oai-model/merged --gguf OAI.gguf
```

---

## E2. Have spare hours after Cell 2 finishes? Make the SAME 14B better, don't gamble

Cell 2 above already runs the safe maximum for 20 GB: 14B student + 32B teacher, n=3500. The
limit on 20 GB is **model size**, not time — so once that finishes and is downloaded, the best
use of leftover hours is a **bigger, more diverse dataset for another 14B pass**, not chasing
a bigger model (see the honest §E3 risk writeup for why 32B is a long-shot, not a sure win).

```python
!python oai_studio_train.py auto \
  --task "a helpful, general-purpose local AI assistant named O-AI — it chats naturally, remembers context, reasons clearly about everyday questions and requests, writes, explains, and debugs code across languages, and can explain machine-learning concepts and write code to build and fine-tune AI models" \
  --preset max \
  --n 6000 \
  --seed-file oai_seed.jsonl \
  --out /kaggle/working/oai-model-v2 \
  --deadline-hours 10
```
- Just `--n` raised from 3500 → 6000 (more, more-diverse examples — the single biggest lever)
  — everything else stays the same 14B/32B-teacher setup that already worked.
- The **32B teacher** loads in 4-bit (~18 GB) only during synthesis, then is freed before
  the 14B student trains — so the two never need to fit at once. If synthesis OOMs, drop
  the teacher to `Qwen/Qwen2.5-14B-Instruct` (safe) or add `--no-research`.
- **RAM check:** merging a 14B to fp16 needs ~**28–30 GB system RAM** (not VRAM). A100
  boxes usually have plenty; if the merge fails with an OOM on RAM, use a **7B base**
  instead, or tell me and I'll switch the merge to a low-RAM path.
- If GPU VRAM OOMs during training: `--maxlen 1536` (the script already uses gradient
  checkpointing + batch size 2). Still tight? Step down to `--preset balanced` (7B).

**Honest take:** a 14B trained on a big, diverse, critic-filtered dataset is the strongest
result you can **safely** get from this slot. Only after this is downloaded too should you
consider *gambling* remaining hours on a 32B — see §E3.

## E3. LONG-SHOT ONLY — a 32B with spare hours (`--preset ultra`)

Only do this **after §E2's 14B has finished, been evaluated, and been DOWNLOADED.** Treat this
as a free lottery ticket with leftover time, not a real plan. Corrected honest odds below —
this is **not** "works but slower," it may not work at all on this software stack.

**Why it's genuinely uncertain (not just OOM risk):** a 32B in 4-bit is ~19–20 GB of weights
alone — won't fit fully on a 20 GB card. The `ultra` preset caps VRAM at 18 GiB and asks
`accelerate`/`bitsandbytes` to spill the rest to system RAM. The problem: **bitsandbytes
0.43.3's 4-bit (nf4) kernels are CUDA-only** — there is no supported code path to actually
*compute* a 4-bit layer on the CPU. Setting the offload flag bypasses the library's own
safety check that would normally block this, but that doesn't mean the offloaded layers work
correctly once training starts. Three outcomes are all realistic:
1. It **crashes** at load or on the first forward pass (most likely).
2. It **OOMs** anyway (VRAM or system RAM).
3. It **runs to completion but produces a broken/corrupted model** on the offloaded layers.

Outcome 3 sounds scary, but the pipeline's `evaluate()` step already guards against it — it
runs a real pass-rate check before you'd ever download a broken model, so a corrupted 32B
will show up as a near-0% pass rate rather than something you deploy unknowingly.

```python
# ONLY after the 14B is downloaded. Give it a hard deadline so it self-exports in time.
!python oai_studio_train.py auto \
  --task "a helpful, general-purpose local AI assistant named O-AI — it chats naturally, remembers context, reasons clearly about everyday questions and requests, writes, explains, and debugs code across languages, and can explain machine-learning concepts and write code to build and fine-tune AI models" \
  --preset ultra \
  --seed-file oai_seed.jsonl \
  --out /kaggle/working/oai-32b \
  --deadline-hours 8        # <-- however many spare hours you actually have
```
The `ultra` preset sets: 32B base, **batch 1**, **maxlen 1024**, **--gpu-mem-gib 18** (offload
attempted). The time-budget guard still stops early and exports whatever it trained.

**If it crashes:** that's expected, not a failure on your part — paste me the error and I'll
look, but don't burn slot time debugging it. Fall back to the 14B you already have.
**System-RAM note:** if it does get as far as merging, a 32B merge to fp16 needs ~**64 GB**
system RAM (not VRAM) — check with `!free -g` first. If the merge fails, the adapter is still
saved in `/kaggle/working/oai-32b/adapter`; download that folder and I can convert it later.

**Bottom line:** spend your spare hours on §E2 (bigger/better data for the 14B, raise `--n`)
first — that's the reliable win. Only reach for `ultra` with hours you'd otherwise waste, and
expect it to fail more often than not. Sequence: **14B first → download → then, only if you
have nothing better to do, try `ultra`.**

## F. Load it on your PC
1. Copy the downloaded `.gguf` into O-AI's models folder (**app → Settings → Backup →
   "Open Folder"**, then `oai-models/`).
2. **Model Manager → select it → Load.** Chat — it's your own trained O-AI, fully offline.

---

## Session-safe rules (important with a fixed slot)
- Keep `--deadline-hours` **≤ your real hours minus 2**. The script self-stops in time to export.
- **Download early, download often.** The GGUF is the prize — pull it as soon as it appears.
- If the notebook has **no internet**, synthesis still works from the teacher's own knowledge;
  add `--no-research` to skip the web-grounding step and save time.
- Out of memory? Lower `--maxlen 1536` and/or use a smaller base (`Qwen/Qwen2.5-3B-Instruct`).
  20 GB comfortably fits a 7B QLoRA, so this is rarely needed.

## What "it trains other models / makes datasets" means here (honest)
`oai_studio_train.py` **is** that O-AI: give it any task and it finds or **creates** the
dataset (grounded web research + a local teacher model + a critic filter), trains a model,
checks it, and ships a GGUF — with no API key. It won't produce a GPT/Claude-class model
(that's a company-scale effort), but it genuinely builds capable, specialised models that
are yours and run offline.
