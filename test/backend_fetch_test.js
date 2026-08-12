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
  let start = SRC.indexOf('function ' + name + '(');
  if (start === -1) throw new Error(name + ' not found in main.js');
  // Include a preceding "async " keyword if present — matching only 'function NAME(' skips
  // it, which previously left `await` inside a plain (non-async) extracted function and blew
  // up with a SyntaxError at eval time.
  const asyncPrefix = 'async ';
  if (SRC.slice(Math.max(0, start - asyncPrefix.length), start) === asyncPrefix) start -= asyncPrefix.length;
  let i = SRC.indexOf('{', start), depth = 0, end = -1;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  return SRC.slice(start, end);
}
// eval inside a wrapper so http/https resolve and internal recursion binds to itself.
// fetchUrl now consults a network-access gate (_networkAllowed) + an error string, AND an
// SSRF guard (_assertPublicHost) before every request/redirect-hop. This harness's own test
// server runs on 127.0.0.1 (standard practice for local HTTP tests) — which the REAL SSRF
// guard correctly rejects as a private address, so for these redirect-BOUNDING tests we
// inject a pass-through mock (this suite is testing loop-detection, not SSRF-blocking; the
// real _isPrivateOrReservedIp/_assertPublicHost behavior is verified separately below,
// extracted live from main.js exactly like fetchUrl is).
// eslint-disable-next-line no-eval
const fetchUrl = eval('(function(http, https, _networkAllowed, NETWORK_OFF_ERR, _assertPublicHost){ ' + extractFn('fetchUrl') + '\n; return fetchUrl; })')(
  http, https, () => true, 'Network access is off.', async () => {});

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
  const fetchUrlOff = eval('(function(http, https, _networkAllowed, NETWORK_OFF_ERR, _assertPublicHost){ ' + extractFn('fetchUrl') + '\n; return fetchUrl; })')(
    http, https, () => false, 'Network access is off.', async () => {});
  let blocked = false, blockMsg = '';
  try { await fetchUrlOff(base + '/direct', 100000, 8000); } catch (e) { blocked = true; blockMsg = e.message; }
  t.ok('network gate OFF blocks the fetch', blocked);
  t.ok('gate-off rejection says network is off', /network access is off/i.test(blockMsg));

  await new Promise(r => server.close(r));

  // ── SSRF guard: live-extract the REAL _isPrivateOrReservedIp + _assertPublicHost from
  // main.js (not mocked) and verify they actually block private/internal targets and allow
  // public ones — this is what stops the agent's web-research tools (read_website/web_search/
  // deep_research, whose URLs can be model-directed and thus indirectly attacker-directed via
  // prompt injection) from being steered at the user's router, LAN devices, or a cloud
  // metadata endpoint.
  const net = require('net');
  const dns = require('dns');
  // eslint-disable-next-line no-eval
  const isPrivate = eval('(function(net){ ' + extractFn('_isPrivateOrReservedIp') + '\n; return _isPrivateOrReservedIp; })')(net);
  // eslint-disable-next-line no-eval
  const assertPublicHost = eval('(function(net, dns){ ' + extractFn('_isPrivateOrReservedIp') + '\n' + extractFn('_assertPublicHost') + '\n; return _assertPublicHost; })')(net, dns);

  t.ok('SSRF: loopback 127.0.0.1 is private', isPrivate('127.0.0.1'));
  t.ok('SSRF: link-local/cloud-metadata 169.254.169.254 is private', isPrivate('169.254.169.254'));
  t.ok('SSRF: LAN 192.168.1.1 is private', isPrivate('192.168.1.1'));
  t.ok('SSRF: LAN 10.0.0.5 is private', isPrivate('10.0.0.5'));
  t.ok('SSRF: LAN 172.16.0.1 is private (start of /12)', isPrivate('172.16.0.1'));
  t.ok('SSRF: 172.32.0.1 is NOT private (just outside the /12)', !isPrivate('172.32.0.1'));
  t.ok('SSRF: public 8.8.8.8 is NOT private', !isPrivate('8.8.8.8'));
  t.ok('SSRF: IPv6 loopback ::1 is private', isPrivate('::1'));
  t.ok('SSRF: IPv6 link-local fe80::1 is private', isPrivate('fe80::1'));

  let literalBlocked = false;
  try { await assertPublicHost('http://127.0.0.1:9999/x'); } catch (e) { literalBlocked = /private|internal/i.test(e.message); }
  t.ok('SSRF: assertPublicHost rejects a literal loopback URL', literalBlocked);

  let localhostBlocked = false;
  try { await assertPublicHost('http://localhost:9999/x'); } catch (e) { localhostBlocked = /private|internal/i.test(e.message); }
  t.ok('SSRF: assertPublicHost rejects the "localhost" hostname', localhostBlocked);

  let publicAllowed = true, publicErr = '';
  try { await assertPublicHost('https://example.com/'); } catch (e) { publicAllowed = false; publicErr = e.message; }
  t.ok('SSRF: assertPublicHost allows a real public hostname' + (publicAllowed ? '' : ' (' + publicErr + ')'), publicAllowed);
});
