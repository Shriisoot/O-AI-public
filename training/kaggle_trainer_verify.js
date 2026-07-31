// Verifies main.js's _kaggleTrainer/_downloadToFile logic (the desktop-side half of the
// Kaggle integration) against a REAL local HTTP server standing in for kaggle_server.py —
// exercises the actual build->poll->download flow, not just individual pieces in isolation.
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'oai-kaggle-verify-'));
const TOKEN = 'test-token-xyz';
let pollCount = 0;

// ── Fake worker mimicking training/kaggle_server.py's contract ──
const server = http.createServer((req, res) => {
  const auth = req.headers['authorization'] || '';
  if (auth !== 'Bearer ' + TOKEN) { res.writeHead(401); return res.end(); }
  const u = new URL(req.url, 'http://x');
  if (req.method === 'POST' && u.pathname === '/build') {
    let body = ''; req.on('data', c => body += c);
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, jobId: 'job1' }));
    });
    return;
  }
  if (req.method === 'GET' && u.pathname === '/status') {
    pollCount++;
    const done = pollCount >= 2;   // simulate "running" on first poll, "done" on second
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, state: done ? 'done' : 'running', elapsedSec: pollCount * 5, tail: done ? 'AUTO DONE\n' : 'training...\n', files: done ? ['OAI.gguf', 'OAI.f16.gguf'] : [] }));
    return;
  }
  if (req.method === 'GET' && u.pathname === '/download') {
    const file = u.searchParams.get('file');
    const content = file === 'OAI.gguf' ? Buffer.from('FAKE_Q4'.repeat(1000)) : Buffer.from('FAKE_F16'.repeat(2000));
    res.writeHead(200, { 'Content-Length': content.length });
    res.end(content);
    return;
  }
  res.writeHead(404); res.end();
});

// ── Copy of the real logic from main.js (kept in sync manually; verifies BEHAVIOR) ──
function _postJson(targetUrl, bodyObj, token, timeoutMs) {
  return new Promise((resolve) => {
    let u; try { u = new URL(targetUrl); } catch (e) { return resolve({ ok: false, error: 'bad remote URL' }); }
    const lib = u.protocol === 'https:' ? https : http;
    const payload = Buffer.from(JSON.stringify(bodyObj || {}));
    const headers = { 'Content-Type': 'application/json', 'Content-Length': payload.length };
    if (token) headers['Authorization'] = 'Bearer ' + token;
    const req = lib.request({ hostname: u.hostname, port: u.port, path: u.pathname + (u.search || ''), method: 'POST', headers, timeout: timeoutMs || 120000 }, (res) => {
      let data = ''; res.on('data', c => { data += c; }); res.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (_) { resolve({ ok: false, error: 'bad remote response' }); } });
    });
    req.on('error', e => resolve({ ok: false, error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'remote timed out' }); });
    req.write(payload); req.end();
  });
}
function _getJson(targetUrl, token, timeoutMs) {
  return new Promise((resolve) => {
    let u; try { u = new URL(targetUrl); } catch (e) { return resolve({ ok: false, error: 'bad remote URL' }); }
    const lib = u.protocol === 'https:' ? https : http;
    const headers = {}; if (token) headers['Authorization'] = 'Bearer ' + token;
    const req = lib.request({ hostname: u.hostname, port: u.port, path: u.pathname + (u.search || ''), method: 'GET', headers, timeout: timeoutMs || 8000 }, (res) => {
      let data = ''; res.on('data', c => { data += c; }); res.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (_) { resolve({ ok: false, error: 'bad remote response' }); } });
    });
    req.on('error', e => resolve({ ok: false, error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'remote unreachable' }); });
    req.end();
  });
}
function _downloadToFile(targetUrl, token, destPath, onProgress) {
  return new Promise((resolve) => {
    let u; try { u = new URL(targetUrl); } catch (e) { return resolve({ ok: false, error: 'bad remote URL' }); }
    const lib = u.protocol === 'https:' ? https : http;
    const headers = {}; if (token) headers['Authorization'] = 'Bearer ' + token;
    const req = lib.request({ hostname: u.hostname, port: u.port, path: u.pathname + (u.search || ''), method: 'GET', headers, timeout: 0 }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return resolve({ ok: false, error: 'download failed: HTTP ' + res.statusCode }); }
      const total = Number(res.headers['content-length'] || 0);
      let got = 0;
      const out = fs.createWriteStream(destPath);
      res.on('data', (c) => { got += c.length; if (onProgress) try { onProgress(got, total); } catch (_) {} });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve({ ok: true, bytes: got })));
      out.on('error', (e) => resolve({ ok: false, error: e.message }));
      res.on('error', (e) => resolve({ ok: false, error: e.message }));
    });
    req.on('error', (e) => resolve({ ok: false, error: e.message }));
    req.end();
  });
}
// The trainer, using a 1s poll interval instead of the real 20s so this test runs fast.
async function kaggleTrainer(base, tok, task, emit) {
  const started = await _postJson(base + '/build', { task, preset: 'balanced', deadlineHours: 1 }, tok, 5000);
  if (!started || !started.ok || !started.jobId) return { ok: false, error: (started && started.error) || 'worker rejected job' };
  const jobId = started.jobId;
  let last = null;
  for (let i = 0; i < 10; i++) {
    await new Promise(r => setTimeout(r, 200));
    last = await _getJson(base + '/status?jobId=' + jobId, tok, 5000);
    emit({ state: last.state, msg: last.tail });
    if (last.state === 'done' || last.state === 'error') break;
  }
  if (!last || last.state !== 'done') return { ok: false, error: 'did not finish' };
  const outDir = fs.mkdtempSync(path.join(TMP, 'out-'));
  const saved = [];
  for (const fname of last.files) {
    const dest = path.join(outDir, fname);
    const dl = await _downloadToFile(base + '/download?jobId=' + jobId + '&file=' + fname, tok, dest);
    if (dl.ok) saved.push(dest);
  }
  return { ok: saved.length === last.files.length, files: saved };
}

(async () => {
  server.listen(0, '127.0.0.1', async () => {
    const port = server.address().port;
    const base = 'http://127.0.0.1:' + port;
    let pass = 0, fail = 0;
    const check = (name, cond) => { if (cond) { pass++; console.log('  PASS', name); } else { fail++; console.log('  FAIL', name); } };

    const events = [];
    const r = await kaggleTrainer(base, TOKEN, 'a helpful AI', d => events.push(d));
    check('trainer reports ok:true on success', r.ok === true);
    check('two files saved', r.files && r.files.length === 2);
    check('progress events observed (running then done)', events.some(e => e.state === 'running') && events.some(e => e.state === 'done'));
    for (const f of r.files || []) {
      const buf = fs.readFileSync(f);
      check('downloaded file ' + path.basename(f) + ' has real content', buf.length > 1000);
    }

    // Wrong token must fail cleanly, not hang or throw.
    const r2 = await kaggleTrainer(base, 'wrong-token', 'x', () => {});
    check('wrong token fails cleanly (no throw, ok:false)', r2.ok === false);

    console.log('\nRESULT:', pass, 'passed,', fail, 'failed');
    server.close();
    fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(fail ? 1 : 0);
  });
})();
