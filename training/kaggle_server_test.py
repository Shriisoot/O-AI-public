import os, sys, time, tempfile, shutil, subprocess, json, urllib.request, urllib.error

WORK = tempfile.mkdtemp(prefix="oai_kaggle_test_")
os.environ["OAI_TEST_WORK"] = WORK

# Build a fake "oai_studio_train.py auto" stand-in: writes OAI.gguf/OAI.f16.gguf
# into --out and exits 0, so we can test the server's HTTP contract without a
# real GPU or hours of training.
fake_train = os.path.join(WORK, "oai_studio_train.py")
with open(fake_train, "w") as f:
    f.write(
        "import sys, os\n"
        "a = sys.argv\n"
        "out = a[a.index('--out')+1]\n"
        "os.makedirs(out, exist_ok=True)\n"
        "open(os.path.join(out,'OAI.f16.gguf'),'wb').write(b'FAKE_F16'*1000)\n"
        "open(os.path.join(out,'OAI.gguf'),'wb').write(b'FAKE_Q4'*500)\n"
        "print('AUTO DONE')\n"
    )

# Copy the real server but repoint WORK_DIR/SCRIPT at our fake training script.
src = open(os.path.join(os.path.dirname(__file__), "kaggle_server.py"), encoding="utf-8").read()
src = src.replace('WORK_DIR = "/kaggle/working"', "WORK_DIR = %r" % WORK)
patched = os.path.join(WORK, "kaggle_server_patched.py")
with open(patched, "w", encoding="utf-8") as f:
    f.write(src)

port = 5099
token = "test-secret-123"
proc = subprocess.Popen([sys.executable, patched, "--token", token, "--port", str(port)],
                         cwd=WORK, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
time.sleep(1.5)

base = "http://127.0.0.1:%d" % port
def req(method, path, body=None, auth=True, expect_json=True):
    headers = {"Content-Type": "application/json"}
    if auth:
        headers["Authorization"] = "Bearer " + token
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=10) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if expect_json else raw)
    except urllib.error.HTTPError as e:
        return e.code, e.read()

fails = []
def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond: fails.append(name)

try:
    st, body = req("GET", "/health", auth=False)
    check("health reachable without auth", st == 200 and body.get("ok") is True)

    st, body = req("POST", "/build", {"task": "test"}, auth=False)
    check("build without token is rejected (401)", st == 401)

    st, body = req("POST", "/build", {"task": "an AI that does X", "preset": "fast", "deadlineHours": 1})
    check("build accepted", st == 200 and body.get("ok") is True and body.get("jobId"))
    job_id = body.get("jobId")

    # poll for completion (fake trainer finishes almost instantly)
    state = None
    for _ in range(20):
        st, body = req("GET", "/status?jobId=" + job_id)
        state = body.get("state")
        if state in ("done", "error"):
            break
        time.sleep(0.5)
    check("job reaches done state", state == "done")
    check("status lists both gguf files", set(body.get("files", [])) == {"OAI.gguf", "OAI.f16.gguf"})
    check("status tail mentions AUTO DONE", "AUTO DONE" in body.get("tail", ""))

    st, raw = req("GET", "/download?jobId=%s&file=OAI.gguf" % job_id, expect_json=False)
    check("download OAI.gguf succeeds", st == 200 and raw == b"FAKE_Q4" * 500)

    st, raw = req("GET", "/download?jobId=%s&file=OAI.f16.gguf" % job_id, expect_json=False)
    check("download OAI.f16.gguf succeeds", st == 200 and raw == b"FAKE_F16" * 1000)

    st, body = req("GET", "/download?jobId=%s&file=../../etc/passwd" % job_id)
    check("path traversal is blocked", st == 404)

    st, body = req("GET", "/status?jobId=doesnotexist")
    check("unknown jobId returns 404", st == 404)

    # ── Concurrency: this worker runs on ONE shared notebook = ONE GPU. Before the job
    # queue was added, /build spawned a training subprocess immediately on every request
    # — two users hitting /build around the same time would have run two trainings on the
    # same GPU at once (OOM / broken training for both). Verify that no longer happens:
    # the second job must wait in queue, not run concurrently, and must auto-start the
    # moment the first finishes.
    st, body1 = req("POST", "/build", {"task": "concurrent job A", "preset": "fast", "deadlineHours": 1})
    check("concurrent job A accepted", st == 200 and body1.get("jobId"))
    job_a = body1.get("jobId")
    st, body2 = req("POST", "/build", {"task": "concurrent job B", "preset": "fast", "deadlineHours": 1})
    check("concurrent job B accepted (submitted right after A)", st == 200 and body2.get("jobId"))
    job_b = body2.get("jobId")

    # Immediately after both are submitted — before the (near-instant) fake trainer can
    # finish — job A should be running/done already and job B should still be queued
    # (never "running" at the same moment as A, since the real notebook has one GPU).
    st, sa = req("GET", "/status?jobId=" + job_a)
    st, sb = req("GET", "/status?jobId=" + job_b)
    check("job B is queued (not run concurrently with A)", sb.get("state") == "queued")
    check("job B reports a queue position", sb.get("queuePosition", 0) >= 1)

    # Poll job B until it moves off "queued" (auto-starts once A's fake trainer exits).
    b_state = None
    for _ in range(20):
        st, sb = req("GET", "/status?jobId=" + job_b)
        b_state = sb.get("state")
        if b_state != "queued":
            break
        time.sleep(0.3)
    check("job B auto-starts once the GPU frees up (leaves queued)", b_state in ("running", "done"))
    for _ in range(20):
        st, sb = req("GET", "/status?jobId=" + job_b)
        if sb.get("state") == "done":
            break
        time.sleep(0.3)
    check("job B eventually completes", sb.get("state") == "done")

finally:
    proc.terminate()
    try: proc.wait(timeout=5)
    except Exception: proc.kill()
    shutil.rmtree(WORK, ignore_errors=True)

total_checks = 15
print("\nRESULT: %d/%d passed" % (total_checks - len(fails), total_checks))
sys.exit(1 if fails else 0)
