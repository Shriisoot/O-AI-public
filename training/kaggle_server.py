#!/usr/bin/env python
# ══════════════════════════════════════════════════════════════════════════════
# O-AI Kaggle Training Worker — makes a Kaggle GPU notebook callable from the
# O-AI desktop app's Studio (AI Builder), so "type a prompt → build an AI" can
# run the real QLoRA fine-tune on Kaggle's GPU instead of (or alongside) local.
#
# Kaggle notebooks only get OUTBOUND internet — there is no public inbound URL
# by default. This wraps oai_studio_train.py in a small Flask server, then
# tunnels it out with `cloudflared` (Cloudflare Quick Tunnels) — NO account or
# signup required, unlike ngrok. The tunnel prints a public https:// URL; paste
# that into O-AI's Settings → Remote Training (Kaggle) and it's live.
#
# Quick start (paste as separate Kaggle cells, in order):
#
#   # Cell 1 — install cloudflared (one-time per session, no account needed)
#   !wget -q https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -O cloudflared
#   !chmod +x cloudflared
#   !pip install -q flask
#
#   # Cell 2 — copy oai_studio_train.py + requirements.txt + oai_seed.jsonl into /kaggle/working
#   #          (upload them via Add Data first, same as the AIKosh/Kaggle training runbook)
#   import shutil
#   for f in ["oai_studio_train.py", "requirements.txt", "oai_seed.jsonl", "kaggle_server.py"]:
#       shutil.copy(f"/kaggle/input/<your-upload-name>/{f}", f"/kaggle/working/{f}")
#   !pip install -q -r /kaggle/working/requirements.txt
#
#   # Cell 3 — start the server + tunnel. Watch the output for the public URL —
#   #          it looks like: https://random-words-1234.trycloudflare.com
#   import subprocess, threading, time, re
#   TOKEN = "choose-any-secret-here"                      # <-- set this, then paste the SAME
#                                                          #     value into O-AI's Settings
#   proc = subprocess.Popen(
#       ["python", "/kaggle/working/kaggle_server.py", "--token", TOKEN],
#       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
#   def _pump():
#       for line in proc.stdout: print(line, end="")
#   threading.Thread(target=_pump, daemon=True).start()
#   time.sleep(3)
#   tunnel = subprocess.Popen(
#       ["/kaggle/working/cloudflared", "tunnel", "--url", "http://localhost:5000"],
#       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
#   for line in tunnel.stdout:
#       print(line, end="")
#       m = re.search(r"https://[a-zA-Z0-9\-]+\.trycloudflare\.com", line)
#       if m:
#           print("\n" + "=" * 70)
#           print("PUBLIC URL (paste into O-AI Settings -> Remote Training):", m.group(0))
#           print("TOKEN (paste into the same settings):", TOKEN)
#           print("=" * 70 + "\n")
#           break
#
# Leave Cell 3 running — closing it kills the tunnel. The server keeps running
# in the background thread; re-run just the tunnel subprocess if it drops.
#
# The .gguf files are downloaded by O-AI automatically once training finishes —
# you don't need to manually pull them from the Kaggle Output panel.
#
# CHAT INFERENCE (running the trained model on Kaggle's GPU, for local machines
# that can't run it themselves): this same server also exposes /chat and
# /load-model, speaking O-AI's EXISTING "Remote Compute" protocol — just copy
# your trained model to /kaggle/working/OAI.gguf, then in O-AI go to
# Settings -> Remote Compute (not Remote Training) and enter this SAME worker
# URL/token. No new settings needed. Requires `pip install llama-cpp-python`
# in the notebook first (not in requirements.txt — only needed if you want
# chat, not training).
# ══════════════════════════════════════════════════════════════════════════════
import argparse, os, subprocess, sys, threading, time, uuid, glob
from flask import Flask, request, jsonify, send_file, abort

WORK_DIR = "/kaggle/working"
SCRIPT = os.path.join(WORK_DIR, "oai_studio_train.py")

app = Flask(__name__)
_TOKEN = None                     # set from --token at startup
_jobs = {}                        # jobId -> {proc, out_dir, log_path, state, started}
_lock = threading.Lock()


def _auth_ok():
    if not _TOKEN:
        return True   # no token configured — open (fine for a short-lived quick tunnel, but set one)
    got = request.headers.get("Authorization", "")
    return got == ("Bearer " + _TOKEN)


@app.before_request
def _check_auth():
    if request.path == "/health":
        return None
    if not _auth_ok():
        abort(401)


@app.route("/health", methods=["GET"])
def health():
    return jsonify({"ok": True, "app": "oai-kaggle-worker"})


@app.route("/build", methods=["POST"])
def build():
    body = request.get_json(force=True, silent=True) or {}
    task = str(body.get("task") or "a helpful general-purpose AI").strip()
    preset = str(body.get("preset") or "balanced")
    deadline = float(body.get("deadlineHours") or 6)
    n = body.get("n")
    dataset = body.get("dataset")  # optional: filename of a pre-built dataset in WORK_DIR,
                                    # bypasses discover+synthesize entirely (real data instead)
    base = body.get("base")        # optional: override the preset's base model

    job_id = uuid.uuid4().hex[:12]
    out_dir = os.path.join(WORK_DIR, "oai-model-" + job_id)
    log_path = os.path.join(WORK_DIR, "train-" + job_id + ".log")
    os.makedirs(out_dir, exist_ok=True)

    cmd = [sys.executable, SCRIPT, "auto",
           "--task", task, "--preset", preset,
           "--out", out_dir, "--deadline-hours", str(deadline)]
    if dataset:
        dataset_path = os.path.join(WORK_DIR, dataset)
        if not os.path.isfile(dataset_path):
            return jsonify({"ok": False, "error": "dataset file not found: " + dataset_path}), 404
        cmd += ["--dataset", dataset_path]   # --seed-file is ignored by the script in this mode
    else:
        seed = os.path.join(WORK_DIR, "oai_seed.jsonl")
        if os.path.exists(seed):
            cmd += ["--seed-file", seed]
        if n:
            cmd += ["--n", str(int(n))]
    if base:
        cmd += ["--base", base]

    log_f = open(log_path, "w", encoding="utf-8")
    proc = subprocess.Popen(cmd, stdout=log_f, stderr=subprocess.STDOUT, cwd=WORK_DIR)

    with _lock:
        _jobs[job_id] = {"proc": proc, "out_dir": out_dir, "log_path": log_path,
                          "state": "running", "started": time.time(), "log_f": log_f}

    return jsonify({"ok": True, "jobId": job_id})


def _tail(path, n=60):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            lines = f.readlines()
        return "".join(lines[-n:])
    except Exception:
        return ""


@app.route("/status", methods=["GET"])
def status():
    job_id = request.args.get("jobId", "")
    # No jobId: this is O-AI's EXISTING "Remote Compute" connection test hitting this
    # same worker for chat, not a training-job query (main.js's remote-test calls plain
    # GET /status) — answer with worker/model health instead of a training job's status.
    if not job_id:
        return jsonify({"ok": True, "app": "oai-kaggle-worker",
                         "modelLoaded": _llm is not None, "model": _llm_path})
    with _lock:
        job = _jobs.get(job_id)
    if not job:
        return jsonify({"ok": False, "error": "unknown jobId"}), 404

    proc = job["proc"]
    rc = proc.poll()
    tail = _tail(job["log_path"])
    ggufs = sorted(glob.glob(os.path.join(job["out_dir"], "*.gguf")))

    if rc is None:
        state = "running"
    elif rc == 0 and ggufs:
        state = "done"
    else:
        state = "error"

    with _lock:
        job["state"] = state

    return jsonify({
        "ok": True,
        "state": state,
        "returncode": rc,
        "elapsedSec": round(time.time() - job["started"]),
        "tail": tail,
        "files": [os.path.basename(g) for g in ggufs],
    })


@app.route("/download", methods=["GET"])
def download():
    job_id = request.args.get("jobId", "")
    fname = request.args.get("file", "")
    with _lock:
        job = _jobs.get(job_id)
    if not job:
        return jsonify({"ok": False, "error": "unknown jobId"}), 404
    # Prevent path traversal — only allow a bare filename inside this job's own out_dir.
    safe_name = os.path.basename(fname)
    path = os.path.join(job["out_dir"], safe_name)
    if not os.path.isfile(path):
        return jsonify({"ok": False, "error": "file not found: " + safe_name}), 404
    return send_file(path, as_attachment=True, download_name=safe_name)


# ── Chat inference: runs the TRAINED model's actual GGUF on Kaggle's GPU, so it's
# usable from O-AI even on a PC that can't run a 7B+ model locally. Speaks the
# exact protocol O-AI's EXISTING "Remote Compute" feature already expects
# (main.js: POST /chat {messages, maxTokens} -> {ok:true, content:"..."}) — so no
# new settings UI is needed, just point Settings -> Remote Compute at this same
# worker URL/token (can be the same one used for Remote Training above).
_llm = None
_llm_path = None
_llm_lock = threading.Lock()


def _default_model_path():
    # Convention: the user copies whichever trained model they want served here.
    # /kaggle/working/OAI.gguf is the simplest fixed spot; falls back to the most
    # recently modified OAI.gguf under any job's out_dir if that doesn't exist.
    fixed = os.path.join(WORK_DIR, "OAI.gguf")
    if os.path.isfile(fixed):
        return fixed
    candidates = glob.glob(os.path.join(WORK_DIR, "oai-model-*", "OAI.gguf"))
    if candidates:
        return max(candidates, key=os.path.getmtime)
    return None


def _ensure_llm(model_path=None):
    global _llm, _llm_path
    path = model_path or _default_model_path()
    if not path or not os.path.isfile(path):
        return None, "no model found — copy a trained OAI.gguf to /kaggle/working/OAI.gguf, or pass modelPath"
    with _llm_lock:
        if _llm is not None and _llm_path == path:
            return _llm, None
        try:
            from llama_cpp import Llama
        except ImportError:
            return None, "llama-cpp-python not installed — run: !pip install -q llama-cpp-python"
        try:
            _llm = Llama(model_path=path, n_ctx=4096, n_gpu_layers=-1, verbose=False)
            _llm_path = path
            return _llm, None
        except Exception as e:
            _llm = None
            return None, "failed to load model: " + str(e)


@app.route("/load-model", methods=["POST"])
def load_model():
    body = request.get_json(force=True, silent=True) or {}
    model_path = body.get("modelPath")
    llm, err = _ensure_llm(model_path)
    if err:
        return jsonify({"ok": False, "error": err}), 500
    return jsonify({"ok": True, "modelPath": _llm_path})


@app.route("/chat", methods=["POST"])
def chat():
    body = request.get_json(force=True, silent=True) or {}
    messages = body.get("messages") or []
    max_tokens = int(body.get("maxTokens") or 1024)
    llm, err = _ensure_llm()
    if err:
        return jsonify({"ok": False, "error": err}), 503
    try:
        result = llm.create_chat_completion(messages=messages, max_tokens=max_tokens)
        content = result["choices"][0]["message"]["content"]
        return jsonify({"ok": True, "content": content})
    except Exception as e:
        return jsonify({"ok": False, "error": "inference failed: " + str(e)}), 500


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--token", default=os.environ.get("OAI_KAGGLE_TOKEN", ""))
    p.add_argument("--port", type=int, default=5000)
    a = p.parse_args()
    _TOKEN = a.token or None
    if not _TOKEN:
        print("WARNING: no --token set — the worker is UNAUTHENTICATED while the tunnel is public. "
              "Set --token <secret> and use the same value in O-AI's settings.")
    app.run(host="0.0.0.0", port=a.port, threaded=True)
