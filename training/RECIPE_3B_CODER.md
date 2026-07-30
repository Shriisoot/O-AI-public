# Recipe: a 3B "coding + common sense" model → GGUF

This is the exact, copy-paste job for building a **3B model fine-tuned only on coding
and common-sense reasoning**, then exporting it as a GGUF you load in O-AI.

It runs on the trainer you already have (`training/oai_studio_train.py`). Nothing new to
write — this file is the plan, the commands, and the honest numbers.

---

## The honest part first

I cannot train this on the Mac in this session. A 3B fine-tune needs a real CUDA GPU with
~20–24 GB of VRAM, and the run takes hours. This Mac has no such GPU. So the deliverable
here is the **exact job you run on a rented GPU**, which then produces the `.gguf` file.
That is the same design as the whole O-AI Studio pipeline: prompt in, GPU does the work,
GGUF out.

Also honest: a 3B model will not equal Claude or Codex in general. What it *can* be is
genuinely good at everyday coding and careful, low-mistake reasoning, because we start
from a strong 3B coding base and only sharpen it — we are not trying to teach it the whole
world. See "What to expect" at the bottom.

---

## 1. Rent a GPU (pick one)

Any of these gives you the ~24 GB card this needs. Cheapest first.

| Service   | Card to pick        | ~Price   | Notes                                        |
|-----------|---------------------|----------|----------------------------------------------|
| Vast.ai   | RTX 4090 (24 GB)    | ~$0.40/h | Cheapest. A bit more setup friction.         |
| RunPod    | RTX 4090 / A5000    | ~$0.50/h | Best default. Use a PyTorch template.        |
| Modal     | A10G / A100-40GB    | pay/sec  | Good if you want it to spin up per job.      |
| Kaggle    | free T4×2 / P100    | free     | Works with `--preset fast`; slower, 12h cap. |

Besides the GPU itself, the box needs: **~32 GB system RAM**, **~60 GB disk** (base model +
llama.cpp + checkpoints + GGUF), and CUDA 12.x. The RunPod/Vast PyTorch templates already
have all of that.

## 2. Set it up (once, on the GPU box)

```bash
git clone https://github.com/shriisoot/O-AI.git
cd O-AI/training
pip install -r requirements.txt
# GGUF export needs llama.cpp's converter next to the script:
git clone https://github.com/ggerganov/llama.cpp
```

## 3. Run the job (this is the whole thing)

```bash
python oai_studio_train.py auto \
  --task "a compact coding assistant: writes, fixes and explains code across Python, JavaScript, HTML/CSS and shell, and reasons with careful everyday common sense so it makes very few mistakes. It admits when it is unsure instead of guessing." \
  --base Qwen/Qwen2.5-Coder-3B-Instruct \
  --teacher Qwen/Qwen2.5-7B-Instruct \
  --seed-file oai_seed.jsonl \
  --n 2500 --epochs 3 --preset balanced \
  --quant Q4_K_M \
  --out oai-coder-3b \
  --deadline-hours 12
```

That single command runs the full pipeline: discover/synthesize the dataset → QLoRA
fine-tune → evaluate base-vs-tuned → export GGUF. The file lands at
`oai-coder-3b/OAI.gguf` (Q4_K_M, ~2 GB). Download it, then in O-AI use **Model Manager →
Browse & Load GGUF**.

### Why these choices

- **`Qwen/Qwen2.5-Coder-3B-Instruct`** — the strongest 3B coding base available. Starting
  here is what makes a 3B model punch above its size; we sharpen it rather than teach
  coding from zero.
- **Teacher `Qwen2.5-7B-Instruct`** — generates and critiques the synthetic training data
  on the same GPU. Bump to `Qwen/Qwen2.5-14B-Instruct` if you rent a 40 GB+ card; the data
  quality gets better and so does the final model.
- **`Q4_K_M`** — 4-bit quant, the sweet spot for running a 3B locally: small file, fast,
  minimal quality loss. Use `Q5_K_M` if you want a little more quality and don't mind size.

## 4. Make it "only coding + common sense" (the focus)

The `--task` string above already scopes it. To ground it in real data instead of only
synthetic, pass a real dataset for one of the two halves and let synthesis cover the other.
Good, openly-licensed choices to blend in via `--dataset` or by appending to the seed file:

- **Coding:** `ise-uiuc/Magicoder-Evol-Instruct-110K`, `m-a-p/CodeFeedback-Filtered-Instruction`
- **Common sense / careful reasoning:** `tau/commonsense_qa`, `allenai/openbookqa`, a slice
  of `HuggingFaceH4/no_robots`

Keep the blend roughly **70% coding / 30% common-sense**. That ratio is what keeps it a
coding model that also reasons sensibly, rather than a general chatbot that also codes.

To hard-limit scope, the seed file (`oai_seed.jsonl`) should contain ONLY coding and
common-sense examples plus a handful of "I'm not sure, here's how I'd check" refusals —
that last part is what cuts confident-but-wrong answers.

## What to expect (honest)

- **Time:** ~4–8 h on a 4090 at these settings (`--preset fast` ≈ half that, lower quality).
- **Cost:** roughly **$2–6** of GPU time end to end.
- **Quality:** clearly better than a generic 3B, and very usable for day-to-day coding —
  scaffolding, bug fixes, explaining code, small scripts. It will still lose to Claude/Codex
  on long, multi-file, or deeply novel problems. That gap is a parameter-count ceiling, not
  a data problem, so no amount of fine-tuning closes it fully at 3B.
- **Where it shines:** paired with O-Code's build flow (which writes the files and runs a
  preview), a sharp 3B is enough for a lot of real tasks, because the scaffolding does the
  heavy lifting and the model just fills in code.

If you want, when you're on the GPU box I can walk the run line by line and read the
eval report with you to decide whether to ship that checkpoint or retrain with more data.
