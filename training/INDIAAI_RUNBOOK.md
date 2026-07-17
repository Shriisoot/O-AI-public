# O-AI on IndiaAI / AIKosh A100 — the day-of runbook

**Your slot:** 2026-07-18, **10:00 IST → 08:00 IST (next day)** ≈ 22 hours, 20 GB A100 partition.
**File-copy window:** ~**08:30 IST on 2026-07-18** (status becomes *"Ready for File Copy"* ~1.5 h before the slot).

This is the exact, in-order plan. Everything is single-GPU, session-safe, and needs **no API key**.

---

## A. BEFORE the day — get these files ready (do this now)

From this repo's `training/` folder, have these 3 files on hand to upload:
1. **`oai_studio_train.py`** — the whole pipeline (the "AI that builds AIs").
2. **`requirements.txt`** — pinned libraries.
3. *(optional)* **`oai_train.jsonl`** — a starter identity/persona/coding dataset. Build it with:
   ```bash
   node build_dataset.js --out oai_train.jsonl
   # or include your own O-AI data:
   node build_dataset.js --store "C:/Users/<you>/AppData/Roaming/O-AI/store.json" --out oai_train.jsonl
   ```

> Tip: also keep this runbook open. Decide your **task sentence** in advance, e.g.
> *"an AI that writes, explains and debugs Python code"* or *"an AI cybersecurity assistant"*.

---

## B. At ~08:30 IST (File Copy window) — copy artefacts in

When status = **"Ready for File Copy"**, upload `oai_studio_train.py`, `requirements.txt`
(and `oai_train.jsonl` if you built one) into the notebook's working directory.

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
  --preset fast --n 40 --epochs 1 --no-export --out /kaggle/working/smoke --deadline-hours 1
```
If that finishes and prints a pass-rate line, you're good. If it errors, paste it to Sankalp's
assistant (me) and I'll fix it — then run the real thing:

**Cell 2 — build the whole model, fully automatic.** One command does it all:
discover → (synthesize its own dataset if none) → train → evaluate (with base-vs-fine-tuned
lift) → export GGUF. Uses dimension-based synthetic data + a binary Pass/Fail judge +
rank-32 rsLoRA + NEFTune + completion-only loss + best-checkpoint selection.
```python
# balanced (7B) — the safe default:
!python oai_studio_train.py auto \
  --task "an AI that writes, explains and debugs Python code" \
  --preset balanced \
  --out /kaggle/working/oai-model --deadline-hours 20
```
Presets set sensible model/size defaults (any flag still overrides them):
- `--preset fast` → 3B, n=800 (quickest)
- `--preset balanced` → 7B-Coder, n=1500 (recommended)
- `--preset max` → **14B-Coder + 32B teacher, n=3500** (best quality — see §E2; ~6–10 h)
- `--preset ultra` → **32B-Coder via CPU offload** (LONG-SHOT, may crash outright — see §E3;
  only try this *after* a 14B is safely downloaded, with hours you'd otherwise waste)
- `--deadline-hours 20` leaves a ~2 h safety margin inside your 22 h slot: it will **stop
  training early and still export** rather than get killed with nothing.
- Watch the timestamped logs. You'll see: discover → synthesize (generate + critic filter)
  → train → evaluate → export. Total for 1500 examples / 3 epochs on an A100: ~**3–6 h**.

**Cell 3 — DOWNLOAD your model the moment it's ready (don't wait!).**
```python
import glob
print(glob.glob('/kaggle/working/oai-model/*.gguf'))   # find the file
```
Then download `OAI-Q4_K_M.gguf` (or `OAI.f16.gguf`) from the Files/Output panel.
**The session is temporary — anything not downloaded is lost when it ends.**

---

## D. If you want to give it YOUR pre-made dataset instead of synthesizing
```python
!python oai_studio_train.py auto --task "..." --dataset oai_train.jsonl \
  --base Qwen/Qwen2.5-Coder-7B-Instruct --out /kaggle/working/oai-model --deadline-hours 20
```

## E. Run stages one at a time (more control / debugging)
```python
# just see what public datasets exist:
!python oai_studio_train.py discover --task "medical question answering"

# make a dataset only (research + generate + critic filter):
!python oai_studio_train.py synthesize --task "..." --data data.jsonl --n 1500 --teacher Qwen/Qwen2.5-7B-Instruct

# train only:
!python oai_studio_train.py train --data data.jsonl --base Qwen/Qwen2.5-Coder-7B-Instruct --out /kaggle/working/oai-model --epochs 3

# export only:
!python oai_studio_train.py export --model /kaggle/working/oai-model/merged --gguf OAI.gguf
```

---

## E2. Push it to the max on 20 GB (best quality — 14B)

The limit on 20 GB is **model size**, not time. **14B is the safe maximum** for QLoRA on
20 GB (32B sits right on the edge of out-of-memory — don't risk it on a fixed slot). Use
the extra hours for a **bigger, more diverse dataset** and a **smarter teacher**:

```python
!python oai_studio_train.py auto \
  --task "an AI that writes, explains and debugs Python code" \
  --base Qwen/Qwen2.5-Coder-14B-Instruct \
  --teacher Qwen/Qwen2.5-32B-Instruct \
  --n 3500 --epochs 3 --maxlen 2048 \
  --out /kaggle/working/oai-model \
  --deadline-hours 18
```
- The **32B teacher** loads in 4-bit (~18 GB) only during synthesis, then is freed before
  the 14B student trains — so the two never need to fit at once. If synthesis OOMs, drop
  the teacher to `Qwen/Qwen2.5-14B-Instruct` (safe) or add `--no-research`.
- Rough time: ~**6–10 h** (bigger data + bigger model), still well inside 20 h.
- **RAM check:** merging a 14B to fp16 needs ~**28–30 GB system RAM** (not VRAM). A100
  boxes usually have plenty; if the merge fails with an OOM on RAM, use a **7B base**
  instead, or tell me and I'll switch the merge to a low-RAM path.
- If GPU VRAM OOMs during training: `--maxlen 1536` (and the script already uses gradient
  checkpointing + batch size 2). Still tight? Step down to `Qwen/Qwen2.5-7B-Instruct`.

**Honest take:** a 14B trained on a big, diverse, critic-filtered dataset is the strongest
result you can **safely** get from this slot. If you still have hours to spare after it, you
can *gamble* them on a 32B — see §E3. But bank the 14B first.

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
  --task "an AI that writes, explains and debugs Python code" \
  --preset ultra \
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
