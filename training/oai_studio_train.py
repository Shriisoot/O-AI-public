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
#   3) TRAIN a model on it (4-bit QLoRA — fits a 20 GB GPU), checkpointing so a
#      session cut-off never loses work, and EXPORTING early,
#   4) EVALUATE the result on a held-out split,
#   5) EXPORT to GGUF for the O-AI desktop app.
#
# Built for a 20 GB A100 partition / ~22 h slot. No multi-node/HPC. No API keys.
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
def load_4bit(model_id):
    torch = _lazy_torch()
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    tok = AutoTokenizer.from_pretrained(model_id, trust_remote_code=True)
    if tok.pad_token is None: tok.pad_token = tok.eos_token
    bnb = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4",
                             bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True)
    model = AutoModelForCausalLM.from_pretrained(model_id, quantization_config=bnb,
                                                 device_map="auto", trust_remote_code=True)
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

def synthesize(task, n, out_path, teacher_id, budget, do_research=True):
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

    log(f"synthesize: generated {len(rows)} raw examples over {i} distinct cases, running the CRITIC filter…")
    kept = _critic_filter(model, tok, task, rows, budget)
    free(model, tok)

    random.shuffle(kept)
    n_test = max(10, int(len(kept) * 0.1))
    test, train = kept[:n_test], kept[n_test:]
    _write_chat_jsonl(train, out_path)
    _write_chat_jsonl(test, out_path.replace(".jsonl", "") + ".test.jsonl")
    log(f"synthesize: kept {len(kept)} good examples → {len(train)} train / {len(test)} test written to {out_path}")
    return out_path

def _critic_filter(model, tok, task, rows, budget):
    kept = []
    for i, r in enumerate(rows):
        if not budget.ok(reserve_min=75):  # never let the critic eat the training budget
            kept.extend(rows[i:]); log("critic: low on time — keeping the rest unfiltered"); break
        judge = chat_generate(model, tok, [
            {"role": "system", "content": "You are a strict data-quality judge. Reply with ONLY a single number 1-5 for how correct AND useful this example is for the task. 5 = excellent, 1 = wrong/useless."},
            {"role": "user", "content": f"Task: {task}\n\nInstruction: {r['instruction']}\n\nResponse: {r['response']}\n\nScore (1-5):"}
        ], max_new=4, temperature=0.0)
        m = re.search(r"[1-5]", judge)
        if m and int(m.group(0)) >= 4: kept.append(r)
        if (i + 1) % 25 == 0: log(f"critic: judged {i+1}/{len(rows)}, kept {len(kept)}")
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

# ══════════════════════════════════════════════════════════════════════════════
# 3) TRAIN — QLoRA, session-safe (checkpoints + early export)
# ══════════════════════════════════════════════════════════════════════════════
def train(data_path, base_id, out_dir, epochs, lr, maxlen, budget):
    torch = _lazy_torch()
    from datasets import load_dataset
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training, PeftModel
    from transformers import TrainerCallback
    from trl import SFTTrainer, SFTConfig
    os.makedirs(out_dir, exist_ok=True)

    model, tok = load_4bit(base_id)
    model = prepare_model_for_kbit_training(model)
    model.config.use_cache = False
    lora = LoraConfig(r=16, lora_alpha=32, lora_dropout=0.05, bias="none", task_type="CAUSAL_LM",
                      target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"])
    model = get_peft_model(model, lora)
    model.print_trainable_parameters()

    ds = load_dataset("json", data_files=data_path, split="train")
    def fmt(ex): return {"text": tok.apply_chat_template(ex["messages"], tokenize=False, add_generation_prompt=False)}
    ds = ds.map(fmt, remove_columns=ds.column_names)
    log(f"train: {len(ds)} examples, base {base_id}, {epochs} epochs")

    adapter_dir = os.path.join(out_dir, "adapter")
    class Guard(TrainerCallback):
        # stop early (and cleanly) if we're about to run out of session, so we still export
        def on_step_end(self, args, state, control, **kw):
            if not budget.ok(reserve_min=40):
                log("train: session time nearly up → stopping to export what we have")
                control.should_training_stop = True
            return control
    cfg = SFTConfig(output_dir=out_dir, num_train_epochs=epochs, per_device_train_batch_size=2,
                    gradient_accumulation_steps=8, learning_rate=lr, lr_scheduler_type="cosine",
                    warmup_ratio=0.05, logging_steps=5, save_strategy="steps", save_steps=50,
                    save_total_limit=2, bf16=True, max_seq_length=maxlen, packing=False,
                    dataset_text_field="text", report_to="none")
    trainer = SFTTrainer(model=model, args=cfg, train_dataset=ds, tokenizer=tok, callbacks=[Guard()])
    try:
        trainer.train()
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
def evaluate(model_dir, test_path, teacher_id, budget, limit=20):
    if not os.path.exists(test_path):
        log(f"evaluate: no test file at {test_path} — skipping"); return None
    tests = [json.loads(l) for l in open(test_path, encoding="utf-8")][:limit]
    model, tok = load_4bit(model_dir)
    preds = []
    for t in tests:
        msgs = [m for m in t["messages"] if m["role"] != "assistant"]
        preds.append((t["messages"][-1]["content"], chat_generate(model, tok, msgs, max_new=400, temperature=0.2)))
    free(model, tok)
    # judge with the teacher
    judge_m, judge_t = load_4bit(teacher_id)
    scores = []
    for gold, pred in preds:
        if not budget.ok(reserve_min=20): break
        j = chat_generate(judge_m, judge_t, [
            {"role": "system", "content": "Rate the model answer 1-5 for correctness/helpfulness vs the reference. Reply ONLY a number 1-5."},
            {"role": "user", "content": f"Reference: {gold}\n\nModel answer: {pred}\n\nScore:"}], max_new=4, temperature=0.0)
        m = re.search(r"[1-5]", j); scores.append(int(m.group(0)) if m else 3)
    free(judge_m, judge_t)
    avg = sum(scores) / len(scores) if scores else 0
    log(f"evaluate: average quality {avg:.2f}/5 over {len(scores)} held-out examples")
    return avg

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
    log(f"export: ✅ GGUF ready → {final}  (download this and drop it in the O-AI app's oai-models/ folder)")
    return final

# ══════════════════════════════════════════════════════════════════════════════
# Orchestration
# ══════════════════════════════════════════════════════════════════════════════
def cmd_auto(a):
    budget = Budget(a.deadline_hours)
    data = a.dataset
    if not data:
        found = discover(a.task)
        # (For simplicity we always synthesize a fresh, task-specific set. Discovered
        #  datasets are surfaced above so you can plug one in with --dataset if you prefer.)
        data = os.path.join(a.out, "dataset.jsonl"); os.makedirs(a.out, exist_ok=True)
        synthesize(a.task, a.n, data, a.teacher, budget, do_research=not a.no_research)
    test = data.replace(".jsonl", "") + ".test.jsonl"
    merged = train(data, a.base, a.out, a.epochs, a.lr, a.maxlen, budget)
    try: evaluate(merged, test, a.teacher, budget)
    except Exception as e: log(f"evaluate: skipped ({e})")
    gguf = os.path.join(a.out, "OAI.gguf")
    if not a.no_export:
        try: export_gguf(merged, gguf, a.quant)
        except Exception as e: log(f"export: failed ({e}) — the merged model in {merged} is still usable")
    log("AUTO DONE. Remember to DOWNLOAD your model before the session ends.")

def main():
    p = argparse.ArgumentParser(description="O-AI Studio Trainer — the AI that builds AIs")
    sub = p.add_subparsers(dest="cmd", required=True)
    def common(sp):
        sp.add_argument("--base", default="Qwen/Qwen2.5-Coder-7B-Instruct")
        sp.add_argument("--teacher", default="Qwen/Qwen2.5-7B-Instruct")
        sp.add_argument("--out", default="oai-model")
        sp.add_argument("--n", type=int, default=1500)
        sp.add_argument("--epochs", type=float, default=3.0)
        sp.add_argument("--lr", type=float, default=2e-4)
        sp.add_argument("--maxlen", type=int, default=2048)
        sp.add_argument("--quant", default="Q4_K_M")
        sp.add_argument("--deadline-hours", type=float, default=20.0, dest="deadline_hours")
        sp.add_argument("--no-research", action="store_true")
        sp.add_argument("--no-export", action="store_true")
    ap = sub.add_parser("auto"); ap.add_argument("--task", required=True); ap.add_argument("--dataset", default=""); common(ap)
    dp = sub.add_parser("discover"); dp.add_argument("--task", required=True)
    syp = sub.add_parser("synthesize"); syp.add_argument("--task", required=True); syp.add_argument("--data", default="dataset.jsonl"); common(syp)
    tp = sub.add_parser("train"); tp.add_argument("--data", required=True); common(tp)
    ep = sub.add_parser("evaluate"); ep.add_argument("--model", required=True); ep.add_argument("--test", required=True); common(ep)
    xp = sub.add_parser("export"); xp.add_argument("--model", required=True); xp.add_argument("--gguf", default="OAI.gguf"); xp.add_argument("--quant", default="Q4_K_M")
    a = p.parse_args()

    if a.cmd == "auto": cmd_auto(a)
    elif a.cmd == "discover": discover(a.task)
    elif a.cmd == "synthesize": synthesize(a.task, a.n, a.data, a.teacher, Budget(a.deadline_hours), do_research=not a.no_research)
    elif a.cmd == "train": train(a.data, a.base, a.out, a.epochs, a.lr, a.maxlen, Budget(a.deadline_hours))
    elif a.cmd == "evaluate": evaluate(a.model, a.test, a.teacher, Budget(a.deadline_hours))
    elif a.cmd == "export": export_gguf(a.model, a.gguf, a.quant)

if __name__ == "__main__":
    main()
