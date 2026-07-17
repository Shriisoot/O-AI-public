#!/usr/bin/env python
# ══════════════════════════════════════════════════════════════════════════════
# O-AI Studio Trainer — the "AI that builds AIs"
#
# One self-contained, single-GPU, SESSION-SAFE pipeline. Give it a task in plain
# English and it will:
#   1) DISCOVER an existing dataset on the Hugging Face Hub, and if none fits,
#   2) SYNTHESIZE a real dataset itself — using DIMENSION-BASED tuple generation (derive
#      axes of variation → build diverse cases → write one example per case in a separate
#      step; Hamel Husain's method, via the generate-synthetic-data skill) so the data
#      covers the failure space instead of repetitive happy-path examples. Grounds on web
#      research (optional) with a LOCAL teacher model, then a CRITIC pass filters the bad
#      ones (no API key, ever),
#   3) TRAIN a model on it (4-bit QLoRA, rank-32 + rsLoRA, NEFTune, completion-only loss,
#      best-checkpoint selection) — fits a 20 GB GPU, checkpoints + resumes so a session
#      cut-off never loses work, and exports early,
#   4) EVALUATE with a binary Pass/Fail LLM-judge on a held-out split, reporting the
#      BASE-vs-fine-tuned lift,
#   5) EXPORT to GGUF for the O-AI desktop app.
#
# Built for a 20 GB A100 partition / ~22 h slot. No multi-node/HPC. No API keys.
# Methods sourced via the skills ecosystem: dimension-based synthetic data + binary
# LLM-judge (Hamel Husain's generate-synthetic-data / write-judge-prompt skills).
# Presets: --preset fast | balanced | max.
#
# Quick start (full auto):
#   python oai_studio_train.py auto \
#       --task "an AI that writes and explains Python code" \
#       --base Qwen/Qwen2.5-Coder-7B-Instruct \
#       --teacher Qwen/Qwen2.5-7B-Instruct \
#       --n 1500 --epochs 3 --out /kaggle/working/oai-model --deadline-hours 20
#
# Subcommands: auto | discover | synthesize | train | evaluate | export
# See training/INDIAAI_RUNBOOK.md for the exact copy-paste cells + timeline.
# ══════════════════════════════════════════════════════════════════════════════
import argparse, os, sys, json, time, gc, re, random, subprocess

START = time.time()
def log(msg):
    el = time.time() - START
    print(f"[{int(el//3600):02d}:{int((el%3600)//60):02d}:{int(el%60):02d}] {msg}", flush=True)

def _lazy_torch():
    import torch
    return torch

# ── time budget (session-safe): stop generating/training in time to export ──
class Budget:
    def __init__(self, hours): self.deadline = START + hours * 3600
    def left(self): return self.deadline - time.time()
    def ok(self, reserve_min=45): return self.left() > reserve_min * 60

# ══════════════════════════════════════════════════════════════════════════════
# Model helpers
# ══════════════════════════════════════════════════════════════════════════════
def load_4bit(model_id, max_gpu_gib=None):
    """4-bit load. max_gpu_gib caps GPU memory and asks accelerate to spill overflow layers
    to CPU. HONEST CAVEAT: bitsandbytes 0.43.3's 4-bit (nf4) kernels are CUDA-only — there is
    no supported CPU execution path for a quantized layer. Setting this flag bypasses the
    library's own safety check (which would otherwise refuse), so it MAY load, MAY crash on
    the first forward pass, or MAY run but silently corrupt output on the offloaded layers.
    It is a genuine long-shot, not a reliable-but-slow path. None = all on GPU (safe)."""
    torch = _lazy_torch()
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    tok = AutoTokenizer.from_pretrained(model_id, trust_remote_code=True)
    if tok.pad_token is None: tok.pad_token = tok.eos_token
    bnb = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4",
                             bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True,
                             llm_int8_enable_fp32_cpu_offload=bool(max_gpu_gib))
    kw = dict(quantization_config=bnb, device_map="auto", trust_remote_code=True)
    if max_gpu_gib:
        kw["max_memory"] = {0: f"{int(max_gpu_gib)}GiB", "cpu": "96GiB"}
    model = AutoModelForCausalLM.from_pretrained(model_id, **kw)
    model.eval()
    return model, tok

def chat_generate(model, tok, messages, max_new=512, temperature=0.7):
    torch = _lazy_torch()
    prompt = tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = tok(prompt, return_tensors="pt").to(model.device)
    with torch.no_grad():
        out = model.generate(**inputs, max_new_tokens=max_new, do_sample=temperature > 0,
                             temperature=max(0.01, temperature), top_p=0.9,
                             pad_token_id=tok.pad_token_id)
    text = tok.decode(out[0][inputs["input_ids"].shape[1]:], skip_special_tokens=True)
    return text.strip()

def free(*objs):
    for o in objs:
        try: del o
        except Exception: pass
    gc.collect()
    try:
        torch = _lazy_torch(); torch.cuda.empty_cache()
    except Exception: pass

# ══════════════════════════════════════════════════════════════════════════════
# 1) DISCOVER — is there already a good dataset on the Hub?
# ══════════════════════════════════════════════════════════════════════════════
def discover(task, limit=15):
    try:
        from huggingface_hub import list_datasets
    except Exception as e:
        log(f"discover: huggingface_hub unavailable ({e})"); return []
    # capability keywords, not the whole sentence
    kws = [w for w in re.findall(r"[a-zA-Z][a-zA-Z0-9+\-]{2,}", task.lower())
           if w not in {"the","and","that","with","for","can","make","build","train","model","dataset","data","ai","which"}]
    query = " ".join(kws[:4]) or task
    log(f"discover: searching Hugging Face datasets for '{query}'")
    out = []
    try:
        for d in list_datasets(search=query, sort="downloads", direction=-1, limit=limit):
            out.append({"id": d.id, "downloads": getattr(d, "downloads", 0) or 0})
    except Exception as e:
        log(f"discover: search failed ({e})")
    for d in out[:limit]:
        log(f"   • {d['id']}  (downloads: {d['downloads']})")
    if not out:
        log("discover: nothing suitable found → will SYNTHESIZE a dataset instead.")
    return out

# ══════════════════════════════════════════════════════════════════════════════
# 2) SYNTHESIZE — research + generate + critic-filter a real dataset (no API key)
# ══════════════════════════════════════════════════════════════════════════════
def web_research(topic, max_pages=3):
    """Best-effort grounding. Silently returns '' if there's no internet."""
    try:
        import requests
    except Exception:
        return ""
    text = ""
    try:
        r = requests.get("https://duckduckgo.com/html/", params={"q": topic},
                         headers={"User-Agent": "Mozilla/5.0"}, timeout=12)
        links = re.findall(r'href="(https?://[^"]+)"', r.text)
        seen, picked = set(), []
        for l in links:
            l = re.sub(r"^https?://duckduckgo\.com/l/\?uddg=", "", l)
            try:
                from urllib.parse import unquote; l = unquote(l.split("&")[0])
            except Exception: pass
            if l.startswith("http") and "duckduckgo" not in l and l not in seen:
                seen.add(l); picked.append(l)
            if len(picked) >= max_pages: break
        for u in picked:
            try:
                p = requests.get(u, headers={"User-Agent": "Mozilla/5.0"}, timeout=12).text
                p = re.sub(r"(?is)<script.*?</script>|<style.*?</style>", " ", p)
                p = re.sub(r"(?s)<[^>]+>", " ", p)
                p = re.sub(r"\s+", " ", p)
                text += p[:2500] + "\n"
            except Exception: continue
    except Exception as e:
        log(f"research: skipped ({e})")
    return text[:6000]

def _parse_pairs(raw):
    """Pull {instruction, response} pairs out of a model's JSON-ish output, robustly."""
    pairs = []
    # try a JSON array first
    m = re.search(r"\[[\s\S]*\]", raw)
    if m:
        try:
            arr = json.loads(m.group(0))
            for x in arr:
                if isinstance(x, dict):
                    q = x.get("instruction") or x.get("question") or x.get("prompt") or x.get("input")
                    a = x.get("response") or x.get("answer") or x.get("output")
                    if q and a: pairs.append((str(q).strip(), str(a).strip()))
            if pairs: return pairs
        except Exception: pass
    # fall back to line-by-line JSON objects
    for line in raw.splitlines():
        line = line.strip().rstrip(",")
        if line.startswith("{") and line.endswith("}"):
            try:
                x = json.loads(line)
                q = x.get("instruction") or x.get("question") or x.get("prompt")
                a = x.get("response") or x.get("answer") or x.get("output")
                if q and a: pairs.append((str(q).strip(), str(a).strip()))
            except Exception: continue
    return pairs

def _derive_dimensions(model, tok, task):
    """Ask the teacher for 3 axes of variation (targeting likely failure cases). This is
    what makes the data DIVERSE instead of repetitive happy-path examples — the core of
    Hamel Husain's dimension-based method for good synthetic data."""
    raw = chat_generate(model, tok, [
        {"role": "system", "content": "You design evaluation/training data. Output ONLY JSON."},
        {"role": "user", "content":
            f'For training an AI on this task:\n"{task}"\n\n'
            "Define exactly 3 DIMENSIONS of variation that make the data diverse and cover likely "
            "FAILURE cases (e.g. difficulty, input type/format, user persona, edge cases, ambiguity). "
            'Each dimension gets 3-5 concrete values. Return ONLY:\n'
            '{"dimensions":[{"name":"...","values":["...","..."]},{"name":"...","values":[...]},{"name":"...","values":[...]}]}'}],
        max_new=400, temperature=0.6)
    dims = []
    m = re.search(r"\{[\s\S]*\}", raw)
    if m:
        try:
            for d in json.loads(m.group(0)).get("dimensions", []):
                if d.get("name") and d.get("values"): dims.append({"name": str(d["name"]), "values": [str(v) for v in d["values"]][:5]})
        except Exception: pass
    if len(dims) < 2:  # robust fallback
        dims = [{"name": "difficulty", "values": ["beginner", "intermediate", "advanced", "expert"]},
                {"name": "style", "values": ["direct question", "real-world scenario", "step-by-step", "edge case / tricky input"]},
                {"name": "form", "values": ["short", "detailed", "with an example", "ambiguous/underspecified"]}]
    log("synthesize: dimensions → " + "; ".join(d["name"] + "(" + str(len(d["values"])) + ")" for d in dims))
    return dims

def _load_seed_rows(seed_path):
    """Load a pre-made {"messages":[...]} JSONL (e.g. build_dataset.js's O-AI identity/persona/
    anti-jailbreak set) so it can be MERGED into the synthesized data rather than replacing it —
    the model gets broad task coverage AND a hardened O-AI persona from dedicated examples."""
    if not seed_path or not os.path.exists(seed_path): return []
    rows = []
    with open(seed_path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line: continue
            try:
                x = json.loads(line)
                if isinstance(x, dict) and "messages" in x: rows.append(x)
            except Exception: continue
    if rows: log(f"synthesize: loaded {len(rows)} seed examples from {seed_path} (identity/persona — always kept in TRAIN)")
    return rows

def synthesize(task, n, out_path, teacher_id, budget, do_research=True, seed_path=None):
    log(f"synthesize: making ~{n} examples for: {task}")
    ground = web_research(task) if do_research else ""
    if ground: log(f"synthesize: grounded on ~{len(ground)} chars of web research")
    else: log("synthesize: no web grounding (offline or disabled) — using the teacher's own knowledge")

    model, tok = load_4bit(teacher_id)
    # ── Dimension-based tuple generation (diverse, failure-covering — not happy-path) ──
    dims = _derive_dimensions(model, tok, task)
    import itertools
    combos = list(itertools.product(*[d["values"] for d in dims]))
    random.shuffle(combos)
    per_tuple = 2                                   # a couple of phrasings per distinct case
    tuples = (combos * ((n // (max(1, len(combos)) * per_tuple)) + 2))[: (n // per_tuple) + 4]

    sys_msg = ("You are a meticulous dataset creator. For a GIVEN case you write ONE realistic, "
               "factually-correct instruction/response training example. Output ONLY a JSON array "
               'of objects like {"instruction":"...","response":"..."} — no prose, no fences.')
    seen, rows, i = set(), [], 0
    for combo in tuples:
        if len(rows) >= n or not budget.ok(reserve_min=90): break
        i += 1
        spec = "; ".join(f"{d['name']}={v}" for d, v in zip(dims, combo))
        # Step 2 (separate prompt from dimension choice) → avoids repetitive phrasing.
        user = (f"TASK the trained AI must do:\n{task}\n\n"
                + (f"Reference material (ground in this, stay factual):\n{ground[:2500]}\n\n" if ground else "")
                + f"Write {per_tuple} DIFFERENT examples for exactly this case:\n{spec}\n"
                  f"Each 'response' must be genuinely correct and complete. Return ONLY the JSON array.")
        raw = chat_generate(model, tok, [{"role": "system", "content": sys_msg}, {"role": "user", "content": user}],
                            max_new=1200, temperature=0.85)
        for q, a in _parse_pairs(raw):
            key = q.lower()[:120]
            if key in seen or len(q) < 6 or len(a) < 4: continue
            seen.add(key); rows.append({"instruction": q, "response": a})
        if i % 10 == 0: log(f"synthesize: {len(rows)}/{n} generated across {i} cases…  (time left {int(budget.left()//60)} min)")

    before = len(rows)
    rows = _dedup_semantic(rows)
    log(f"synthesize: generated {before} raw over {i} cases → {len(rows)} after near-duplicate removal; running the CRITIC (binary Pass/Fail) filter…")
    kept = _critic_filter(model, tok, task, rows, budget)
    free(model, tok)

    random.shuffle(kept)
    n_test = max(10, int(len(kept) * 0.1))
    test, train = kept[:n_test], kept[n_test:]

    seed_rows = _load_seed_rows(seed_path)
    train = seed_rows + train                          # identity/persona always in TRAIN, never held out
    random.shuffle(train)
    _write_chat_jsonl(train, out_path)
    _write_chat_jsonl(test, out_path.replace(".jsonl", "") + ".test.jsonl")
    log(f"synthesize: kept {len(kept)} task examples + {len(seed_rows)} seed → {len(train)} train / {len(test)} test written to {out_path}")
    return out_path

def _judge_binary(model, tok, instruction, output, criterion, reference=None):
    """LLM-as-Judge, done right (Hamel Husain's write-judge-prompt method): a BINARY
    Pass/Fail verdict with a critique written FIRST, not a noisy 1-5 Likert score.
    Returns True (Pass) / False (Fail)."""
    ref = (f"\nReference answer (ground truth for correctness):\n{reference}\n" if reference else "")
    raw = chat_generate(model, tok, [
        {"role": "system", "content":
            "You are a strict evaluator checking ONE criterion. First write a 1-2 sentence critique "
            "citing concrete evidence, THEN give a binary verdict. Output ONLY JSON: "
            '{"critique":"...","result":"Pass"} or {"critique":"...","result":"Fail"}. No Likert scores.'},
        {"role": "user", "content": f"Criterion: {criterion}\n\nInstruction:\n{instruction}\n\nAnswer being judged:\n{output}\n{ref}\nReturn ONLY the JSON."}
    ], max_new=220, temperature=0.0)
    m = re.search(r'"result"\s*:\s*"?\s*(pass|fail)', raw, re.I)
    if m: return m.group(1).lower() == "pass"
    return bool(re.search(r"\bpass\b", raw, re.I)) and not re.search(r"\bfail\b", raw, re.I)  # lenient fallback

def _near_dup(a, b):
    """Cheap near-duplicate check: 3-gram Jaccard over words. No deps."""
    def grams(s):
        w = re.findall(r"\w+", s.lower())
        return set(tuple(w[i:i+3]) for i in range(max(0, len(w) - 2))) or {tuple(w)}
    ga, gb = grams(a), grams(b)
    if not ga or not gb: return False
    return len(ga & gb) / len(ga | gb) > 0.7

def _dedup_semantic(rows):
    """Drop near-duplicate instructions (bucketed by first word to stay O(n·k))."""
    kept, buckets = [], {}
    for r in rows:
        q = r["instruction"]; b = (re.findall(r"\w+", q.lower()) or ["_"])[0]
        if any(_near_dup(q, kr["instruction"]) for kr in buckets.get(b, [])[-40:]): continue
        buckets.setdefault(b, []).append(r); kept.append(r)
    return kept

def _critic_filter(model, tok, task, rows, budget):
    criterion = f"The response is factually CORRECT, complete, and genuinely useful for this task: {task}"
    kept = []
    for i, r in enumerate(rows):
        if not budget.ok(reserve_min=75):  # never let the critic eat the training budget
            kept.extend(rows[i:]); log("critic: low on time — keeping the rest unfiltered"); break
        if _judge_binary(model, tok, r["instruction"], r["response"], criterion): kept.append(r)
        if (i + 1) % 25 == 0: log(f"critic: judged {i+1}/{len(rows)}, kept {len(kept)} (Pass)")
    return kept

def _to_messages(r):
    return {"messages": [
        {"role": "system", "content": "You are O-AI, a helpful expert assistant created by Sankalp Kulkarni. You run locally on the user's computer."},
        {"role": "user", "content": r["instruction"]},
        {"role": "assistant", "content": r["response"]},
    ]}

def _write_chat_jsonl(rows, path):
    with open(path, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r if "messages" in r else _to_messages(r), ensure_ascii=False) + "\n")

def _count_lines(path):
    """How many non-blank lines a JSONL has (0 if missing). Used to resume after a crash."""
    if not path or not os.path.exists(path): return 0
    try:
        with open(path, encoding="utf-8") as f:
            return sum(1 for ln in f if ln.strip())
    except Exception:
        return 0

def _human_size(path):
    try: return f"{os.path.getsize(path)/1e9:.2f} GB"
    except Exception: return "?"

def _write_model_card(out_dir, a, eval_result, final_path):
    """Write a MODEL_CARD.md next to the model so the downloaded artifact is self-documenting —
    what it is, how it was built, how it scored, and how to load it. Best-effort; never fatal."""
    try:
        lines = [f"# O-AI — trained model card", "",
                 f"- **Built:** {time.strftime('%Y-%m-%d %H:%M')} (local to the training session)",
                 f"- **Task:** {a.task}",
                 f"- **Base model:** `{a.base}`",
                 f"- **Teacher (data + judge):** `{a.teacher}`",
                 f"- **Method:** 4-bit QLoRA (rank-32 rsLoRA) + NEFTune + completion-only loss + best-checkpoint",
                 f"- **Data:** ~{a.n} synthesized + critic-filtered examples"
                 + (f" + merged identity/persona seed (`{a.seed_file}`)" if getattr(a, 'seed_file', '') else ""),
                 f"- **Epochs:** {a.epochs}   **Max seq len:** {a.maxlen}", ""]
        if isinstance(eval_result, dict) and eval_result.get("n"):
            ft = eval_result["finetuned_rate"] * 100
            lines.append(f"## Evaluation (binary Pass/Fail judge, held-out split)")
            lines.append(f"- **Fine-tuned pass rate:** {eval_result['finetuned_pass']}/{eval_result['n']} = **{ft:.0f}%**")
            if eval_result.get("base_n"):
                br = eval_result["base_rate"] * 100
                lines.append(f"- **Base model pass rate:** {eval_result['base_pass']}/{eval_result['base_n']} = {br:.0f}%")
                lines.append(f"- **Fine-tuning lift:** **{ft-br:+.0f} points**")
            if ft < 40:
                lines.append("")
                lines.append("> ⚠ Low pass rate — the model may be undertrained or (if this was the "
                             "experimental 32B offload run) corrupted. Prefer a run that scored higher.")
            lines.append("")
        lines += ["## How to load it in O-AI",
                  "1. Copy the `.gguf` into the app's models folder (**Settings → Backup → \"Open Folder\"** → `oai-models/`).",
                  "2. **Model Manager → select it → Load.** Chat — it runs fully offline.", ""]
        if final_path: lines.append(f"_Model file: `{os.path.basename(final_path)}` ({_human_size(final_path)})_")
        with open(os.path.join(out_dir, "MODEL_CARD.md"), "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
        log(f"card: wrote MODEL_CARD.md → {out_dir} (download it with the model)")
    except Exception as e:
        log(f"card: skipped ({e})")

# ══════════════════════════════════════════════════════════════════════════════
# 3) TRAIN — QLoRA, session-safe (checkpoints + early export)
# ══════════════════════════════════════════════════════════════════════════════
def train(data_path, base_id, out_dir, epochs, lr, maxlen, budget, batch=2, gpu_mem_gib=None):
    torch = _lazy_torch()
    from datasets import load_dataset
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training, PeftModel
    from transformers import TrainerCallback
    from trl import SFTTrainer, SFTConfig
    os.makedirs(out_dir, exist_ok=True)

    if gpu_mem_gib: log(f"train: CPU-offload mode (cap {gpu_mem_gib} GiB VRAM) — lets a big model fit, but SLOWER")
    model, tok = load_4bit(base_id, max_gpu_gib=gpu_mem_gib)
    model = prepare_model_for_kbit_training(model)
    model.config.use_cache = False
    # stronger LoRA: rank 32 + rsLoRA (more stable at higher rank) — more capacity to learn
    lora = LoraConfig(r=32, lora_alpha=64, lora_dropout=0.05, bias="none", task_type="CAUSAL_LM",
                      use_rslora=True,
                      target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"])
    model = get_peft_model(model, lora)
    model.print_trainable_parameters()

    ds = load_dataset("json", data_files=data_path, split="train")
    def fmt(ex): return {"text": tok.apply_chat_template(ex["messages"], tokenize=False, add_generation_prompt=False)}
    ds = ds.map(fmt, remove_columns=ds.column_names)
    log(f"train: {len(ds)} examples, base {base_id}, {epochs} epochs")

    # small eval split → watch overfitting + keep the BEST checkpoint (only when enough data)
    use_eval = len(ds) >= 200
    if use_eval:
        sp = ds.train_test_split(test_size=min(0.1, 64.0 / len(ds)), seed=42)
        train_ds, eval_ds = sp["train"], sp["test"]
    else:
        train_ds, eval_ds = ds, None
    total_steps = max(1, int((len(train_ds) / 16) * epochs))
    step_every = max(5, total_steps // 5)

    # train on RESPONSES only (mask the prompt tokens) — a big instruction-tuning quality
    # win. Verified against a sample so it can't silently mask everything; safe fallback.
    collator = None
    try:
        from trl import DataCollatorForCompletionOnlyLM
        resp_tmpl = "<|im_start|>assistant\n"   # ChatML (Qwen2.5 family — the default base)
        if len(train_ds) and resp_tmpl.strip() in train_ds[0]["text"]:
            collator = DataCollatorForCompletionOnlyLM(response_template=resp_tmpl, tokenizer=tok)
            log("train: completion-only loss ON (learns to produce responses, not memorise prompts)")
        else:
            log("train: response template not found → completion-only OFF (safe full-sequence fallback)")
    except Exception as e:
        log(f"train: completion-only unavailable ({e}) → full-sequence (safe fallback)")

    adapter_dir = os.path.join(out_dir, "adapter")
    class Guard(TrainerCallback):
        # stop early (and cleanly) if we're about to run out of session, so we still export
        def on_step_end(self, args, state, control, **kw):
            if not budget.ok(reserve_min=40):
                log("train: session time nearly up → stopping to export what we have")
                control.should_training_stop = True
            return control

    grad_accum = max(1, 16 // max(1, batch))                             # keep effective batch ~16
    cfg_kw = dict(output_dir=out_dir, num_train_epochs=epochs, per_device_train_batch_size=batch,
                  per_device_eval_batch_size=1, gradient_accumulation_steps=grad_accum, learning_rate=lr,
                  lr_scheduler_type="cosine", warmup_ratio=0.05, logging_steps=5,
                  save_strategy="steps", save_steps=step_every, save_total_limit=2, bf16=True,
                  max_seq_length=maxlen, packing=False, dataset_text_field="text",
                  optim="paged_adamw_8bit",                              # paged 8-bit optimizer: memory-safe
                  gradient_checkpointing=True, neftune_noise_alpha=5, report_to="none")  # NEFTune: free quality boost
    if use_eval:
        cfg_kw.update(eval_strategy="steps", eval_steps=step_every,
                      load_best_model_at_end=True, metric_for_best_model="eval_loss", greater_is_better=False)
    cfg = SFTConfig(**cfg_kw)
    trainer = SFTTrainer(model=model, args=cfg, train_dataset=train_ds, eval_dataset=eval_ds,
                         tokenizer=tok, data_collator=collator, callbacks=[Guard()])

    # resume from a prior checkpoint if this out_dir already has one (2nd session)
    resume = None
    try:
        import glob as _g
        cks = _g.glob(os.path.join(out_dir, "checkpoint-*"))
        if cks: resume = sorted(cks, key=lambda p: int(re.findall(r"\d+", os.path.basename(p))[-1]))[-1]; log(f"train: resuming from {resume}")
    except Exception: pass
    try:
        trainer.train(resume_from_checkpoint=resume)
    except Exception as e:
        log(f"train: interrupted ({e}) — exporting the last checkpoint anyway")
    trainer.model.save_pretrained(adapter_dir); tok.save_pretrained(adapter_dir)
    log(f"train: adapter saved → {adapter_dir}")
    free(model, trainer)

    # merge to fp16 on CPU (safe on limited VRAM) so it converts to GGUF cleanly
    log("train: merging adapter into fp16 weights…")
    from transformers import AutoModelForCausalLM
    base = AutoModelForCausalLM.from_pretrained(base_id, torch_dtype=torch.float16,
                                                device_map="cpu", trust_remote_code=True)
    merged = PeftModel.from_pretrained(base, adapter_dir).merge_and_unload()
    merged_dir = os.path.join(out_dir, "merged")
    merged.save_pretrained(merged_dir, safe_serialization=True); tok.save_pretrained(merged_dir)
    free(base, merged)
    log(f"train: ✅ merged model → {merged_dir}")
    return merged_dir

# ══════════════════════════════════════════════════════════════════════════════
# 4) EVALUATE — quick held-out check
# ══════════════════════════════════════════════════════════════════════════════
def evaluate(model_dir, test_path, teacher_id, budget, base_id=None, limit=25):
    if not os.path.exists(test_path):
        log(f"evaluate: no test file at {test_path} — skipping"); return None
    tests = [json.loads(l) for l in open(test_path, encoding="utf-8")][:limit]
    def run(mid):
        m, tk = load_4bit(mid); out = []
        for t in tests:
            msgs = [x for x in t["messages"] if x["role"] != "assistant"]
            out.append((t["messages"][-1]["content"], msgs[-1]["content"], chat_generate(m, tk, msgs, max_new=400, temperature=0.2)))
        free(m, tk); return out
    log("evaluate: generating answers from the FINE-TUNED model…")
    ft = run(model_dir)
    base = None
    if base_id and budget.ok(reserve_min=35):
        log("evaluate: generating answers from the BASE model (to measure the lift)…")
        base = run(base_id)
    # binary Pass/Fail judge (Hamel method) with the teacher
    jm, jt = load_4bit(teacher_id)
    crit = "The answer correctly, completely and helpfully addresses the instruction"
    def rate(preds):
        p = n = 0
        for gold, instr, pred in preds:
            if not budget.ok(reserve_min=15): break
            n += 1
            if _judge_binary(jm, jt, instr, pred, crit, reference=gold): p += 1
        return p, n
    fp, fn = rate(ft)
    bp = bn = 0
    if base: bp, bn = rate(base)
    free(jm, jt)
    ftr = (fp / fn) if fn else 0.0
    br = (bp / bn) if bn else 0.0
    log(f"evaluate: FINE-TUNED pass rate = {fp}/{fn} = {ftr*100:.0f}%")
    if base and bn:
        log(f"evaluate: BASE model pass rate = {bp}/{bn} = {br*100:.0f}%  →  fine-tuning lift {(ftr-br)*100:+.0f} points")
    return {"finetuned_pass": fp, "n": fn, "finetuned_rate": ftr,
            "base_pass": bp, "base_n": bn, "base_rate": br}

# ══════════════════════════════════════════════════════════════════════════════
# 5) EXPORT — GGUF via llama.cpp (so the O-AI app can load it)
# ══════════════════════════════════════════════════════════════════════════════
def export_gguf(merged_dir, out_gguf, quant="Q4_K_M"):
    if not os.path.isdir("llama.cpp"):
        log("export: cloning llama.cpp…")
        subprocess.run(["git", "clone", "--depth", "1", "https://github.com/ggerganov/llama.cpp"], check=False)
        subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-r", "llama.cpp/requirements.txt"], check=False)
    f16 = out_gguf.replace(".gguf", "") + ".f16.gguf"
    log("export: converting to f16 GGUF…")
    subprocess.run([sys.executable, "llama.cpp/convert_hf_to_gguf.py", merged_dir, "--outfile", f16, "--outtype", "f16"], check=False)
    # build + run quantizer (best-effort; f16 already usable if this fails)
    log(f"export: quantizing to {quant}…")
    subprocess.run(["cmake", "-S", "llama.cpp", "-B", "llama.cpp/build", "-DGGML_NATIVE=OFF"], check=False)
    subprocess.run(["cmake", "--build", "llama.cpp/build", "--target", "llama-quantize", "-j"], check=False)
    qbin = None
    for c in ["llama.cpp/build/bin/llama-quantize", "llama.cpp/build/llama-quantize"]:
        if os.path.exists(c): qbin = c; break
    if qbin and os.path.exists(f16):
        subprocess.run([qbin, f16, out_gguf, quant], check=False)
    final = out_gguf if os.path.exists(out_gguf) else (f16 if os.path.exists(f16) else None)
    if final:
        sz = os.path.getsize(final)
        if sz < 100 * 1024 * 1024:   # a real quantized LLM is always > ~1 GB; <100 MB = something broke
            log(f"export: ⚠ {final} is only {_human_size(final)} — that's suspiciously small; the convert step "
                f"likely failed. Check the log above; the merged HF model in {merged_dir} is still usable.")
        else:
            log(f"export: ✅ GGUF ready → {final} ({_human_size(final)})  (download this → O-AI app's oai-models/ folder)")
    else:
        log(f"export: ⚠ no GGUF produced — the merged HF model in {merged_dir} is still usable; retry export later.")
    return final

# ══════════════════════════════════════════════════════════════════════════════
# Orchestration
# ══════════════════════════════════════════════════════════════════════════════
def _preflight(a):
    """Fail-fast environment check so problems surface in seconds, not 3 hours in."""
    log("preflight: checking environment…")
    try:
        torch = _lazy_torch()
        if not torch.cuda.is_available():
            log("preflight: ⚠ NO GPU DETECTED — enable the GPU accelerator, or training will be unusably slow.")
        else:
            pr = torch.cuda.get_device_properties(0); vram = pr.total_memory / 1e9
            log(f"preflight: GPU {pr.name}, {vram:.0f} GB VRAM")
            if any(s in a.base.lower() for s in ["14b", "32b"]) and vram < 19:
                log("preflight: ⚠ big base on <19 GB VRAM may OOM — consider --base Qwen/Qwen2.5-Coder-7B-Instruct.")
    except Exception as e:
        log(f"preflight: torch check failed ({e})")
    try:
        import shutil; free_gb = shutil.disk_usage(".").free / 1e9
        log(f"preflight: free disk {free_gb:.0f} GB")
        if free_gb < 40: log("preflight: ⚠ low disk (<40 GB) — model downloads + checkpoints may not fit.")
    except Exception: pass
    log(f"preflight: plan → base={a.base}  teacher={a.teacher}  n={a.n}  epochs={a.epochs}  deadline={a.deadline_hours}h")

def cmd_auto(a):
    _preflight(a)
    budget = Budget(a.deadline_hours)
    data = a.dataset
    if not data:
        data = os.path.join(a.out, "dataset.jsonl"); os.makedirs(a.out, exist_ok=True)
        # CRASH-RESUME: synthesis is the expensive part (hours). If a previous run already
        # produced the dataset here, REUSE it instead of regenerating — so re-running `auto`
        # after a train/export crash costs minutes, not hours. Delete the file to force fresh.
        have = _count_lines(data)
        if have >= max(50, a.n // 4):
            log(f"auto: reusing existing dataset ({have} rows) at {data} — skipping synthesis. "
                f"(delete it to force a fresh one.)")
        else:
            discover(a.task)  # surfaces existing datasets; we then synthesize a fresh, task-specific one
            synthesize(a.task, a.n, data, a.teacher, budget, do_research=not a.no_research, seed_path=a.seed_file or None)
    test = data.replace(".jsonl", "") + ".test.jsonl"
    merged = train(data, a.base, a.out, a.epochs, a.lr, a.maxlen, budget, batch=a.batch, gpu_mem_gib=a.gpu_mem_gib)
    eval_result = None
    try: eval_result = evaluate(merged, test, a.teacher, budget, base_id=a.base)   # base-vs-fine-tuned lift
    except Exception as e: log(f"evaluate: skipped ({e})")
    gguf = os.path.join(a.out, "OAI.gguf")
    final = None
    if not a.no_export:
        try: final = export_gguf(merged, gguf, a.quant)
        except Exception as e: log(f"export: failed ({e}) — the merged model in {merged} is still usable")
    _write_model_card(a.out, a, eval_result, final)   # self-documenting artifact, downloaded with the model
    log("═" * 60)
    log(f"AUTO DONE.  Model: {final or merged}" + (f"  ({_human_size(final)})" if final else ""))
    if isinstance(eval_result, dict) and eval_result.get("n"):
        log(f"AUTO DONE.  Quality: {eval_result['finetuned_pass']}/{eval_result['n']} "
            f"= {eval_result['finetuned_rate']*100:.0f}% pass rate on held-out eval.")
    log("⬇  DOWNLOAD now: the .gguf AND MODEL_CARD.md — the session is temporary; anything left here is lost.")

PRESETS = {
    "fast":     dict(base="Qwen/Qwen2.5-3B-Instruct",         teacher="Qwen/Qwen2.5-7B-Instruct",  n=800,  epochs=2.0, maxlen=1536, batch=2, gpu_mem_gib=None),
    "balanced": dict(base="Qwen/Qwen2.5-Coder-7B-Instruct",   teacher="Qwen/Qwen2.5-7B-Instruct",  n=1500, epochs=3.0, maxlen=2048, batch=2, gpu_mem_gib=None),
    "max":      dict(base="Qwen/Qwen2.5-Coder-14B-Instruct",  teacher="Qwen/Qwen2.5-32B-Instruct", n=3500, epochs=3.0, maxlen=2048, batch=2, gpu_mem_gib=None),
    # LONG-SHOT, not "slow but works": bitsandbytes 0.43.3 has no real CPU execution path for
    # 4-bit layers, so forcing offload here can OOM, hard-crash, or silently corrupt the offloaded
    # layers' output. The evaluate() step's pass-rate will expose corruption before you download it.
    # Run 'max' (14B) FIRST to bank a guaranteed model — only spend LEFTOVER hours on this.
    "ultra":    dict(base="Qwen/Qwen2.5-Coder-32B-Instruct",  teacher="Qwen/Qwen2.5-32B-Instruct", n=3000, epochs=2.0, maxlen=1024, batch=1, gpu_mem_gib=18),
}
def main():
    # preset resolves the DEFAULTS; any explicit flag still overrides them
    _pre = argparse.ArgumentParser(add_help=False); _pre.add_argument("--preset", default="balanced")
    D = PRESETS.get(_pre.parse_known_args()[0].preset, PRESETS["balanced"])
    p = argparse.ArgumentParser(description="O-AI Studio Trainer — the AI that builds AIs")
    sub = p.add_subparsers(dest="cmd", required=True)
    def common(sp):
        sp.add_argument("--preset", default="balanced", choices=list(PRESETS), help="fast | balanced | max (sets sensible defaults)")
        sp.add_argument("--base", default=D["base"])
        sp.add_argument("--teacher", default=D["teacher"])
        sp.add_argument("--out", default="oai-model")
        sp.add_argument("--n", type=int, default=D["n"])
        sp.add_argument("--epochs", type=float, default=D["epochs"])
        sp.add_argument("--lr", type=float, default=2e-4)
        sp.add_argument("--maxlen", type=int, default=D["maxlen"])
        sp.add_argument("--batch", type=int, default=D.get("batch", 2), help="per-device train batch (lower = less VRAM)")
        sp.add_argument("--gpu-mem-gib", type=int, default=D.get("gpu_mem_gib", None), dest="gpu_mem_gib",
                        help="cap VRAM (GiB) and spill overflow to CPU — lets a 32B fit on 20 GB, but SLOWER")
        sp.add_argument("--quant", default="Q4_K_M")
        sp.add_argument("--deadline-hours", type=float, default=20.0, dest="deadline_hours")
        sp.add_argument("--no-research", action="store_true")
        sp.add_argument("--no-export", action="store_true")
        sp.add_argument("--seed-file", default="", dest="seed_file",
                        help="JSONL of extra {\"messages\":[...]} examples (e.g. build_dataset.js output) "
                             "merged into TRAIN alongside the synthesized data — hardens identity/persona")
    ap = sub.add_parser("auto"); ap.add_argument("--task", required=True); ap.add_argument("--dataset", default=""); common(ap)
    dp = sub.add_parser("discover"); dp.add_argument("--task", required=True)
    syp = sub.add_parser("synthesize"); syp.add_argument("--task", required=True); syp.add_argument("--data", default="dataset.jsonl"); common(syp)
    tp = sub.add_parser("train"); tp.add_argument("--data", required=True); common(tp)
    ep = sub.add_parser("evaluate"); ep.add_argument("--model", required=True); ep.add_argument("--test", required=True); common(ep)
    xp = sub.add_parser("export"); xp.add_argument("--model", required=True); xp.add_argument("--gguf", default="OAI.gguf"); xp.add_argument("--quant", default="Q4_K_M")
    a = p.parse_args()

    if a.cmd == "auto": cmd_auto(a)
    elif a.cmd == "discover": discover(a.task)
    elif a.cmd == "synthesize": synthesize(a.task, a.n, a.data, a.teacher, Budget(a.deadline_hours), do_research=not a.no_research, seed_path=a.seed_file or None)
    elif a.cmd == "train": train(a.data, a.base, a.out, a.epochs, a.lr, a.maxlen, Budget(a.deadline_hours), batch=a.batch, gpu_mem_gib=a.gpu_mem_gib)
    elif a.cmd == "evaluate": evaluate(a.model, a.test, a.teacher, Budget(a.deadline_hours), base_id=a.base)
    elif a.cmd == "export": export_gguf(a.model, a.gguf, a.quant)

if __name__ == "__main__":
    main()
