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
