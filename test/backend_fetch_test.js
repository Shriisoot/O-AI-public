// ════════════════════════════════════════════════════════════════════
// O-AI Backend fetchUrl Regression Test (Vol 19 Ch6)
// ════════════════════════════════════════════════════════════════════
// fetchUrl() in main.js follows HTTP redirects. It previously recursed with
// NO loop guard, so a self-referential redirect (A→A or A→B→A) recursed
// forever — hanging web-search / read-website and leaking a socket per hop.
// This harness extracts the LIVE fetchUrl from main.js and drives it against
// a local server that redirects in a loop, once, and not at all.
// ════════════════════════════════════════════════════════════════════
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { createSuite } = require('./framework');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

// ── Live extraction of fetchUrl(...) from main.js ────────────────────────
function extractFn(name) {
  const start = SRC.indexOf('function ' + name + '(');
  if (start === -1) throw new Error(name + ' not found in main.js');
  let i = SRC.indexOf('{', start), depth = 0, end = -1;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  return SRC.slice(start, end);
}
// eval inside a wrapper so http/https resolve and internal recursion binds to itself.
// fetchUrl now consults a network-access gate (_networkAllowed) + an error string; this
// harness tests redirect-bounding, so we inject a gate that's always ON (network allowed).
// eslint-disable-next-line no-eval
const fetchUrl = eval('(function(http, https, _networkAllowed, NETWORK_OFF_ERR){ ' + extractFn('fetchUrl') + '\n; return fetchUrl; })')(
  http, https, () => true, 'Network access is off.');

createSuite('backend-fetch').run(async (t) => {
  // Local server: /loop redirects to itself; /once redirects to /page; others 200.
  const server = http.createServer((req, res) => {
    if (req.url === '/loop')       { res.writeHead(302, { Location: '/loop' }); res.end(); }
    else if (req.url === '/loop2') { res.writeHead(302, { Location: '/loop3' }); res.end(); }
    else if (req.url === '/loop3') { res.writeHead(302, { Location: '/loop2' }); res.end(); }
    else if (req.url === '/once')  { res.writeHead(302, { Location: '/page' }); res.end(); }
    else if (req.url === '/page')  { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html><body>PAGE OK</body></html>'); }
    else                           { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html><body>DIRECT OK</body></html>'); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;

  // 1) Self-redirect loop must REJECT (bounded), not hang or overflow the stack.
  let loopRejected = false, loopMsg = '';
  const started = Date.now();
  try { await fetchUrl(base + '/loop', 100000, 8000); }
  catch (e) { loopRejected = true; loopMsg = e.message; }
  t.ok('self-redirect loop rejects (bounded, no hang)', loopRejected);
  t.ok('loop rejection is "Too many redirects"', /too many redirects/i.test(loopMsg));
  t.ok('loop bailed fast (< 5s, did not recurse forever)', (Date.now() - started) < 5000);

  // 2) A→B→A alternating loop must also reject, not hang.
  let altRejected = false;
  try { await fetchUrl(base + '/loop2', 100000, 8000); } catch (e) { altRejected = true; }
  t.ok('alternating A→B→A loop rejects', altRejected);

  // 3) A single redirect must still be followed to the final 200 page.
  let onceBody = '';
  try { onceBody = await fetchUrl(base + '/once', 100000, 8000); } catch (e) { onceBody = 'ERR:' + e.message; }
  t.ok('single redirect is followed to the target page', /PAGE OK/.test(onceBody));

  // 4) A direct 200 resolves with the body.
  let directBody = '';
  try { directBody = await fetchUrl(base + '/direct', 100000, 8000); } catch (e) { directBody = 'ERR:' + e.message; }
  t.ok('direct 200 resolves with body', /DIRECT OK/.test(directBody));

  // 5) NETWORK GATE: with the gate OFF, fetchUrl must refuse before touching the socket.
  // eslint-disable-next-line no-eval
  const fetchUrlOff = eval('(function(http, https, _networkAllowed, NETWORK_OFF_ERR){ ' + extractFn('fetchUrl') + '\n; return fetchUrl; })')(
    http, https, () => false, 'Network access is off.');
  let blocked = false, blockMsg = '';
  try { await fetchUrlOff(base + '/direct', 100000, 8000); } catch (e) { blocked = true; blockMsg = e.message; }
  t.ok('network gate OFF blocks the fetch', blocked);
  t.ok('gate-off rejection says network is off', /network access is off/i.test(blockMsg));

  await new Promise(r => server.close(r));
});
