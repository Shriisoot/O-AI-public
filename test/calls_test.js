// O-AI "call the owner" (core/calls/instagram-caller.js). Run: node test/calls_test.js
'use strict';
const { createSuite } = require('./framework');
const C = require('../core/calls/instagram-caller');

// ── fake Electron ────────────────────────────────────────────────────
function fakeElectron(opt) {
  const o = Object.assign({ linked: true, finalUrl: 'https://www.instagram.com/direct/t/123/', clickFound: true, openChild: true, typed: true }, opt || {});
  const windows = [];
  const ses = {
    reqHandler: null, checkHandler: null, cleared: false,
    setPermissionRequestHandler(fn) { this.reqHandler = fn; },
    setPermissionCheckHandler(fn) { this.checkHandler = fn; },
    cookies: { get: async () => (o.linked ? [{ name: 'sessionid', value: 'abc' }] : []) },
    clearStorageData: async function () { ses.cleared = true; },
  };
  class BW {
    constructor(opts) {
      this.opts = opts; this.destroyed = false; this.handlers = {}; this.url = '';
      const self = this;
      this.webContents = {
        session: ses, openHandler: null, wcHandlers: {}, scripts: [], inputs: [],
        setWindowOpenHandler(fn) { this.openHandler = fn; },
        on(ev, fn) { this.wcHandlers[ev] = fn; },
        getURL() { return self.url; },
        async executeJavaScript(src) {
          this.scripts.push(src);
          if (/clickable\(el\)/.test(src)) {
            if (o.clickFound && o.openChild && this.wcHandlers['did-create-window']) { const c = new BW({}); c.inLobby = true; c.url = 'https://www.instagram.com/call/?has_video=false&ig_thread_id=999'; this.wcHandlers['did-create-window'](c); }
            return { clicked: o.clickFound, via: o.clickFound ? 'svg[aria-label="Audio call"]' : null };
          }
          if (/insertText/.test(src)) return { typed: o.typed };
          if (/direct\/t\/"\]/.test(src) || /a\[href\*="\/direct\/t\//.test(src)) {
            return o.inboxRows ? { url: 'https://www.instagram.com/direct/inbox/', rows: o.inboxRows, empty: !o.inboxRows.length, body: 'Inbox' }
                               : { url: 'https://www.instagram.com/direct/inbox/', rows: [], empty: true, body: 'Inbox' };
          }
          if (/message from/.test(src)) return o.dmMessages || [];
          // call window: lobby → "Start call" → ringing (o.lobbyStuck keeps the lobby up)
          if (/ready to call/.test(src)) return !!self.inLobby;
          if (/start call\|call\|join call/.test(src)) { if (!o.lobbyStuck) self.inLobby = false; return true; }
          if (/innerText\|\|""\)\.replace/.test(src)) return { url: self.url || 'https://www.instagram.com/call/?ig_thread_id=999', text: self.inLobby ? 'Ready to call? Start call' : 'Calling…' };
          if (/\^message\$/.test(src) && !/click\(\)/.test(src)) return /instagram\.com\/[a-z0-9._]+\/$/i.test(self.url);   // Message button present
          if (/\^message\$/.test(src)) { self.messaged = true; return true; }
          if (/\^expand\$/.test(src)) { if (self.messaged) self.url = o.finalUrl; return !!self.messaged; }
          return false;
        },
        sendInputEvent(e) { this.inputs.push(e); },
      };
      windows.push(this);
    }
    loadURL(u) {
      this.loaded = u; this.loads = (this.loads || []).concat(u);
      if (/\/accounts\/login/.test(o.finalUrl)) this.url = o.finalUrl;       // signed out: everything redirects
      else if (/\/direct\/t\//.test(u)) this.url = o.threadOpens === false ? 'https://www.instagram.com/' : u;
      else this.url = u;                                                     // profile page stays put
      return Promise.resolve();
    }
    on(ev, fn) { this.handlers[ev] = fn; }
    isDestroyed() { return this.destroyed; }
    destroy() { if (!this.destroyed) { this.destroyed = true; if (this.handlers.closed) this.handlers.closed(); } }
    focus() {}
  }
  const ipc = { handlers: {}, on(n, fn) { this.handlers[n] = fn; } };
  let clock = new Date(2026, 9, 5, 12, 0).getTime();
  const deps = { BrowserWindow: BW, session: { fromPartition: (p) => { ses.partition = p; return ses; } }, ipcMain: ipc,
    now: () => clock, sleep: async (ms) => { clock += ms; }, synthWav: async () => 'UklGRg==' };
  return { deps, windows, ses, ipc, setClock: (t) => { clock = t; }, getClock: () => clock };
}

createSuite('calls').run(async (s) => {
  // ── handles ──
  s.ok('valid handle', C.isValidHandle('sankalp.kulkarni_24'));
  s.ok('@ prefix ok', C.isValidHandle('@owner'));
  ['a b', '../x', 'x/y', 'a'.repeat(31), '', '.dot', 'dot.', 'a..b', '😀', '<script>', null].forEach(h =>
    s.ok('invalid handle ' + JSON.stringify(h), !C.isValidHandle(h)));
  s.eq('cleanHandle', C.cleanHandle('  @Owner.Name '), 'owner.name');
  s.eq('dmUrl', C.dmUrl('@Owner'), 'https://ig.me/m/owner');

  // ── quiet hours ──
  const at = (h, m) => new Date(2026, 9, 5, h, m);
  s.ok('23:30 inside 23:00-07:00', C.inQuietHours(at(23, 30), '23:00', '07:00'));
  s.ok('03:00 inside wrap', C.inQuietHours(at(3, 0), '23:00', '07:00'));
  s.ok('07:00 is the end (not quiet)', !C.inQuietHours(at(7, 0), '23:00', '07:00'));
  s.ok('22:59 not quiet', !C.inQuietHours(at(22, 59), '23:00', '07:00'));
  s.ok('non-wrapping 13:00-14:00', C.inQuietHours(at(13, 30), '13:00', '14:00') && !C.inQuietHours(at(14, 0), '13:00', '14:00'));
  s.ok('equal start/end = never', !C.inQuietHours(at(3, 0), '05:00', '05:00'));
  s.ok('bad input = never', !C.inQuietHours(at(3, 0), 'x', '07:00'));

  // ── rate limit ──
  const H = 3600000, now = 10 * H;
  s.ok('no history → ok', C.canCall([], now).ok);
  let g = C.canCall([now - 50 * 60000, now - 40 * 60000, now - 30 * 60000], now);
  s.ok('3 in last hour → blocked, retry when oldest expires', !g.ok && g.reason === 'rate-limit' && g.retryAtMs === now - 50 * 60000 + H);
  g = C.canCall([now - 2 * 60000], now);
  s.ok('2 min ago → too soon, retry at +5min', !g.ok && g.reason === 'too-soon' && g.retryAtMs === now + 3 * 60000);
  s.ok('old calls ignored', C.canCall([now - 3 * H, now - 2 * H, now - 1.5 * H], now).ok);
  s.ok('custom limits', !C.canCall([now - 20 * 60000], now, { maxPerHour: 1 }).ok);

  // ── generated scripts are valid JS and injection-safe ──
  const nasty = 'He said "hi" `back`tick </script><script>alert(1)</script>   line ${x} \\ end';
  const inj = C.buildAudioInjection('QUJD', { gapMs: 900 });
  s.ok('audio injection parses', (() => { try { new Function(inj); return true; } catch (e) { return false; } })());
  s.ok('audio injection is idempotent (flag guard)', /__oaiVoiceMic/.test(inj));
  s.ok('audio injection keeps original for video-only', /return orig\(c\)/.test(inj));
  const big = 'A'.repeat(2 * 1024 * 1024);
  s.ok('2MB base64 still parses', (() => { try { new Function(C.buildAudioInjection(big)); return true; } catch (e) { return false; } })());
  s.ok('hostile base64 cannot break out', (() => { try { new Function(C.buildAudioInjection(nasty)); return true; } catch (e) { return false; } })());
  const ty = C.buildTypeScript(nasty);
  s.ok('type script parses with hostile text', (() => { try { new Function(ty); return true; } catch (e) { return false; } })());
  s.ok('hostile text embedded as data, not code', ty.includes(JSON.stringify(nasty)));
  s.ok('click script parses', (() => { try { new Function(C.buildClickScript()); return true; } catch (e) { return false; } })());
  s.ok('click script parses with hostile selector list', (() => { try { new Function(C.buildClickScript([nasty])); return true; } catch (e) { return false; } })());

  // ── Electron flow with fakes ──
  let F = fakeElectron();
  let caller = C.createInstagramCaller(F.deps);
  let r = await caller.call({ to: 'not a handle', message: 'x' });
  s.ok('invalid target rejected before any window opens', !r.ok && /invalid/.test(r.detail) && F.windows.length === 0);

  F = fakeElectron(); caller = C.createInstagramCaller(F.deps);
  r = await caller.call({ to: 'owner', message: 'x', history: [F.getClock() - 60000] });
  s.ok('rate-limited (just called) — no window', !r.ok && /just now/.test(r.detail) && F.windows.length === 0);

  F = fakeElectron(); F.setClock(new Date(2026, 9, 5, 23, 30).getTime()); caller = C.createInstagramCaller(F.deps);
  r = await caller.call({ to: 'owner', message: 'x', quietStart: '23:00', quietEnd: '07:00' });
  s.ok('quiet hours block non-urgent', !r.ok && /quiet/.test(r.detail) && F.windows.length === 0);

  F = fakeElectron({ linked: false }); F.setClock(new Date(2026, 9, 5, 23, 30).getTime()); caller = C.createInstagramCaller(F.deps);
  r = await caller.call({ to: 'owner', message: 'x', quietStart: '23:00', quietEnd: '07:00', urgent: true });
  s.ok('urgent passes quiet hours; then not linked → no window', !r.ok && /not linked/.test(r.detail) && F.windows.length === 0);

  F = fakeElectron({ finalUrl: 'https://www.instagram.com/accounts/login/' }); caller = C.createInstagramCaller(F.deps);
  r = await caller.call({ to: 'owner', message: 'x' });
  s.ok('logged-out redirect → clear error', !r.ok && /signed out/.test(r.detail));
  s.ok('…and every window was closed', F.windows.length > 0 && F.windows.every(w => w.destroyed));

  F = fakeElectron(); caller = C.createInstagramCaller(F.deps);
  r = await caller.call({ to: '@Owner', message: 'Take your meds', ringMs: 3000, talkMs: 3000 });
  s.ok('happy path: placed a call', r.ok && r.method === 'call');
  s.ok('opened the OWNER\'s profile, then the thread via Message → Expand', F.windows[0].loads[0] === 'https://www.instagram.com/owner/' && F.windows[0].messaged === true);
  s.ok('call windows opened hidden', F.windows.every(w => w.opts.show === false || w.opts.show === undefined));
  s.ok('all call windows closed afterwards', F.windows.every(w => w.destroyed));
  s.ok('isolated partition', F.ses.partition === C.PARTITION);
  s.ok('history recorded', caller.history().length === 1);

  F = fakeElectron({ clickFound: false }); caller = C.createInstagramCaller(F.deps);
  r = await caller.call({ to: 'owner', message: 'Standup in 5', ringMs: 1000, talkMs: 1000 });
  s.ok('no call button → DM fallback', r.ok && r.method === 'dm');
  s.ok('DM text typed', F.windows[0].webContents.scripts.some(x => x.includes('Standup in 5')));

  F = fakeElectron({ clickFound: false, typed: false }); caller = C.createInstagramCaller(F.deps);
  r = await caller.call({ to: 'owner', message: 'x', ringMs: 1000, talkMs: 1000 });
  s.ok('nothing found → honest failure, windows closed', !r.ok && r.method === 'none' && F.windows.every(w => w.destroyed));

  // ── thread memory + rate limit only counts real attempts ──
  const mem = {};
  F = fakeElectron(); caller = C.createInstagramCaller(Object.assign({}, F.deps, { getThreadUrl: (h) => mem[h], setThreadUrl: (h, u) => { mem[h] = u; } }));
  r = await caller.call({ to: 'owner', message: 'x', ringMs: 1000, talkMs: 1000 });
  s.ok('the found thread link is remembered', r.ok && mem.owner === 'https://www.instagram.com/direct/t/123/');
  F = fakeElectron(); caller = C.createInstagramCaller(Object.assign({}, F.deps, { getThreadUrl: (h) => mem[h], setThreadUrl: (h, u) => { mem[h] = u; } }));
  r = await caller.call({ to: 'owner', message: 'x', ringMs: 1000, talkMs: 1000 });
  s.ok('next call goes straight to the remembered thread', r.ok && F.windows[0].loads[0] === 'https://www.instagram.com/direct/t/123/');
  F = fakeElectron({ finalUrl: 'https://www.instagram.com/' }); caller = C.createInstagramCaller(F.deps);
  r = await caller.call({ to: 'owner', message: 'x' });
  s.ok('thread never opens → clear reason, NOT counted as a call', !r.ok && /follow/.test(r.detail) && caller.history().length === 0);
  r = await caller.call({ to: 'owner', message: 'x' });
  s.ok('…so trying again is not blocked as "a call was placed just now"', !/just now/.test(r.detail));
  F = fakeElectron(); caller = C.createInstagramCaller(F.deps);
  r = await caller.call({ to: 'owner', message: 'x', test: true, history: [F.getClock() - 30000], ringMs: 1000, talkMs: 1000 });
  s.ok('a test call 30 s after the last one is allowed', r.ok);
  F = fakeElectron(); const stages = [];
  caller = C.createInstagramCaller(Object.assign({}, F.deps, { onProgress: (p) => stages.push(p.stage) }));
  r = await caller.call({ to: 'owner', message: 'x', show: true, ringMs: 1000, talkMs: 1000 });
  s.ok('no Instagram window is ever shown, even for a test call', r.ok && F.windows.every(w => w.opts.show !== true));
  s.ok('the app is told what the call is doing instead', ['opening', 'dialing', 'ringing', 'speaking'].every(x => stages.includes(x)));

  // ── a call O-AI places is a conversation, not a recording on a loop ──
  F = fakeElectron(); let outInfo = null;
  caller = C.createInstagramCaller(Object.assign({}, F.deps, {
    onOutgoingCall: (L, info) => { outInfo = info; F.ipc.handlers['ig-call-live']({ sender: { session: F.ses, isDestroyed: () => false } }, { t: 'live' }); },
  }));
  r = await caller.call({ to: 'owner', message: 'Time to leave for the airport', ringMs: 5000, talkMs: 5000 });
  s.ok('picked up → handed to the conversation, reported honestly', r.ok && r.live === true && /picked up/.test(r.detail));
  s.ok('the conversation gets what the call was about', outInfo && outInfo.message === 'Time to leave for the airport');
  const ev = { sender: { session: F.ses } }; F.ipc.handlers['ig-call-injection'](ev);
  s.ok('the live two-way voice is used, not the looping recording', /__oaiLive/.test(ev.returnValue) && !/__oaiVoiceMic/.test(ev.returnValue));
  s.ok('the call window is kept alive for the conversation', F.windows.some(w => !w.destroyed));

  F = fakeElectron();
  caller = C.createInstagramCaller(Object.assign({}, F.deps, { onOutgoingCall: () => {} }));   // never answers
  r = await caller.call({ to: 'owner', message: 'x', ringMs: 3000, talkMs: 3000 });
  s.ok('no answer is reported as no answer, not as "called"', !r.ok && /didn't pick up/.test(r.detail));
  s.ok('…and everything is cleaned up afterwards', F.windows.every(w => w.destroyed));

  F = fakeElectron(); caller = C.createInstagramCaller(F.deps);   // no conversation handler
  r = await caller.call({ to: 'owner', message: 'Standup in 5', ringMs: 1000, talkMs: 1000 });
  const ev2 = { sender: { session: F.ses } }; F.ipc.handlers['ig-call-injection'](ev2);
  s.ok('without a conversation handler it still delivers the spoken message', r.ok && r.method === 'call');

  // ── incoming-call matchers (no regex escapes: they must survive string building) ──
  const acc = new RegExp(C.ACCEPT_RX_SRC, 'i'), ring = new RegExp(C.RING_RX_SRC, 'i');
  s.ok('Accept-like buttons match', ['Accept', 'Answer', 'Join call', 'Accept call', 'Pick up'].every(x => acc.test(x)));
  s.ok('Decline / unrelated buttons never match', ['Decline', 'Reject', 'Cancel', 'Message', 'Rejoin', 'Answering machine info'].every(x => !acc.test(x)));
  s.ok('ring phrases match', ['Sankalp Kulkarni is calling you', 'Incoming audio call', 'wants to video call', 'Ringing'].every(x => ring.test(x)));
  s.ok('ordinary inbox text is not a ring', !ring.test('Sankalp Kulkarni sent a photo · 2h'));
  s.ok('incoming probe reports what it saw (so a missed call is diagnosable)', /labels:labels/.test(C.INCOMING_PROBE) && /canAccept/.test(C.INCOMING_PROBE));

  // ── reading the spare account ──
  F = fakeElectron({ inboxRows: [{ href: '/direct/t/1/', text: 'Sankalp Kulkarni · hey are you up' }, { href: '/direct/t/2/', text: 'Ravi · sent a reel' }] });
  caller = C.createInstagramCaller(F.deps);
  let ib = await caller.inbox();
  s.ok('inbox read: conversations returned', ib.ok && ib.rows.length === 2 && /Sankalp/.test(ib.rows[0].text));
  s.ok('inbox window closed afterwards and never shown', F.windows.every(w => w.destroyed && w.opts.show !== true));
  F = fakeElectron({ linked: false }); caller = C.createInstagramCaller(F.deps);
  ib = await caller.inbox();
  s.ok('inbox needs the spare account linked', !ib.ok && /not linked/.test(ib.error));
  F = fakeElectron({ finalUrl: 'https://www.instagram.com/accounts/login/', inboxRows: [] }); caller = C.createInstagramCaller(F.deps);
  ib = await caller.inbox();
  s.ok('signed out → honest error, not an empty list', !ib.ok && /signed out/.test(ib.error));

  // ── the owner's own thread: read + reply ──
  F = fakeElectron({ dmMessages: [{ from: 'owner', mine: true, text: 'O-AI are you there' }] });
  caller = C.createInstagramCaller(F.deps);
  let ot = await caller.ownerThread('owner', { limit: 6 });
  s.ok('owner thread read', ot.ok && ot.messages.length === 1 && /are you there/.test(ot.messages[0].text));
  F = fakeElectron({ dmMessages: [{ from: 'owner', mine: true, text: 'hi' }] });
  caller = C.createInstagramCaller(F.deps);
  ot = await caller.ownerThread('owner', { reply: 'Yes — I am here.' });
  s.ok('reply sent into the owner thread', ot.ok && ot.sent === true && F.windows[0].webContents.scripts.some(x => x.includes('Yes — I am here.')));
  ot = await caller.ownerThread('not a handle', {});
  s.ok('a bad username is refused before any window opens', !ot.ok && /invalid/.test(ot.error));
  s.ok('the DM reader asks only for the owner\'s own thread', C.buildDmReadScript('owner', 5).includes('"owner"'));
  F = fakeElectron(); caller = C.createInstagramCaller(F.deps);
  r = await caller.call({ to: 'owner', message: 'x', ringMs: 1000, talkMs: 1000 });
  s.ok('"Start call" is pressed in the call lobby', r.ok && r.method === 'call' && F.windows.some(w => w.webContents.scripts.some(x => /start call\|call\|join call/.test(x))));
  F = fakeElectron({ lobbyStuck: true }); caller = C.createInstagramCaller(F.deps);
  r = await caller.call({ to: 'owner', message: 'Standup', ringMs: 1000, talkMs: 1000 });
  s.ok('stuck on "Ready to call?" → NOT reported as a call (DM fallback, honest detail)', r.method === 'dm' && /Ready to call/.test(r.detail));
  const tids = {};
  F = fakeElectron(); caller = C.createInstagramCaller(Object.assign({}, F.deps, { setCallThreadId: (h, id) => { tids[h] = id; } }));
  await caller.call({ to: 'owner', message: 'x', ringMs: 1000, talkMs: 1000 });
  s.eq('the owner conversation call id is learned', tids.owner, '999');
  s.eq('callThreadId parses the call URL', C.callThreadId('https://www.instagram.com/call/?has_video=false&ig_thread_id=17842480284616605'), '17842480284616605');

  // ── permission + injection channel ──
  F = fakeElectron(); caller = C.createInstagramCaller(F.deps);
  await caller.status();
  const grant = (perm, url) => { let v = null; F.ses.reqHandler({ getURL: () => url }, perm, (x) => { v = x; }, { requestingUrl: url }); return v; };
  s.ok('media granted to instagram.com', grant('media', 'https://www.instagram.com/direct/t/1/') === true);
  s.ok('media denied to other sites', grant('media', 'https://evil.example/') === false);
  s.ok('notifications denied even on instagram', grant('notifications', 'https://www.instagram.com/') === false);
  s.ok('lookalike host denied', grant('media', 'https://www.instagram.com.evil.io/') === false);
  const ask = (sessionObj) => { const e = { sender: { session: sessionObj } }; F.ipc.handlers['ig-call-injection'](e); return e.returnValue; };
  s.eq('no injection outside a call', ask(F.ses), '');
  s.eq('foreign session never gets it', ask({}), '');
  const linkR = await caller.openLogin();
  s.ok('openLogin opens a VISIBLE window at the login page', linkR.ok && F.windows.some(w => w.opts.show === true && /accounts\/login/.test(w.loaded)));
  const un = await caller.unlink();
  s.ok('unlink clears the isolated session', un.ok && F.ses.cleared);
});
