# Train your own O-AI model (free GPU → a model file on your PC)

**Honest note:** the O-AI app (and the AI that wrote this) can't train a model on its own —
training needs a GPU running for a while. So this kit does the real thing the practical
way: **you run it on a free cloud GPU** (Kaggle or Colab — no cost, no card), it produces
an actual fine-tuned **O-AI model**, and you download the `.gguf` file to your PC where the
app loads it. All the code is written for you; you just click **Run**.

What you get: a small model that answers *as O-AI* (its identity, your persona, your
remembered facts) and can code. It won't rival GPT/Claude — that's a company-scale effort —
but it's genuinely *yours* and runs fully offline.

---

## Step 1 — Build your dataset (on your PC, 10 seconds)

From the O-AI project folder:

```bash
# identity + persona + coding seeds only:
node training/build_dataset.js

# …or include YOUR personal data (learned facts, custom AIs, past chats):
node training/build_dataset.js --store "C:/Users/<you>/AppData/Roaming/O-AI/store.json"
```

Your `store.json` lives in the app's data folder — **Settings → Backup → "Open Folder"**
shows the exact path. Including it makes the model truly *yours*.

This writes **`training/oai_train.jsonl`**. Keep this file handy for Step 2.

---

## Step 2 — Train on a FREE GPU

### Option A — Kaggle (recommended: free ~30 GPU-hrs/week, generous)

1. Go to **kaggle.com** → sign in → **Create → New Notebook**.
2. Right sidebar → **Settings → Accelerator → GPU T4 x2** (free). Also turn **Internet: On**.
3. **Upload** `oai_train.jsonl`, `train_oai.py`: click **+ Add Input / Upload** (or drag them in — they land in `/kaggle/input/...`, so copy them next).
4. Paste this into the first cell and run it:

```python
!pip install -q -U "transformers>=4.44" "trl>=0.9" "peft>=0.12" "bitsandbytes>=0.43" "accelerate>=0.33" datasets
import shutil, glob, os
# copy your uploaded files next to the notebook
for f in glob.glob('/kaggle/input/**/oai_train.jsonl', recursive=True) + glob.glob('/kaggle/input/**/train_oai.py', recursive=True):
    shutil.copy(f, '/kaggle/working/' + os.path.basename(f))
os.chdir('/kaggle/working')
!python train_oai.py --data oai_train.jsonl --base Qwen/Qwen2.5-1.5B-Instruct --out oai-model --epochs 3
```

### Option B — Google Colab (free T4)

1. **colab.research.google.com** → New notebook → **Runtime → Change runtime type → T4 GPU**.
2. Left **Files** panel → upload `oai_train.jsonl` and `train_oai.py`.
3. Run:

```python
!pip install -q -U "transformers>=4.44" "trl>=0.9" "peft>=0.12" "bitsandbytes>=0.43" "accelerate>=0.33" datasets
!python train_oai.py --data oai_train.jsonl --base Qwen/Qwen2.5-1.5B-Instruct --out oai-model --epochs 3
```

Training the default **Qwen2.5-1.5B** base takes roughly **15–40 min** on a free T4.

> Want a **stronger coder**? On a bigger GPU (Colab Pro A100, or RunPod/Vast ~$0.3–1/hr)
> use `--base Qwen/Qwen2.5-Coder-7B-Instruct`. Needs ~24 GB VRAM; ~1–2 hrs.

---

## Step 3 — Convert to GGUF (so the O-AI app can load it)

In the **same** notebook, after training finishes:

```python
!git clone -q https://github.com/ggerganov/llama.cpp
!pip install -q -r llama.cpp/requirements.txt
# fp16 GGUF:
!python llama.cpp/convert_hf_to_gguf.py oai-model/merged --outfile OAI.f16.gguf --outtype f16
# quantize to a small, fast Q4_K_M (recommended for most PCs):
!cmake -S llama.cpp -B llama.cpp/build -DGGML_NATIVE=OFF >/dev/null 2>&1; cmake --build llama.cpp/build --target llama-quantize -j >/dev/null 2>&1
!./llama.cpp/build/bin/llama-quantize OAI.f16.gguf OAI-Q4_K_M.gguf Q4_K_M
print("Done → OAI-Q4_K_M.gguf")
```

Then **download** `OAI-Q4_K_M.gguf`:
- Kaggle: it's in the right **Output** panel → download.
- Colab: Files panel → right-click the file → **Download**. (If it's big, `from google.colab import files; files.download('OAI-Q4_K_M.gguf')`.)

---

## Step 4 — Load it in O-AI (on your PC)

1. Copy `OAI-Q4_K_M.gguf` into O-AI's models folder — **Settings → Backup → "Open Folder"**,
   then the `oai-models/` subfolder (or use **Model Manager → Import** if available).
2. Open **Model Manager**, select **OAI-Q4_K_M**, and **Load**.
3. Chat — it now answers as *your* O-AI, trained on your data, fully offline.

---

## Tips for a smarter model

- **More data = smarter.** The seed set is small on purpose. For real coding skill, mix in a
  public coding-instruct dataset. In the training cell you can append it, e.g.:
  ```python
  from datasets import load_dataset, concatenate_datasets  # see train_oai.py to extend
  ```
  Good public sets: `sahil2801/CodeAlpaca-20k`, `glaiveai/glaive-code-assistant`.
- **Bigger base = smarter** (7B/14B) if you have the GPU.
- **More epochs** (`--epochs 4-5`) helps it lock in the O-AI identity, but too many overfits.
- Keep your `store.json` growing (chat with O-AI, let it learn) and re-run — each retrain is *more* you.

Cost of all of this: **$0** on Kaggle/Colab free tiers. A single run is well within the free quota.
