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

# This script is pure PyTorch — never uses TensorFlow or JAX. But transformers' generic
# type-checking helpers (is_tensor(), used deep inside .generate()) probe ALL installed
# frameworks, including TF, if the tensorflow package happens to be present (it is, on
# Kaggle/Colab's default image) — and that probe imports tensorflow, which pulls in a
# `google.protobuf.runtime_version` symbol our pinned older protobuf (needed elsewhere in
# this exact dependency set) doesn't have, crashing mid-generation with an ImportError that
# has nothing to do with anything this script actually does. Telling transformers up front
# that TF/JAX aren't in play skips that probe entirely — must be set before transformers
# (or anything that imports it) is first imported anywhere in this process.
os.environ.setdefault('USE_TF', 'NO')
os.environ.setdefault('USE_JAX', 'NO')
os.environ.setdefault('USE_TORCH', 'YES')
# PyTorch's default CUDA caching allocator fragments memory under the kind of alloc/free churn
# QLoRA training produces (activations freed every backward step, optimizer states persisting) —
# hit live: a 14B run OOMed with "1.10 GiB free... tried to allocate 1.54 GiB" on a GPU that
# genuinely had that headroom on paper, a classic fragmentation signature (the error message
# itself suggests this exact fix). Must be set before torch is first imported.
os.environ.setdefault('PYTORCH_CUDA_ALLOC_CONF', 'expandable_segments:True')

# ── Compatibility shim: bitsandbytes 0.43.3's triton-based modules unconditionally
# import triton.ops.matmul_perf_model — a submodule newer triton releases (bundled
# with recent torch on Kaggle/Colab, e.g. torch 2.10 pulls in a triton that dropped
# triton.ops entirely) removed. That path is an OPTIONAL triton-accelerated int8
# matmul kernel bitsandbytes tries to import eagerly even though this script's
# actual QLoRA 4-bit loading never calls into it — so a stub is enough to let the
# real import succeed instead of crashing training before a single example is made.
def _patch_triton_ops_compat():
    try:
        import triton.ops  # noqa: F401 — already present, nothing to patch
    except ImportError:
        import types
        fake_ops = types.ModuleType("triton.ops")
        fake_mm = types.ModuleType("triton.ops.matmul_perf_model")
        fake_mm.early_config_prune = lambda *a, **k: []
        fake_mm.estimate_matmul_time = lambda *a, **k: 0
        fake_ops.matmul_perf_model = fake_mm
        sys.modules["triton.ops"] = fake_ops
        sys.modules["triton.ops.matmul_perf_model"] = fake_mm
        try:
            import triton
            triton.ops = fake_ops
        except ImportError:
            pass  # no triton at all — bitsandbytes' own import will fail on something else, unrelated to this shim
_patch_triton_ops_compat()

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
def load_4bit(model_id, max_gpu_gib=None, for_generation=True):
    """4-bit load. max_gpu_gib caps GPU memory and asks accelerate to spill overflow layers
    to CPU. HONEST CAVEAT: bitsandbytes 0.43.3's 4-bit (nf4) kernels are CUDA-only — there is
    no supported CPU execution path for a quantized layer. Setting this flag bypasses the
    library's own safety check (which would otherwise refuse), so it MAY load, MAY crash on
    the first forward pass, or MAY run but silently corrupt output on the offloaded layers.
    It is a genuine long-shot, not a reliable-but-slow path. None = all on GPU (safe).
    for_generation=True left-pads the tokenizer, REQUIRED for correct batched decoder-only
    generation (see chat_generate_batch). The model being TRAINED must load with
    for_generation=False — the trainer's collator expects standard right-padding."""
    torch = _lazy_torch()
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    tok = AutoTokenizer.from_pretrained(model_id, trust_remote_code=True)
    if tok.pad_token is None: tok.pad_token = tok.eos_token
    if for_generation: tok.padding_side = "left"
    bnb = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4",
                             bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True,
                             llm_int8_enable_fp32_cpu_offload=bool(max_gpu_gib))
    kw = dict(quantization_config=bnb, device_map="auto", trust_remote_code=True)
    n_gpu = torch.cuda.device_count() if torch.cuda.is_available() else 0
    if max_gpu_gib:
        # An explicit cap only ever constrained device 0 here — on a multi-GPU box any OTHER
        # visible GPU was left completely uncapped by max_memory, defeating the point of a
        # shared budget. Apply the same cap to every visible GPU.
        mm = {i: f"{int(max_gpu_gib)}GiB" for i in range(max(1, n_gpu))}
        mm["cpu"] = "96GiB"
        kw["max_memory"] = mm
    elif n_gpu > 1 and not for_generation:
        # TRAINING on multiple GPUs, no explicit cap: accelerate's raw device_map="auto"
        # balances by LAYER COUNT, not by headroom for backward-pass activations/gradients/
        # optimizer state, which concentrate wherever training compute actually lands — this
        # OOMed live on GPU 1 (14.56 GiB total, already 13.46 GiB in use before the backward
        # pass could allocate 1.5 GiB more) while other GPUs had slack. Explicitly cap every
        # GPU to the SAME conservative budget (smallest free GPU minus headroom) so weight
        # placement is forced even AND every GPU keeps real room for training overhead.
        try:
            free_gib = [torch.cuda.mem_get_info(i)[0] / (1024**3) for i in range(n_gpu)]
            cap = max(4, min(free_gib) - 3.0)  # 3 GiB reserved per GPU for activations/optimizer/grads
            kw["max_memory"] = {i: f"{cap:.1f}GiB" for i in range(n_gpu)}  # GPU-only — CPU 4-bit exec is unsupported (see docstring)
            log(f"load_4bit: balancing {n_gpu} GPUs at {cap:.1f} GiB each (training)")
        except Exception:
            pass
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

def chat_generate_batch(model, tok, list_of_messages, max_new=512, temperature=0.7):
    """TRUE batched generation: N independent conversations in ONE forward pass. This is the
    single biggest synthesis/critic/eval speed lever — single-sequence generation on a fixed
    GPU is heavily memory-bandwidth-bound (most of the cost is streaming the model's weights
    through, not the compute), so batching amortizes that fixed cost across many sequences at
    once instead of paying it per-example. Requires a LEFT-padded tokenizer (load_4bit(...,
    for_generation=True)) so every sequence's real content ends at the same final position —
    that's what makes `row[gen_len:]` a correct slice for every row in the batch below."""
    torch = _lazy_torch()
    prompts = [tok.apply_chat_template(m, tokenize=False, add_generation_prompt=True) for m in list_of_messages]
    enc = tok(prompts, return_tensors="pt", padding=True, truncation=True, max_length=4096).to(model.device)
    with torch.no_grad():
        out = model.generate(**enc, max_new_tokens=max_new, do_sample=temperature > 0,
                             temperature=max(0.01, temperature), top_p=0.9,
                             pad_token_id=tok.pad_token_id)
    gen_len = enc["input_ids"].shape[1]   # identical for every row — left-padding aligns all prompts here
    return [tok.decode(row[gen_len:], skip_special_tokens=True).strip() for row in out]

def _reclaim_gpu():
    """Call AFTER `del`-ing your own last reference(s) to a GPU-resident model, in the SAME
    scope as the del (e.g. `del model, tok; _reclaim_gpu()`) — gc.collect() only reclaims
    objects that are ALREADY unreachable, and HF/accelerate/bitsandbytes models commonly hold
    internal reference cycles (device-map dispatch hooks, quant-state objects) that plain
    refcounting doesn't break on its own. A helper function CANNOT do the `del` for you — its
    own local `del` only removes ITS reference, not the caller's — so callers must del their
    own names themselves, then call this."""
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

    model, tok = load_4bit(teacher_id)   # for_generation=True (default) — left-padded, batch-ready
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

    # CRASH-RESUME (fine-grained): every generated row is appended to a raw checkpoint file the
    # instant it's parsed. Synthesis is the single longest phase (up to now, ANY interruption —
    # an accidental notebook bump, a transient CUDA error, a killed kernel — lost everything
    # generated so far, since nothing was written to disk until the ENTIRE phase finished. Delete
    # BOTH this file and the final dataset.jsonl to force a truly fresh run.
    raw_path = out_path.replace(".jsonl", "") + ".raw.jsonl"
    seen, rows = set(), []
    if os.path.exists(raw_path):
        try:
            with open(raw_path, encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line: continue
                    try:
                        x = json.loads(line)
                        q, resp = x.get("instruction"), x.get("response")
                        if q and resp:
                            key = q.lower()[:120]
                            if key not in seen: seen.add(key); rows.append({"instruction": q, "response": resp})
                    except Exception: continue
        except UnicodeDecodeError:
            # A hard kill can truncate a write mid multi-byte UTF-8 character (rows are written
            # ensure_ascii=False, so any em-dash/curly-quote/non-English text is raw UTF-8 bytes).
            # Without this guard that single torn byte at EOF would crash the WHOLE resume —
            # losing every cleanly-written row before it, not just the last one.
            log(f"synthesize: {raw_path} has a corrupted trailing byte sequence (mid-write crash) "
                f"— kept the {len(rows)} cleanly-decoded rows before it, discarded the torn tail.")
        if rows: log(f"synthesize: resumed {len(rows)} rows from a previous interrupted run ({raw_path})")
    _ensure_trailing_newline(raw_path)   # a torn last line must not get glued to the next append
    raw_f = open(raw_path, "a", encoding="utf-8")

    GEN_BATCH = max(1, int(os.environ.get("OAI_GEN_BATCH", "4")))  # sequences generated in parallel per call
    log(f"synthesize: batched generation, {GEN_BATCH} cases/call (tune with OAI_GEN_BATCH= if VRAM-tight)")
    i = 0
    bidx = 0
    while len(rows) < n and budget.ok(reserve_min=90):
        chunk = tuples[bidx * GEN_BATCH:(bidx + 1) * GEN_BATCH]
        if not chunk: break   # exhausted the pre-built combo supply (shouldn't normally happen)
        bidx += 1
        msgs_batch = []
        for combo in chunk:
            spec = "; ".join(f"{d['name']}={v}" for d, v in zip(dims, combo))
            # Step 2 (separate prompt from dimension choice) → avoids repetitive phrasing.
            user = (f"TASK the trained AI must do:\n{task}\n\n"
                    + (f"Reference material (ground in this, stay factual):\n{ground[:2500]}\n\n" if ground else "")
                    + f"Write {per_tuple} DIFFERENT examples for exactly this case:\n{spec}\n"
                      f"Each 'response' must be genuinely correct and complete. Return ONLY the JSON array.")
            msgs_batch.append([{"role": "system", "content": sys_msg}, {"role": "user", "content": user}])
        raws = chat_generate_batch(model, tok, msgs_batch, max_new=1200, temperature=0.85)
        for raw in raws:
            for q, resp in _parse_pairs(raw):
                key = q.lower()[:120]
                if key in seen or len(q) < 6 or len(resp) < 4: continue
                seen.add(key); rows.append({"instruction": q, "response": resp})
                raw_f.write(json.dumps({"instruction": q, "response": resp}, ensure_ascii=False) + "\n")
        raw_f.flush(); os.fsync(raw_f.fileno())          # crash-safe: on disk before the next batch starts
        i += len(chunk)
        if bidx % 3 == 0: log(f"synthesize: {len(rows)}/{n} generated across {i} cases…  (time left {int(budget.left()//60)} min)")
    raw_f.close()

    before = len(rows)
    rows = _dedup_semantic(rows)
    log(f"synthesize: generated {before} raw over {i} cases → {len(rows)} after near-duplicate removal; running the CRITIC (binary Pass/Fail) filter…")
    kept = _critic_filter(model, tok, task, rows, budget, out_path=out_path)
    del model, tok; _reclaim_gpu()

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

def _judge_binary_batch(model, tok, items, criterion):
    """LLM-as-Judge, done right (Hamel Husain's write-judge-prompt method): a BINARY Pass/Fail
    verdict with a critique written FIRST, not a noisy 1-5 Likert score — batched (see
    chat_generate_batch) since the critic/eval phases judge hundreds-to-thousands of examples.
    items: list of (instruction, output, reference_or_None). Returns list[bool], same order."""
    msgs_batch = []
    for instruction, output, reference in items:
        ref = (f"\nReference answer (ground truth for correctness):\n{reference}\n" if reference else "")
        msgs_batch.append([
            {"role": "system", "content":
                "You are a strict evaluator checking ONE criterion. First write a 1-2 sentence critique "
                "citing concrete evidence, THEN give a binary verdict. Output ONLY JSON: "
                '{"critique":"...","result":"Pass"} or {"critique":"...","result":"Fail"}. No Likert scores.'},
            {"role": "user", "content": f"Criterion: {criterion}\n\nInstruction:\n{instruction}\n\nAnswer being judged:\n{output}\n{ref}\nReturn ONLY the JSON."}
        ])
    raws = chat_generate_batch(model, tok, msgs_batch, max_new=220, temperature=0.0)
    out = []
    for raw in raws:
        m = re.search(r'"result"\s*:\s*"?\s*(pass|fail)', raw, re.I)
        if m: out.append(m.group(1).lower() == "pass")
        else: out.append(bool(re.search(r"\bpass\b", raw, re.I)) and not re.search(r"\bfail\b", raw, re.I))  # lenient fallback
    return out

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

def _critic_filter(model, tok, task, rows, budget, out_path=None):
    criterion = f"The response is factually CORRECT, complete, and genuinely useful for this task: {task}"
    # CRASH-RESUME: already-judged Pass rows are checkpointed to disk as they're kept, so an
    # interruption mid-critic (thousands of judge calls) doesn't force re-judging from scratch.
    kept_path = (out_path.replace(".jsonl", "") + ".critic.partial.jsonl") if out_path else None
    kept, resumed_keys = [], set()
    if kept_path and os.path.exists(kept_path):
        try:
            with open(kept_path, encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line: continue
                    try:
                        x = json.loads(line)
                        if x.get("instruction") and x.get("response"):
                            kept.append(x); resumed_keys.add(x["instruction"].lower()[:120])
                    except Exception: continue
        except UnicodeDecodeError:
            # Same mid-write-crash guard as synthesize()'s raw.jsonl loader — a torn multi-byte
            # UTF-8 tail must not crash the whole resume and lose every already-judged row.
            log(f"critic: {kept_path} has a corrupted trailing byte sequence (mid-write crash) "
                f"— kept the {len(kept)} cleanly-decoded rows before it, discarded the torn tail.")
        if kept: log(f"critic: resumed {len(kept)} already-judged Pass rows from a previous run")
    if kept_path: _ensure_trailing_newline(kept_path)   # a torn last line must not get glued to the next append
    kept_f = open(kept_path, "a", encoding="utf-8") if kept_path else None
    todo = [r for r in rows if r["instruction"].lower()[:120] not in resumed_keys]

    CRIT_BATCH = max(1, int(os.environ.get("OAI_CRIT_BATCH", "8")))
    judged = len(resumed_keys)
    for bstart in range(0, len(todo), CRIT_BATCH):
        if not budget.ok(reserve_min=75):  # never let the critic eat the training budget
            remaining = todo[bstart:]
            kept.extend(remaining)
            if kept_f:
                for r in remaining: kept_f.write(json.dumps(r, ensure_ascii=False) + "\n")
            log("critic: low on time — keeping the rest unfiltered")
            break
        chunk = todo[bstart:bstart + CRIT_BATCH]
        verdicts = _judge_binary_batch(model, tok, [(r["instruction"], r["response"], None) for r in chunk], criterion)
        for r, ok in zip(chunk, verdicts):
            if ok:
                kept.append(r)
                if kept_f: kept_f.write(json.dumps(r, ensure_ascii=False) + "\n")
        if kept_f: kept_f.flush(); os.fsync(kept_f.fileno())
        judged += len(chunk)
        if (bstart // CRIT_BATCH + 1) % 5 == 0: log(f"critic: judged {judged}/{len(rows)}, kept {len(kept)} (Pass)")
    if kept_f: kept_f.close()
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

def _ensure_trailing_newline(path):
    """Self-heal a checkpoint file left with a torn last line (no trailing \\n) by a hard kill
    mid write()/fsync() — without this, the next append-mode write glues directly onto that
    garbage with no separator, corrupting BOTH the old torn line and the new one into one
    unparseable line (which would then also crash a later resume's json.loads, or worse, break
    the new UnicodeDecodeError guard's assumption that corruption only ever sits at the tail)."""
    try:
        if not os.path.exists(path) or os.path.getsize(path) == 0:
            return
        with open(path, "rb+") as fb:
            fb.seek(-1, os.SEEK_END)
            if fb.read(1) != b"\n":
                fb.write(b"\n")
    except Exception:
        pass  # best-effort; worst case we're back to today's (already-guarded) behavior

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
    # for_generation=False: the trainer's completion-only-loss collator expects standard
    # right-padding — do NOT left-pad the model actually being trained.
    model, tok = load_4bit(base_id, max_gpu_gib=gpu_mem_gib, for_generation=False)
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
    # bf16 needs Ampere+ (A100, RTX 30xx+) — Trainer raises a hard error requesting it on
    # older cards (T4/Turing, P100/Pascal, common on Kaggle/Colab free tiers). Detect and
    # fall back to fp16 instead of assuming the A100 this was originally tuned for.
    _use_bf16 = torch.cuda.is_bf16_supported()
    cfg_kw = dict(output_dir=out_dir, num_train_epochs=epochs, per_device_train_batch_size=batch,
                  per_device_eval_batch_size=1, gradient_accumulation_steps=grad_accum, learning_rate=lr,
                  lr_scheduler_type="cosine", warmup_ratio=0.05, logging_steps=5,
                  save_strategy="steps", save_steps=step_every, save_total_limit=2,
                  bf16=_use_bf16, fp16=not _use_bf16,
                  max_seq_length=maxlen, packing=False, dataset_text_field="text",
                  optim="paged_adamw_8bit",                              # paged 8-bit optimizer: memory-safe
                  gradient_checkpointing=True, gradient_checkpointing_kwargs={"use_reentrant": False},
                  neftune_noise_alpha=5, report_to="none")  # NEFTune: free quality boost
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
    del model, trainer; _reclaim_gpu()

    # Merge to fp16. Loading a 14B model in fp16 is ~28GB — on CPU that's tight-to-over
    # Kaggle's ~29GB system RAM (with the base weights AND the LoRA delta briefly resident
    # together during merge_and_unload, it OOMed and killed the whole session — hit live on
    # a 14B run). The 2x T4 GPUs Kaggle actually gave us have 32GB of VRAM sitting unused at
    # this point (the training model was already freed above) — merge THERE instead: spread
    # the base across both cards with device_map="auto", and low_cpu_mem_usage so transformers
    # streams weights onto the GPUs as it loads instead of fully materializing on CPU first.
    log("train: merging adapter into fp16 weights (on GPU, to avoid CPU-RAM OOM on large bases)…")
    from transformers import AutoModelForCausalLM
    n_gpu = torch.cuda.device_count() if torch.cuda.is_available() else 0
    # A 14B fp16 base (~28GB) barely fits across 2x T4 (32GB) on its own — there isn't enough
    # slack left for accelerate's dispatch_model to also hold the LoRA-adapter load in the SAME
    # layout, so PeftModel.from_pretrained's internal re-dispatch demands somewhere to put the
    # overflow. Give it a real offload_folder (on /tmp, outside Kaggle's working-dir quota) so
    # any layer that doesn't fit spills to disk instead of hard-erroring — this is the exact
    # fix for "We need an `offload_dir` to dispatch this model" hit live on a 14B run.
    import tempfile
    offload_dir = tempfile.mkdtemp(prefix="oai_offload_")
    if n_gpu:
        # Without an explicit max_memory cap, device_map="auto" fills each GPU to its full
        # REPORTED capacity with fp16 weights alone (a 14B fp16 base is ~28GB, right at the
        # edge of 2x14.56GiB) — leaving ZERO headroom for the LoRA-adapter injection that
        # follows. Hit live: OOMed on a 2MB allocation during adapter injection because the
        # base load alone had already consumed 14.55 of 14.56 GiB. Cap each GPU a few GiB
        # below its real free memory so there's genuine room left, and let offload_folder
        # catch whatever doesn't fit within that budget (as originally intended).
        try:
            free_gib = [torch.cuda.mem_get_info(i)[0] / (1024**3) for i in range(n_gpu)]
            merge_cap = max(3, min(free_gib) - 2.5)
            merge_max_mem = {i: f"{merge_cap:.1f}GiB" for i in range(n_gpu)}
            merge_max_mem["cpu"] = "48GiB"
            log(f"train: merge — capping {n_gpu} GPUs at {merge_cap:.1f} GiB each, spilling the rest to offload_folder")
        except Exception:
            merge_max_mem = None
        base = AutoModelForCausalLM.from_pretrained(base_id, torch_dtype=torch.float16,
                                                     device_map="auto", low_cpu_mem_usage=True,
                                                     max_memory=merge_max_mem,
                                                     offload_folder=offload_dir, offload_state_dict=True,
                                                     trust_remote_code=True)
        # NOTE: the kwarg name matters here. accelerate's own dispatch_model() takes
        # `offload_dir`, but PEFT's from_pretrained/load_adapter forwards it under
        # `offload_folder` (matching transformers' from_pretrained convention) — passing
        # `offload_dir=` here gets silently swallowed as an unrecognized kwarg and NEVER
        # reaches dispatch_model, so the exact same "We need an offload_dir" error still
        # fires. Hit live: identical crash even after adding the param, because of this
        # exact name mismatch.
        merged = PeftModel.from_pretrained(base, adapter_dir, offload_folder=offload_dir).merge_and_unload()
    else:
        base = AutoModelForCausalLM.from_pretrained(base_id, torch_dtype=torch.float16,
                                                     device_map="cpu", low_cpu_mem_usage=True,
                                                     trust_remote_code=True)
        merged = PeftModel.from_pretrained(base, adapter_dir).merge_and_unload()
    # Deliberately NOT moving merged back to CPU with .to("cpu") — that would force the full
    # model to materialize in system RAM all at once, the exact OOM this is meant to avoid.
    # save_pretrained() on an accelerate-dispatched (device_map="auto") model saves shard by
    # shard without ever needing the whole model resident on one device at once — this is the
    # standard pattern for merging/saving models too large for a single machine's RAM.
    # On Kaggle, /kaggle/working has its own small (~20GB) session-output quota enforced by
    # Kaggle itself — NOT a real filesystem boundary (confirmed live: `df -h` shows it's part
    # of the root overlay, which has 1TB+ free). A 7B+ merged checkpoint alone can eat most of
    # that quota, leaving no room for the f16 GGUF export right after — hit live: a disk-full
    # crash mid-export, twice. /tmp lives on that same large overlay but isn't subject to the
    # working-dir quota, so put the big intermediate checkpoint there instead; only the small
    # final quantized GGUF needs to land back in out_dir for the app to serve/download.
    merged_dir = tempfile.mkdtemp(prefix="oai_merged_")
    merged.save_pretrained(merged_dir, safe_serialization=True); tok.save_pretrained(merged_dir)
    del base, merged; _reclaim_gpu()
    try:
        import shutil as _sh
        _sh.rmtree(offload_dir, ignore_errors=True)  # done with the dispatch scratch space
    except Exception:
        pass
    log(f"train: ✅ merged model → {merged_dir} (outside the working-dir quota, on purpose)")
    return merged_dir

# ══════════════════════════════════════════════════════════════════════════════
# 4) EVALUATE — quick held-out check
# ══════════════════════════════════════════════════════════════════════════════
def evaluate(model_dir, test_path, teacher_id, budget, base_id=None, limit=25):
    if not os.path.exists(test_path):
        log(f"evaluate: no test file at {test_path} — skipping"); return None
    tests = [json.loads(l) for l in open(test_path, encoding="utf-8")][:limit]
    EVAL_BATCH = max(1, int(os.environ.get("OAI_EVAL_BATCH", "8")))
    def run(mid):
        m, tk = load_4bit(mid); out = []   # for_generation=True (default) — batch-ready
        for bstart in range(0, len(tests), EVAL_BATCH):
            chunk = tests[bstart:bstart + EVAL_BATCH]
            msgs_batch, metas = [], []
            for t in chunk:
                msgs = [x for x in t["messages"] if x["role"] != "assistant"]
                msgs_batch.append(msgs); metas.append((t["messages"][-1]["content"], msgs[-1]["content"]))
            preds = chat_generate_batch(m, tk, msgs_batch, max_new=400, temperature=0.2)
            for (gold, instr), pred in zip(metas, preds): out.append((gold, instr, pred))
        del m, tk; _reclaim_gpu(); return out
    log("evaluate: generating answers from the FINE-TUNED model…")
    ft = run(model_dir)
    base = None
    if base_id and budget.ok(reserve_min=35):
        log("evaluate: generating answers from the BASE model (to measure the lift)…")
        base = run(base_id)
    # binary Pass/Fail judge (Hamel method) with the teacher, batched
    jm, jt = load_4bit(teacher_id)
    crit = "The answer correctly, completely and helpfully addresses the instruction"
    def rate(preds):
        p = n = 0
        for bstart in range(0, len(preds), EVAL_BATCH):
            if not budget.ok(reserve_min=15): break
            chunk = preds[bstart:bstart + EVAL_BATCH]
            verdicts = _judge_binary_batch(jm, jt, [(instr, pred, gold) for gold, instr, pred in chunk], crit)
            n += len(chunk); p += sum(1 for v in verdicts if v)
        return p, n
    fp, fn = rate(ft)
    bp = bn = 0
    if base: bp, bn = rate(base)
    del jm, jt; _reclaim_gpu()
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
    import shutil as _shutil
    def _dir_size(d):
        total = 0
        for root, _, files in os.walk(d):
            for fn in files:
                try: total += os.path.getsize(os.path.join(root, fn))
                except OSError: pass
        return total
    free_gb = _shutil.disk_usage(os.path.dirname(os.path.abspath(out_gguf)) or ".").free / (1024**3)
    log(f"export: {free_gb:.1f} GB free disk before conversion")
    merged_size = _dir_size(merged_dir) if os.path.isdir(merged_dir) else 0
    # Write the (large) f16 intermediate next to merged_dir — i.e. outside out_dir/Kaggle's
    # working-dir quota, same reasoning as train()'s merged_dir placement. Only the small
    # final quantized file below actually needs to land in the app-visible out_dir.
    import tempfile as _tempfile
    f16_dir = os.path.dirname(merged_dir.rstrip(os.sep)) if os.path.isdir(merged_dir) else _tempfile.gettempdir()
    f16 = os.path.join(f16_dir, os.path.basename(out_gguf).replace(".gguf", "") + ".f16.gguf")
    log("export: converting to f16 GGUF…")
    conv_result = subprocess.run([sys.executable, "llama.cpp/convert_hf_to_gguf.py", merged_dir, "--outfile", f16, "--outtype", "f16"], check=False)
    # The merged HF checkpoint (merged_dir) and the f16 GGUF just written are two full
    # copies of the same ~2x-model-size weights sitting on disk at once — on top of the
    # base model's own download cache still present from training/eval. On a typical
    # Kaggle ~20GB free disk this reliably runs out mid-write for anything 7B+ (hit live:
    # "OSError: Not enough free space" at 26% through a 15GB f16 write, then the quantize
    # step's cmake also failed because ITS OWN working dir couldn't be created on a full
    # disk — both silently swallowed by check=False, so the run "succeeded" with only an
    # f16 file and no visible error). Once f16 conversion succeeds, merged_dir is dead
    # weight — nothing downstream reads it — so free it before quantizing needs the space.
    #
    # IMPORTANT: verifying "f16 exists and is > 100MB" is NOT enough — a disk-full write
    # that dies partway still leaves a large-but-truncated file that passes that check.
    # Hit live: a 4.03GB truncated f16 (from a write that died at 26% of 15.2GB) passed the
    # old >100MB check, merged_dir got deleted, and only then did llama-quantize reveal the
    # truth ("tensor data is not within the file bounds, model is corrupted or incomplete")
    # — by which point the merged checkpoint needed to redo the conversion was already gone.
    # Require BOTH a clean subprocess exit AND a size close to the source checkpoint's own
    # size (f16 GGUF and fp16 safetensors hold the same precision, so they should be close).
    f16_ok = (conv_result.returncode == 0 and os.path.exists(f16)
              and merged_size > 0 and os.path.getsize(f16) >= merged_size * 0.85)
    if f16_ok:
        try:
            _shutil.rmtree(merged_dir, ignore_errors=True)
            log(f"export: freed {merged_dir} (f16 conversion verified complete: "
                f"{_human_size(f16)} vs {merged_size/(1024**3):.1f} GB source) — "
                f"{_shutil.disk_usage(os.path.dirname(os.path.abspath(out_gguf)) or '.').free / (1024**3):.1f} GB free now")
        except Exception as e:
            log(f"export: could not free {merged_dir}: {e}")
    else:
        got = os.path.getsize(f16)/(1024**3) if os.path.exists(f16) else 0
        log(f"export: ⚠ f16 conversion looks incomplete (rc={conv_result.returncode}, "
            f"got {got:.1f} GB vs {merged_size/(1024**3):.1f} GB expected) — NOT freeing {merged_dir}, "
            f"keeping it so a re-run can retry the conversion instead of losing the checkpoint.")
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
        elif final == out_gguf:
            log(f"export: ✅ GGUF ready → {final} ({_human_size(final)})  (download this → O-AI app's oai-models/ folder)")
            # Quantization succeeded, so the f16 intermediate (living outside out_dir on
            # purpose, see above) is no longer needed — clean it up rather than leaving
            # multi-GB files accumulating in /tmp across runs.
            try: os.remove(f16)
            except OSError: pass
        else:
            # Quantize failed/unavailable — f16 IS the only usable result, but it currently
            # lives outside out_dir (by design, to dodge the working-dir quota during
            # conversion). The app's /download only looks inside out_dir, so copy it in now
            # as the deliberate fallback — this is the one case where using quota is correct,
            # since it's the actual deployable artifact, not a throwaway intermediate.
            try:
                _shutil.copy2(f16, out_gguf.replace(".gguf", "") + ".f16.gguf")
                final = out_gguf.replace(".gguf", "") + ".f16.gguf"
                log(f"export: quantize unavailable — copied f16 fallback → {final} ({_human_size(final)})  "
                    f"(download this → O-AI app's oai-models/ folder)")
            except Exception as e:
                log(f"export: ⚠ could not copy f16 fallback into out_dir: {e} — it's still at {f16}")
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
    budget = Budget(a.deadline_hours)              # the REAL, full deadline — train/evaluate/export use this
    # SYNTHESIS TIME CAP: dataset synthesis + critic-filtering used to share the SAME open-ended
    # budget as training, with only a 90/75-minute reserve — so on a slow day (weak GPU throughput,
    # a big teacher, a large n) synthesis could eat nearly the whole slot and leave training almost
    # no time before its own reserve kicked in, producing a barely-trained model or nothing at all.
    # Synthesis now gets its OWN capped budget (half the total deadline) so training/evaluate/export
    # are GUARANTEED real time no matter how synthesis performs on the day. If synthesis finishes
    # early, this cap costs nothing — the full `budget` above still governs everything after it.
    SYNTH_TIME_CAP_FRACTION = 0.5
    synth_budget = Budget(min(a.deadline_hours, a.deadline_hours * SYNTH_TIME_CAP_FRACTION))
    data = a.dataset
    stage = "setup"
    try:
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
                stage = "synthesize"
                discover(a.task)  # surfaces existing datasets; we then synthesize a fresh, task-specific one
                synthesize(a.task, a.n, data, a.teacher, synth_budget, do_research=not a.no_research, seed_path=a.seed_file or None)
        test = data.replace(".jsonl", "") + ".test.jsonl"
        stage = "train"
        merged = train(data, a.base, a.out, a.epochs, a.lr, a.maxlen, budget, batch=a.batch, gpu_mem_gib=a.gpu_mem_gib)
        stage = "evaluate"
        eval_result = None
        try: eval_result = evaluate(merged, test, a.teacher, budget, base_id=a.base)   # base-vs-fine-tuned lift
        except Exception as e: log(f"evaluate: skipped ({e})")
        gguf = os.path.join(a.out, "OAI.gguf")
        final = None
        stage = "export"
        if not a.no_export:
            if not budget.ok(reserve_min=5):
                log("export: ⚠ almost no time left in the slot — attempting export anyway, but if the session "
                    f"gets killed mid-way, the already-saved MERGED model at {os.path.join(a.out, 'merged')} "
                    "is your fallback: download that folder and I can convert it to GGUF later.")
            try: final = export_gguf(merged, gguf, a.quant)
            except Exception as e: log(f"export: failed ({e}) — the merged model in {merged} is still usable")
        _write_model_card(a.out, a, eval_result, final)   # self-documenting artifact, downloaded with the model
        log("═" * 60)
        log(f"AUTO DONE.  Model: {final or merged}" + (f"  ({_human_size(final)})" if final else ""))
        if isinstance(eval_result, dict) and eval_result.get("n"):
            log(f"AUTO DONE.  Quality: {eval_result['finetuned_pass']}/{eval_result['n']} "
                f"= {eval_result['finetuned_rate']*100:.0f}% pass rate on held-out eval.")
        log("⬇  DOWNLOAD now: the .gguf AND MODEL_CARD.md — the session is temporary; anything left here is lost.")
    except Exception as e:
        # A hard crash anywhere (synthesize/train/evaluate/export) used to just die with a bare
        # traceback — easy to miss/misread in a notebook, with no guidance on what to do. It IS
        # safe to recover from: synthesis checkpoints every row to disk as it goes (dataset.raw.jsonl,
        # dataset.critic.partial.jsonl) and training resumes from its last checkpoint — so the fix
        # is always the same, and is worth saying loudly before the traceback prints.
        log("═" * 60)
        log(f"auto: ❌ CRASHED during '{stage}': {e}")
        log(f"auto: this is SAFE TO RECOVER FROM — progress is checkpointed to disk. Just re-run "
            f"THIS EXACT SAME COMMAND/CELL again; it will resume from the last checkpoint (dataset "
            f"rows, critic verdicts, or training checkpoint) instead of starting over from scratch.")
        raise

PRESETS = {
    "fast":     dict(base="Qwen/Qwen2.5-3B-Instruct",         teacher="Qwen/Qwen2.5-7B-Instruct",   n=800,  epochs=2.0, maxlen=1536, batch=2, gpu_mem_gib=None),
    "balanced": dict(base="Qwen/Qwen2.5-Coder-7B-Instruct",   teacher="Qwen/Qwen2.5-7B-Instruct",   n=1500, epochs=3.0, maxlen=2048, batch=2, gpu_mem_gib=None),
    # Teacher dropped from 32B → 14B (same size as the student). Honest tradeoff: a 32B teacher
    # gives slightly better distillation (a genuinely stronger model correcting a smaller one) —
    # but on a single A100 partition it roughly doubles generation+critic wall-clock AND needs
    # ~18 GB VRAM in 4-bit, razor-thin alongside everything else on a 20 GB card. 14B is ~8-9 GB,
    # leaving real headroom, and is still a strong generator/judge. Combined with batched
    # generation (chat_generate_batch) this is what makes the 14B target reliably fit the slot
    # instead of racing the clock. Override with --teacher Qwen/Qwen2.5-32B-Instruct if you have
    # confidence in your time budget (e.g. re-running §E2 after the first 14B is already banked).
    # Base is Qwen2.5-14B-Instruct (general) — not the Coder-specialized 14B — because O-AI
    # needs to be strong at chat, general knowledge, Hindi/Marathi, AND agentic/coding, and
    # the general 14B is a better all-round starting point. Coding ability is added back via
    # the Magicoder examples in build_agentic_dataset.py, and multilingual via the indic-hi
    # slice — so nothing is lost on code/lang, and general breadth is gained.
    # batch=1 alone did NOT fix the OOM (13.94GiB used — barely different from batch=2's
    # 13.46GiB) — proof the dominant memory cost isn't batch-driven activations at all.
    # Qwen2.5's vocabulary is ~152K tokens: the raw logits tensor for loss is
    # batch x seq_len x vocab_size, then gets upcast to fp32 for stable cross-entropy —
    # at maxlen=2048 that tensor alone is enormous, and it lands entirely on whichever GPU
    # hosts the model's FINAL layers + lm_head (confirmed: GPU 1, per the earlier offload
    # error naming exactly those layers). maxlen=1024 roughly halves that dominant cost.
    "max":      dict(base="Qwen/Qwen2.5-14B-Instruct",         teacher="Qwen/Qwen2.5-14B-Instruct",  n=3500, epochs=3.0, maxlen=1024, batch=1, gpu_mem_gib=None),
    # LONG-SHOT, not "slow but works": bitsandbytes 0.43.3 has no real CPU execution path for
    # 4-bit layers, so forcing offload here can OOM, hard-crash, or silently corrupt the offloaded
    # layers' output. The evaluate() step's pass-rate will expose corruption before you download it.
    # Run 'max' (14B) FIRST to bank a guaranteed model — only spend LEFTOVER hours on this.
    "ultra":    dict(base="Qwen/Qwen2.5-Coder-32B-Instruct",  teacher="Qwen/Qwen2.5-32B-Instruct",  n=3000, epochs=2.0, maxlen=1024, batch=1, gpu_mem_gib=18),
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
