// ═══════════════════════════════════════════════════════════════════════
// O-AI "call the owner" — O-AI uses a SPARE Instagram account (which the user
// links by logging into it themselves) to place an Instagram audio call to the
// OWNER's own account and speak a reminder into it, or DM it as a fallback.
// Self-notification between the user's own two accounts, never third parties.
//
// How the voice gets into the call: every window of the dedicated session runs
// ig-call-preload.js, which (during a call) injects a getUserMedia override in
// the page's main world so the call's "microphone" is O-AI's synthesized voice
// on a loop. The real microphone and the rest of the app are never touched.
//
// Safety, enforced here (not left to callers):
//   • the password never passes through O-AI — the user logs in in a visible window;
//   • only a handle validated by isValidHandle can be called/DM'd, and main.js passes
//     ONLY the owner handle from settings (the model/renderer cannot pick a target);
//   • rate limits + quiet hours; media permission granted only to instagram.com
//     inside the isolated partition.
// Instagram's web UI can change at any time: this is best-effort, verified with a
// real Test Call, with DM fallback.
// ═══════════════════════════════════════════════════════════════════════
'use strict';
const path = require('path');

const PARTITION = 'persist:oai-instagram';
// Permissions O-AI decides for this session. media: microphone/camera, Instagram only (that's how
// O-AI's voice reaches a call). The rest are denied: an Instagram session never needs them.
// Anything NOT listed (e.g. storage access for an embedded security check) keeps Chromium's
// normal behaviour.
const GATED_PERMISSIONS = new Set(['media', 'geolocation', 'notifications', 'midi', 'midiSysex', 'hid', 'serial', 'usb', 'idle-detection', 'clipboard-read', 'display-capture', 'openExternal', 'pointerLock', 'keyboardLock', 'window-management']);
function permissionAllowed(perm, url) {
  if (perm === 'media') return IG_ORIGIN_RX.test(String(url || ''));
  return !GATED_PERMISSIONS.has(perm);
}
const IG_ORIGIN_RX = /^https:\/\/(www\.)?instagram\.com(\/|$)/i;
const HOUR = 3600000;

// ── PURE helpers (node-testable) ───────────────────────────────────────
function isValidHandle(h) {
  const s = String(h == null ? '' : h).replace(/^@/, '');
  return /^[A-Za-z0-9._]{1,30}$/.test(s) && !/^\.|\.$|\.\./.test(s);
}
function cleanHandle(h) { return String(h == null ? '' : h).trim().replace(/^@/, '').toLowerCase(); }

function _mins(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  return h < 24 && mi < 60 ? h * 60 + mi : null;
}
function inQuietHours(date, startHHMM, endHHMM) {
  const s = _mins(startHHMM), e = _mins(endHHMM);
  if (s == null || e == null || s === e) return false;
  const d = date instanceof Date ? date : new Date(date);
  const cur = d.getHours() * 60 + d.getMinutes();
  return s < e ? (cur >= s && cur < e) : (cur >= s || cur < e);
}
function canCall(historyMs, nowMs, opts) {
  const o = Object.assign({ maxPerHour: 3, minGapMs: 5 * 60000 }, opts || {});
  const hist = (historyMs || []).map(Number).filter(t => Number.isFinite(t) && t <= nowMs).sort((a, b) => a - b);
  const recent = hist.filter(t => nowMs - t < HOUR);
  if (recent.length >= o.maxPerHour) return { ok: false, reason: 'rate-limit', retryAtMs: recent[recent.length - o.maxPerHour] + HOUR };
  const last = hist[hist.length - 1];
  if (last != null && nowMs - last < o.minGapMs) return { ok: false, reason: 'too-soon', retryAtMs: last + o.minGapMs };
  return { ok: true, reason: null, retryAtMs: null };
}
function dmUrl(handle) { return 'https://ig.me/m/' + encodeURIComponent(cleanHandle(handle)); }

// Runs in the page MAIN world before the call starts. JSON.stringify embeds the base64 safely
// (quotes, </script>, U+2028 can't break out of the string).
function buildAudioInjection(wavBase64, opts) {
  const gapMs = Math.max(0, Number((opts || {}).gapMs) || 1500);
  return '(function(){if(window.__oaiVoiceMic)return;window.__oaiVoiceMic=true;'
    + 'var B64=' + JSON.stringify(String(wavBase64 || '')) + ',GAP=' + gapMs + ';'
    + 'var md=navigator.mediaDevices;if(!md||!md.getUserMedia)return;'
    + 'var orig=md.getUserMedia.bind(md),origEnum=md.enumerateDevices?md.enumerateDevices.bind(md):null;'
    + 'function bytes(){var s=atob(B64),u=new Uint8Array(s.length);for(var i=0;i<s.length;i++)u[i]=s.charCodeAt(i);return u.buffer;}'
    + 'async function voiceStream(wantVideo){var Ctx=window.AudioContext||window.webkitAudioContext;var ctx=new Ctx();'
    + 'try{await ctx.resume();}catch(e){}var dest=ctx.createMediaStreamDestination();'
    + 'if(B64){try{var buf=await ctx.decodeAudioData(bytes());var play=function(){var src=ctx.createBufferSource();src.buffer=buf;src.connect(dest);'
    + 'src.onended=function(){setTimeout(play,GAP);};src.start();};play();}catch(e){}}'
    + 'var stream=dest.stream;'
    + 'if(wantVideo){try{var c=document.createElement("canvas");c.width=320;c.height=240;var g=c.getContext("2d");g.fillStyle="#0b0b0a";g.fillRect(0,0,320,240);'
    + 'var v=c.captureStream(5).getVideoTracks()[0];if(v)stream.addTrack(v);}catch(e){}}return stream;}'
    + 'md.getUserMedia=function(c){if(c&&c.audio)return voiceStream(!!c.video);return orig(c);};'
    + 'if(origEnum){md.enumerateDevices=async function(){var l=[];try{l=await origEnum();}catch(e){}'
    + 'if(!l.some(function(d){return d.kind==="audioinput";}))l=l.concat([{deviceId:"oai-voice",kind:"audioinput",label:"O-AI Voice",groupId:"oai",toJSON:function(){return this;}}]);return l;};}'
    + '})();';
}

const CALL_BUTTON_SELECTORS = [
  'svg[aria-label="Audio call"]', 'svg[aria-label="Audio Call"]', 'svg[aria-label="Voice call"]',
  '[aria-label="Start an audio call"]', '[aria-label="Start audio call"]', '[aria-label*="audio call" i]',
  '[aria-label*="voice call" i]', 'svg title',
];
function buildClickScript(selectors) {
  const sels = JSON.stringify((selectors || CALL_BUTTON_SELECTORS).map(String));
  return '(function(){var S=' + sels + ';'
    + 'function clickable(el){while(el&&el!==document.body){var t=el.tagName;if(t==="BUTTON"||t==="A"||el.getAttribute("role")==="button"||el.hasAttribute("tabindex"))return el;el=el.parentElement;}return null;}'
    + 'for(var i=0;i<S.length;i++){var nodes;try{nodes=document.querySelectorAll(S[i]);}catch(e){continue;}'
    + 'for(var j=0;j<nodes.length;j++){var n=nodes[j];'
    + 'if(S[i]==="svg title"&&!/audio call|voice call/i.test(n.textContent||""))continue;'
    + 'var target=clickable(n);if(target){target.click();return {clicked:true,via:S[i]};}}}'
    + 'return {clicked:false,via:null};})()';
}
const COMPOSER_SELECTORS = ['div[role="textbox"][contenteditable="true"]', 'textarea[placeholder*="Message" i]', '[contenteditable="true"][aria-label*="Message" i]'];
function buildTypeScript(text) {
  return '(function(){var T=' + JSON.stringify(String(text || '')) + ',S=' + JSON.stringify(COMPOSER_SELECTORS) + ';'
    + 'for(var i=0;i<S.length;i++){var el=document.querySelector(S[i]);if(!el)continue;el.focus();'
    + 'var ok=false;try{ok=document.execCommand("insertText",false,T);}catch(e){}'
    + 'if(!ok&&"value" in el){el.value=T;el.dispatchEvent(new Event("input",{bubbles:true}));ok=true;}'
    + 'return {typed:!!ok};}return {typed:false};})()';
}
const SEND_SCRIPT = '(function(){var b=[].slice.call(document.querySelectorAll(\'div[role="button"],button\')).find(function(x){return /^send$/i.test((x.textContent||"").trim());});if(b){b.click();return true;}return false;})()';

// ── ELECTRON part ──────────────────────────────────────────────────────
function createInstagramCaller(deps) {
  const { BrowserWindow, session, ipcMain } = deps || {};
  const log = (deps && deps.log) || (() => {});
  const synthWav = (deps && deps.synthWav) || (async () => null);
  const now = (deps && deps.now) || Date.now;
  const sleep = (deps && deps.sleep) || ((ms) => new Promise(r => setTimeout(r, ms)));
  const PRELOAD = path.join(__dirname, 'ig-call-preload.js');
  let ses = null, loginWin = null, currentInjection = '', inFlight = new Set(), busy = false;
  const history = [];

  function getSession() {
    if (ses) return ses;
    ses = session.fromPartition(PARTITION);
    ses.setPermissionRequestHandler((wc, perm, cb, details) => cb(permissionAllowed(perm, (details && details.requestingUrl) || (wc && wc.getURL && wc.getURL()))));
    // Checks: only answer for the permissions we gate. Everything else keeps Chromium's normal
    // answer — denying ALL checks (the old behaviour) broke pages' own embedded frames, e.g. the
    // sign-in security check spinning forever after the checkbox was clicked.
    if (ses.setPermissionCheckHandler) ses.setPermissionCheckHandler((wc, perm, origin) => GATED_PERMISSIONS.has(perm) ? permissionAllowed(perm, origin) : true);
    return ses;
  }
  if (ipcMain && ipcMain.on) {
    // The preload asks for the injection; only windows in OUR partition get it, only during a call.
    ipcMain.on('ig-call-injection', (e) => {
      try { e.returnValue = (ses && e.sender && e.sender.session === ses) ? currentInjection : ''; } catch (_) { e.returnValue = ''; }
    });
  }
  const winOpts = (show) => ({
    show, width: 460, height: 720, autoHideMenuBar: true, title: 'O-AI · Instagram',
    webPreferences: { partition: PARTITION, preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  // The sign-in window is a plain browser window: no O-AI preload, no injection, nothing on the
  // page but Instagram. The user types their own password and completes Instagram's own checks.
  const loginOpts = () => ({
    show: true, width: 480, height: 760, autoHideMenuBar: true, title: 'Sign in to your spare Instagram account',
    webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  function track(win) { inFlight.add(win); win.on('closed', () => inFlight.delete(win)); return win; }
  function closeAll() { for (const w of Array.from(inFlight)) { try { if (!w.isDestroyed()) w.destroy(); } catch (_) {} } inFlight.clear(); }

  async function status() {
    try {
      const cookies = await getSession().cookies.get({ url: 'https://www.instagram.com', name: 'sessionid' });
      return { linked: !!(cookies && cookies.length && cookies[0].value) };
    } catch (e) { return { linked: false, error: e.message }; }
  }
  async function openLogin() {
    getSession();
    if (loginWin && !loginWin.isDestroyed()) { loginWin.focus(); return { ok: true }; }
    loginWin = new BrowserWindow(loginOpts());
    // Verification steps can open a pop-up (security check, "verify it's you", help pages).
    // Blocking every pop-up stalled sign-in; allow https pop-ups as child windows in the same
    // isolated session, and nothing else.
    loginWin.webContents.setWindowOpenHandler(({ url }) => /^https:\/\//i.test(String(url || ''))
      ? { action: 'allow', overrideBrowserWindowOptions: Object.assign(loginOpts(), { parent: loginWin, width: 520, height: 700, title: 'Instagram' }) }
      : { action: 'deny' });
    loginWin.on('closed', () => { loginWin = null; });
    loginWin.loadURL('https://www.instagram.com/accounts/login/');
    return { ok: true };
  }
  async function unlink() {
    try { await getSession().clearStorageData(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
  }

  async function waitFor(fn, timeoutMs, stepMs) {
    const end = now() + timeoutMs;
    while (now() < end) { try { const v = await fn(); if (v) return v; } catch (_) {} await sleep(stepMs || 500); }
    return null;
  }
  async function openThread(to) {
    const win = track(new BrowserWindow(winOpts(false)));
    let child = null;
    win.webContents.setWindowOpenHandler(({ url }) => IG_ORIGIN_RX.test(url)
      ? { action: 'allow', overrideBrowserWindowOptions: winOpts(false) } : { action: 'deny' });
    win.webContents.on('did-create-window', (w) => { child = track(w); });
    win.loadURL(dmUrl(to)).catch(() => {});
    const url = await waitFor(() => { const u = win.webContents.getURL(); return /\/direct\/t\//.test(u) || /\/accounts\/login/.test(u) ? u : null; }, 25000, 500);
    if (!url) return { win, error: 'Instagram did not open the chat with @' + cleanHandle(to) + ' (can the spare account message you?)' };
    if (/\/accounts\/login/.test(url)) return { win, error: 'the spare account is not logged in — link it again in Settings' };
    return { win, getChild: () => child };
  }
  async function sendDm(win, message) {
    const typed = await waitFor(async () => { const r = await win.webContents.executeJavaScript(buildTypeScript(message)); return r && r.typed; }, 12000, 800);
    if (!typed) return false;
    await sleep(300);
    const clicked = await win.webContents.executeJavaScript(SEND_SCRIPT).catch(() => false);
    if (!clicked) {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    }
    await sleep(1500);
    return true;
  }

  function precheck(to, o) {
    if (!isValidHandle(to)) return 'invalid Instagram username';
    if (!o.urgent && inQuietHours(new Date(now()), o.quietStart, o.quietEnd)) return 'quiet hours';
    // Persisted history (from main) and this session's history overlap — count each call once.
    const gate = canCall(Array.from(new Set((o.history || []).concat(history))), now(), o.limits);
    if (!gate.ok) return gate.reason === 'rate-limit' ? 'too many calls in the last hour' : 'a call was placed just now';
    return null;
  }

  async function call(opts) {
    const o = Object.assign({ urgent: false, ringMs: 45000, talkMs: 60000 }, opts || {});
    const to = cleanHandle(o.to), message = String(o.message || 'This is O-AI calling, as you asked.').slice(0, 600);
    const attemptedAt = now();
    const blocked = precheck(to, o);
    if (blocked) return { ok: false, method: 'none', detail: blocked, attemptedAt };
    if (busy) return { ok: false, method: 'none', detail: 'another call is in progress', attemptedAt };
    if (!(await status()).linked) return { ok: false, method: 'none', detail: 'spare account not linked', attemptedAt };
    busy = true; history.push(attemptedAt);
    let wav = null;
    try { wav = await synthWav(message); } catch (_) { wav = null; }
    currentInjection = buildAudioInjection(wav || '', { gapMs: 1500 });
    let thread = null;
    try {
      thread = await openThread(to);
      if (thread.error) return { ok: false, method: 'none', detail: thread.error, attemptedAt };
      await sleep(2500);                                         // the SPA renders the header late
      const click = await waitFor(async () => { const r = await thread.win.webContents.executeJavaScript(buildClickScript()); return r && r.clicked ? r : null; }, 12000, 1000);
      if (click) {
        log('[ig-call] call button via ' + click.via);
        const child = await waitFor(() => thread.getChild && thread.getChild(), 8000, 400);
        const callWin = child || thread.win;
        const hangupAt = now() + o.ringMs + o.talkMs;
        await waitFor(() => (callWin.isDestroyed() || now() >= hangupAt) ? true : null, o.ringMs + o.talkMs + 2000, 1000);
        // DM the text too when the voice could not be synthesized, so the message still lands.
        if (!wav) await sendDm(thread.win, '⏰ O-AI: ' + message).catch(() => false);
        return { ok: true, method: 'call', detail: wav ? 'called and spoke the message' : 'called (voice unavailable — also sent as a DM)', attemptedAt };
      }
      const dmOk = await sendDm(thread.win, '⏰ O-AI: ' + message);
      return dmOk ? { ok: true, method: 'dm', detail: 'call button not found — sent a DM instead', attemptedAt }
                  : { ok: false, method: 'none', detail: 'could not find the call button or the message box', attemptedAt };
    } catch (e) {
      return { ok: false, method: 'none', detail: String((e && e.message) || e).slice(0, 200), attemptedAt };
    } finally {
      currentInjection = '';
      closeAll();
      busy = false;
    }
  }

  async function dm(opts) {
    const o = opts || {};
    const to = cleanHandle(o.to);
    if (!isValidHandle(to)) return { ok: false, detail: 'invalid Instagram username' };
    if (!(await status()).linked) return { ok: false, detail: 'spare account not linked' };
    try {
      const thread = await openThread(to);
      if (thread.error) return { ok: false, detail: thread.error };
      await sleep(2000);
      const ok = await sendDm(thread.win, '⏰ O-AI: ' + String(o.message || '').slice(0, 600));
      return ok ? { ok: true, detail: 'sent' } : { ok: false, detail: 'could not find the message box' };
    } catch (e) { return { ok: false, detail: String((e && e.message) || e).slice(0, 200) }; }
    finally { closeAll(); }
  }

  function cancel() { closeAll(); currentInjection = ''; busy = false; }

  return { openLogin, status, unlink, call, dm, cancel, history: () => history.slice() };
}

module.exports = {
  PARTITION, GATED_PERMISSIONS, permissionAllowed, isValidHandle, cleanHandle, inQuietHours, canCall, dmUrl,
  buildAudioInjection, CALL_BUTTON_SELECTORS, buildClickScript, COMPOSER_SELECTORS, buildTypeScript,
  createInstagramCaller,
};
