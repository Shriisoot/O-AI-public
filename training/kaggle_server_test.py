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

finally:
    proc.terminate()
    try: proc.wait(timeout=5)
    except Exception: proc.kill()
    shutil.rmtree(WORK, ignore_errors=True)

total_checks = 9
print("\nRESULT: %d/%d passed" % (total_checks - len(fails), total_checks))
sys.exit(1 if fails else 0)
