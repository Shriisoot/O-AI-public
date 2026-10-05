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
// Reaching a DM thread on instagram.com (verified against the live site, Oct 2026): ig.me/m/<user>
// lands on instagram.com/m/<user> — not a thread. What works: the profile page → "Message" opens a
// floating chat panel → its "Expand" control opens the full thread at /direct/t/<id>/, whose header
// has the "Audio call" / "Video call" buttons.
const MESSAGE_BTN_PROBE = '(function(){return !![].slice.call(document.querySelectorAll(\'[role="button"],button,div[role="button"]\')).find(function(x){return /^message$/i.test((x.innerText||"").trim());});})()';
const MESSAGE_CLICK = '(function(){var b=[].slice.call(document.querySelectorAll(\'[role="button"],button,div[role="button"]\')).find(function(x){return /^message$/i.test((x.innerText||"").trim());});if(b){b.click();return true;}return false;})()';
const EXPAND_CLICK = '(function(){var s=[].slice.call(document.querySelectorAll(\'svg[aria-label="Expand"],svg title\')).find(function(x){return /^expand$/i.test((x.getAttribute&&x.getAttribute("aria-label"))||x.textContent||"");});'
  + 'if(!s)return false;var el=s;while(el&&el!==document.body){if(el.tagName==="A"||el.tagName==="BUTTON"||el.getAttribute("role")==="button"||el.hasAttribute("tabindex")){el.click();return true;}el=el.parentElement;}return false;})()';
// What the call window shows — for the log, so a failed call says WHY.
const CALL_STATE_PROBE = '(function(){var t=(document.body&&document.body.innerText||"").replace(/\\s+/g," ").trim();return {url:location.href,text:t.slice(0,240)};})()';
// The call window (instagram.com/call/?has_video=…&ig_thread_id=…) opens on a lobby — "Ready to
// call? · Start call" — and only rings after that second click (verified live, Oct 2026).
const START_CALL_CLICK = '(function(){var b=[].slice.call(document.querySelectorAll(\'[role="button"],button,div[role="button"]\')).find(function(x){var t=((x.innerText||"")+" "+(x.getAttribute("aria-label")||"")).trim();return /^(start call|call|join call|start audio call)\\b/i.test(t);});if(b){b.click();return true;}return false;})()';
const LOBBY_PROBE = '(function(){var t=(document.body&&document.body.innerText||"");return /ready to call\\?|start call/i.test(t);})()';
// 'ringing' | 'connected' | 'unknown' — read off the call screen. Needs positive evidence, so a
// blank/still-loading page is never mistaken for an answered call.
function callScreenState(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return 'unknown';
  // Checked first: a call that was declined or failed can otherwise look like "not ringing any
  // more", which used to be treated as "answered" — the message was then spoken to nobody.
  if (/declin|unavailable|no answer|didn'?t answer|call ended|call failed|couldn'?t (?:complete|connect)|not available|is busy|missed call|try again later/i.test(t)) return 'ended';
  if (/calling\s*[….]|ringing|waiting for|ready to call|connecting/i.test(t)) return 'ringing';
  if (/\b\d+\s+people\b|\bin call\b|\bcall started\b|\b\d{1,2}:\d{2}\b/i.test(t)) return 'connected';
  return 'unknown';
}
function callThreadId(u) { const m = /[?&]ig_thread_id=(\d+)/.exec(String(u || '')); return m ? m[1] : ''; }
function isThreadUrl(u) { return /^https:\/\/(www\.)?instagram\.com\/direct\/t\/\d+/i.test(String(u || '')); }
const SEND_SCRIPT = '(function(){var b=[].slice.call(document.querySelectorAll(\'div[role="button"],button\')).find(function(x){return /^send$/i.test((x.textContent||"").trim());});if(b){b.click();return true;}return false;})()';

// ── Live two-way call (the owner calls the spare account and talks to O-AI) ──────────────
// Runs in the call page's main world. It (1) makes the call's "microphone" a stream O-AI can
// speak into on demand (window.__oaiSay(wavBase64)), and (2) taps the REMOTE audio track (the
// owner's voice) through a simple energy VAD, posting each finished utterance as 16 kHz mono
// PCM to the preload. Every message carries a per-session nonce the preload checks, so other
// scripts on the page can't feed fake "speech" in. Half-duplex: listening pauses while O-AI talks.
function buildLiveCallInjection(nonce) {
  const N = JSON.stringify(String(nonce || ''));
  return '(function(){if(window.__oaiLive)return;window.__oaiLive=true;var N=' + N + ';'
    + 'function post(m){m.__oai=1;m.n=N;try{window.postMessage(m,"*",m.pcm?[m.pcm]:[]);}catch(e){}}'
    + 'var Ctx=window.AudioContext||window.webkitAudioContext;var ctx=null,dest=null,q=Promise.resolve(),talking=false;'
    + 'function ensure(){if(!ctx){ctx=new Ctx();dest=ctx.createMediaStreamDestination();}try{ctx.resume();}catch(e){}return ctx;}'
    + 'window.__oaiSay=function(b64){ensure();q=q.then(function(){return new Promise(function(res){try{var s=atob(b64),u=new Uint8Array(s.length);for(var i=0;i<s.length;i++)u[i]=s.charCodeAt(i);'
    + 'ctx.decodeAudioData(u.buffer).then(function(buf){var src=ctx.createBufferSource();src.buffer=buf;src.connect(dest);talking=true;post({t:"saying"});'
    + 'src.onended=function(){setTimeout(function(){talking=false;post({t:"said"});res(true);},250);};src.start();},function(){post({t:"said"});res(false);});}catch(e){post({t:"said"});res(false);}});});return q;};'
    + 'window.__oaiVoiceReady=function(){ensure();return !!(ctx&&dest);};'
    + 'var md=navigator.mediaDevices;if(md&&md.getUserMedia){var orig=md.getUserMedia.bind(md),origEnum=md.enumerateDevices?md.enumerateDevices.bind(md):null;'
    + 'md.getUserMedia=function(c){if(c&&c.audio){ensure();var st=new MediaStream(dest.stream.getAudioTracks());'
    + 'if(c.video){try{var cv=document.createElement("canvas");cv.width=320;cv.height=240;var g=cv.getContext("2d");g.fillStyle="#0b0b0a";g.fillRect(0,0,320,240);var v=cv.captureStream(5).getVideoTracks()[0];if(v)st.addTrack(v);}catch(e){}}'
    + 'return Promise.resolve(st);}return orig(c);};'
    + 'if(origEnum){md.enumerateDevices=async function(){var l=[];try{l=await origEnum();}catch(e){}if(!l.some(function(d){return d.kind==="audioinput";}))l=l.concat([{deviceId:"oai-voice",kind:"audioinput",label:"O-AI Voice",groupId:"oai",toJSON:function(){return this;}}]);return l;};}}'
    + 'function listen(stream){ensure();var srcN=ctx.createMediaStreamSource(stream),proc=ctx.createScriptProcessor(4096,1,1),sr=ctx.sampleRate;'
    + 'var buf=[],len=0,speaking=false,silent=0,voiced=0;'
    + 'function flush(){if(voiced>350&&len){var all=new Float32Array(len),o=0;for(var i=0;i<buf.length;i++){all.set(buf[i],o);o+=buf[i].length;}'
    + 'var ratio=sr/16000,out=new Float32Array(Math.floor(all.length/ratio));for(var j=0;j<out.length;j++)out[j]=all[Math.floor(j*ratio)];post({t:"utt",pcm:out.buffer});}'
    + 'buf=[];len=0;speaking=false;silent=0;voiced=0;}'
    + 'proc.onaudioprocess=function(ev){if(talking){if(speaking)flush();return;}var d=ev.inputBuffer.getChannelData(0),r=0;for(var i=0;i<d.length;i++)r+=d[i]*d[i];r=Math.sqrt(r/d.length);var ms=d.length/sr*1000;'
    + 'if(r>0.012){speaking=true;silent=0;voiced+=ms;buf.push(new Float32Array(d));len+=d.length;}'
    + 'else if(speaking){buf.push(new Float32Array(d));len+=d.length;silent+=ms;if(silent>900)flush();}'
    + 'if(len>sr*15)flush();};'
    + 'var mute=ctx.createGain();mute.gain.value=0;srcN.connect(proc);proc.connect(mute);mute.connect(ctx.destination);'
    + 'stream.getAudioTracks().forEach(function(t){t.addEventListener("ended",function(){post({t:"ended"});});});post({t:"live"});}'
    + 'var RPC=window.RTCPeerConnection;if(RPC){var Hooked=class extends RPC{constructor(a,b){super(a,b);var seen=false;this.addEventListener("track",function(e){if(seen||!e.track||e.track.kind!=="audio")return;seen=true;listen(e.streams&&e.streams[0]?e.streams[0]:new MediaStream([e.track]));});}};'
    + 'window.RTCPeerConnection=Hooked;if(window.webkitRTCPeerConnection)window.webkitRTCPeerConnection=Hooked;}'
    + 'post({t:"injected"});'
    + '})();';
}
// Finds an incoming-call prompt in the inbox page: its text (who's calling) and whether an
// Accept/Answer control is present. Instagram's markup changes — keep this broad and textual.
const RING_RX_SRC = 'calling you|is calling|incoming (audio |video )?call|wants to (video )?call|ringing|joined the call|started a call';
// Written without regex escapes on purpose: these go through several layers of string building
// before they reach the page, and an escape that collapses silently turns the matcher into
// something that matches nothing. Button labels are short, so anchoring on the start is enough.
const ACCEPT_RX_SRC = '^(accept|answer|join call|join|accept call|answer call|pick up)([^a-z]|$)';
const INCOMING_PROBE = '(function(){var RX=new RegExp(' + JSON.stringify(RING_RX_SRC) + ',"i"),AX=new RegExp(' + JSON.stringify(ACCEPT_RX_SRC) + ',"i");'
  + 'function t(e){return ((e&&e.innerText)||"").replace(/\\s+/g," ").trim();}'
  + 'function lab(e){return (((e.getAttribute&&e.getAttribute("aria-label"))||"")+" "+t(e)).replace(/\\s+/g," ").trim();}'
  + 'var body=t(document.body),title=document.title||"";'
  + 'var ringing=RX.test(body)||RX.test(title);'
  + 'var btns=[].slice.call(document.querySelectorAll(\'button,[role="button"],a[role="link"],div[tabindex]\'));'
  + 'var acc=null,labels=[];'
  + 'for(var i=0;i<btns.length;i++){var l=lab(btns[i]);if(!l||l.length>60)continue;if(labels.length<25)labels.push(l);if(!acc&&AX.test(l))acc=l;}'
  + 'var ringText="";if(ringing){var m=body.match(new RegExp("[^.!?\\\\n]{0,80}(?:"+' + JSON.stringify(RING_RX_SRC) + '+")[^.!?\\\\n]{0,40}","i"));ringText=m?m[0].trim():title;}'
  + 'return {ringing:ringing,canAccept:!!acc,accept:acc||"",text:(ringText||body).slice(0,200),title:title.slice(0,80),url:location.href,labels:labels};})()';
const ACCEPT_SCRIPT = '(function(){var AX=new RegExp(' + JSON.stringify(ACCEPT_RX_SRC) + ',"i");'
  + 'var btns=[].slice.call(document.querySelectorAll(\'button,[role="button"],a[role="link"],div[tabindex]\'));'
  + 'for(var i=0;i<btns.length;i++){var b=btns[i];var l=(((b.getAttribute("aria-label")||"")+" "+((b.innerText||""))).replace(/\\s+/g," ")).trim();'
  + 'if(l&&l.length<=60&&AX.test(l)){b.click();return l;}}return false;})()';
const HANGUP_SCRIPT = '(function(){var b=[].slice.call(document.querySelectorAll(\'button,[role="button"]\')).find(function(x){return /end call|hang up|leave call|^leave$/i.test((x.getAttribute("aria-label")||"")+" "+(x.innerText||""));});if(b){b.click();return true;}return false;})()';
// Is this incoming call from the owner? Their username or (if set) their display name must
// appear in the prompt. Unknown callers are never answered.
function callerIsOwner(promptText, ownerHandle, ownerName) {
  const t = String(promptText || '').toLowerCase();
  const h = cleanHandle(ownerHandle);
  const n = String(ownerName || '').trim().toLowerCase();
  if (h && isValidHandle(h) && new RegExp('(^|[^a-z0-9._])' + h.replace(/[.]/g, '\\.') + '([^a-z0-9._]|$)').test(t)) return true;
  // Display names aren't unique, so this is a convenience match only (the passcode is the real
  // gate): whole words, at least 4 characters, never a fragment of the prompt's own wording.
  if (n.length >= 4) {
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    if (new RegExp('(^|[^\\p{L}\\p{N}])' + esc + '([^\\p{L}\\p{N}]|$)', 'u').test(t)) return true;
  }
  return false;
}

// ── Reading the spare account ───────────────────────────────────────────────────────────────
// The inbox list: every conversation is a link to /direct/t/<id>/ whose text is the name plus a
// snippet. Returned raw (not parsed into fields) because Instagram's markup shifts — the model
// summarises it for the owner. Read-only: this never opens, marks or replies to anything.
const INBOX_PROBE = '(function(){var seen={},out=[];'
  + 'var as=[].slice.call(document.querySelectorAll(\'a[href*="/direct/t/"]\'));'
  + 'for(var i=0;i<as.length&&out.length<25;i++){var a=as[i];var h=a.getAttribute("href")||"";'
  + 'var t=(a.innerText||"").replace(/\\s+/g," ").trim();if(!t||seen[h])continue;seen[h]=1;'
  + 'out.push({href:h,text:t.slice(0,240)});}'
  + 'return {url:location.href,rows:out,empty:out.length===0,body:(document.body&&document.body.innerText||"").replace(/\\s+/g," ").slice(0,200)};})()';
// Messages in an open thread. Instagram labels each bubble's controls "…message from <username>",
// which is how the sender is identified (verified live, Oct 2026). Only the owner's own thread is
// ever read, and only the last few messages.
function buildDmReadScript(ownerHandle, limit) {
  return '(function(){var H=' + JSON.stringify(cleanHandle(ownerHandle)) + ',N=' + (Number(limit) || 8) + ';'
    + 'var labs=[].slice.call(document.querySelectorAll(\'[aria-label*="message from" i]\'));'
    + 'var out=[],seen=[];'
    + 'for(var i=0;i<labs.length;i++){var m=/message from ([^"]+)$/i.exec(labs[i].getAttribute("aria-label")||"");if(!m)continue;'
    + 'var who=String(m[1]).trim().toLowerCase();var el=labs[i];'
    + 'for(var k=0;k<8&&el&&el!==document.body;k++){if((el.innerText||"").trim().length>0&&el.getAttribute&&el.getAttribute("role")==="row")break;el=el.parentElement;}'
    + 'if(!el)continue;var txt=(el.innerText||"").replace(/\\s+/g," ").trim();'
    + 'txt=txt.replace(/\\b(React to message from|Reply to message from|See more options for message from|Forward)\\b[^|]*/gi," ").replace(/\\s+/g," ").trim();'
    + 'if(!txt||seen.indexOf(el)>=0)continue;seen.push(el);'
    + 'out.push({from:who,mine:who!==H?null:true,text:txt.slice(0,400)});}'
    + 'return out.slice(-N);})()';
}

// Which of the messages now on screen are new? Keyed by sequence, not by text, so repeating
// "yes" (or "O-AI") is a new message — and a burst that arrived between polls is never dropped.
// prev/cur are arrays of "from|text" keys, oldest first.
function newOwnerMessages(prev, cur) {
  const p = Array.isArray(prev) ? prev : [], c = Array.isArray(cur) ? cur : [];
  if (!c.length) return [];
  if (!p.length) return [];                         // first look: adopt the history, answer nothing
  for (let L = Math.min(p.length, c.length); L > 0; L--) {
    let same = true;
    for (let i = 0; i < L; i++) if (p[p.length - L + i] !== c[i]) { same = false; break; }
    if (same) return c.slice(L);
  }
  return c.slice(-1);                               // no overlap (the view jumped) — only the newest
}

// ── ELECTRON part ──────────────────────────────────────────────────────
function createInstagramCaller(deps) {
  const { BrowserWindow, session, ipcMain } = deps || {};
  const log = (deps && deps.log) || (() => {});
  const synthWav = (deps && deps.synthWav) || (async () => null);
  // Remembered DM thread links (persisted by main) so calls don't re-discover the chat each time.
  const _threadMem = {};
  const getThreadUrl = (h) => { try { return (deps && deps.getThreadUrl) ? deps.getThreadUrl(h) : _threadMem[h]; } catch (_) { return _threadMem[h]; } };
  const setThreadUrl = (h, u) => { _threadMem[h] = u; try { if (deps && deps.setThreadUrl) deps.setThreadUrl(h, u); } catch (_) {} };
  // The owner conversation's call id (ig_thread_id) — used to verify an incoming call is really the owner.
  const setCallThreadId = (h, id) => { try { if (deps && deps.setCallThreadId) deps.setCallThreadId(h, id); } catch (_) {} };
  const progress = (stage, detail) => { try { if (deps && deps.onProgress) deps.onProgress({ stage, detail: detail || '' }); } catch (_) {} };
  const now = (deps && deps.now) || Date.now;
  const sleep = (deps && deps.sleep) || ((ms) => new Promise(r => setTimeout(r, ms)));
  const PRELOAD = path.join(__dirname, 'ig-call-preload.js');
  let ses = null, loginWin = null, currentInjection = '', inFlight = new Set(), busy = false;
  // Incoming-call listener state.
  let listenWin = null, listenTimer = null, listenOpts = null, liveNonce = '', live = null, answering = false;
  const _listenNote = (m) => { log('[ig-listen] ' + m); try { if (deps && deps.onListenNote) deps.onListenNote(String(m)); } catch (_) {} };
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
      try {
        const ours = ses && e.sender && e.sender.session === ses;
        // An outgoing call's injection wins; otherwise, while listening, every window in the
        // session gets the live two-way voice injection (Instagram may open the call in a popup).
        e.returnValue = !ours ? '' : (currentInjection || (listenOpts ? buildLiveCallInjection(liveNonce) : ''));
      } catch (_) { e.returnValue = ''; }
    });
    ipcMain.on('ig-call-nonce', (e) => { try { e.returnValue = (ses && e.sender && e.sender.session === ses && liveNonce) ? liveNonce : ''; } catch (_) { e.returnValue = ''; } });
    // Messages from the live injection (already nonce-checked by the preload).
    ipcMain.on('ig-call-live', (e, d) => {
      try {
        if (!ses || !e.sender || e.sender.session !== ses || !live) return;
        const t = d && d.t;
        if (t === 'injected') { if (!live.wc) live.wc = e.sender; }        // the voice channel exists
        else if (t === 'live') { if (!live.wc) live.wc = e.sender; live.markReady('audio'); }
        else if (t === 'utt' && d.pcm) { if (!live.wc) live.wc = e.sender; live._emit('utterance', new Float32Array(d.pcm)); }
        else if (t === 'said') live._emit('said');
        else if (t === 'ended') live.end('remote hung up');
      } catch (_) {}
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
  function untrack(win) { try { inFlight.delete(win); } catch (_) {} return win; }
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
    stopListener(); stopDmWatch();
    try { await getSession().clearStorageData(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
  }

  async function waitFor(fn, timeoutMs, stepMs) {
    const end = now() + timeoutMs;
    while (now() < end) { try { const v = await fn(); if (v) return v; } catch (_) {} await sleep(stepMs || 500); }
    return null;
  }
  async function openThread(to, opts) {
    const o = opts || {};
    // Always hidden: O-AI does Instagram inside its own browser, never a window in your face.
    // What's happening is reported through onProgress → the app's Reach me panel.
    const win = track(new BrowserWindow(winOpts(false)));
    let child = null;
    win.webContents.setWindowOpenHandler(({ url }) => IG_ORIGIN_RX.test(url)
      ? { action: 'allow', overrideBrowserWindowOptions: winOpts(false) } : { action: 'deny' });
    win.webContents.on('did-create-window', (w) => { child = track(w); log('[ig-call] call window opened: ' + String(w.webContents.getURL() || '').slice(0, 120)); });
    progress('opening', 'Opening your chat on Instagram…');
    const nav = await navigateToThread(win, to);
    if (nav.error) return { win, error: nav.error };
    await sleep(2500);                                         // the thread header renders late
    return { win, getChild: () => child, url: nav.url };
  }
  // Point an existing window at the owner's DM thread. Shared by one-off calls/messages and by
  // the long-lived watcher, so there is one definition of "how you reach the chat".
  async function navigateToThread(win, to) {
    const isLogin = (u) => /\/accounts\/login/.test(String(u || ''));
    const handle = cleanHandle(to);
    const known = getThreadUrl(handle);
    if (known && isThreadUrl(known)) {
      win.loadURL(known).catch(() => {});
      const u = await waitFor(() => { const x = win.webContents.getURL(); return isThreadUrl(x) || isLogin(x) ? x : null; }, 15000, 500);
      if (u && isLogin(u)) return { error: 'the spare account is signed out — sign in again in Settings → Reach me' };
      if (u && isThreadUrl(u)) return { url: u };
      log('[ig-call] remembered thread did not open — finding it again');
    }
    // Profile → Message → (floating panel) Expand → /direct/t/<id>/
    win.loadURL('https://www.instagram.com/' + encodeURIComponent(handle) + '/').catch(() => {});
    const page = await waitFor(async () => {
      const u = win.webContents.getURL(); if (isLogin(u)) return 'login';
      return (await win.webContents.executeJavaScript(MESSAGE_BTN_PROBE).catch(() => false)) ? 'ok' : null;
    }, 25000, 800);
    if (page === 'login') return { error: 'the spare account is signed out — sign in again in Settings → Reach me' };
    if (!page) return { error: 'couldn\'t find a Message button on @' + handle + '\'s profile (check the username, and that the spare account can message you)' };
    await win.webContents.executeJavaScript(MESSAGE_CLICK).catch(() => false);
    const url = await waitFor(async () => {
      const u = win.webContents.getURL();
      if (isThreadUrl(u)) return u;
      await win.webContents.executeJavaScript(EXPAND_CLICK).catch(() => false);   // the floating chat panel
      return null;
    }, 25000, 1200);
    if (!url) return { error: 'Instagram did not open the chat with @' + handle + ' — make sure the spare account follows you and you follow it back' };
    setThreadUrl(handle, url.split('?')[0]);
    log('[ig-call] found the chat with @' + handle);
    return { url };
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
    // A user-pressed test call may retry after 20 s (up to 6 an hour) — failures shouldn't lock you out.
    const gate = canCall(Array.from(new Set((o.history || []).concat(history))), now(), o.test ? { maxPerHour: 6, minGapMs: 20000 } : o.limits);
    if (!gate.ok) return gate.reason === 'rate-limit' ? 'too many calls in the last hour' : 'a call was placed just now';
    return null;
  }

  async function call(opts) {
    const o = Object.assign({ urgent: false, ringMs: 45000, talkMs: 60000 }, opts || {});
    const to = cleanHandle(o.to), message = String(o.message || 'This is O-AI calling, as you asked.').slice(0, 600);
    const attemptedAt = now();
    const blocked = precheck(to, o);
    if (blocked) return { ok: false, method: 'none', detail: blocked, attemptedAt };
    if (live || answering) return { ok: false, method: 'none', detail: 'you are on a call with O-AI right now', attemptedAt };
    if (busy) return { ok: false, method: 'none', detail: 'another call is in progress', attemptedAt };
    busy = true;   // claimed before any await; history is recorded only once the call button is pressed
    if (!(await status()).linked) { busy = false; return { ok: false, method: 'none', detail: 'spare account not linked', attemptedAt }; }
    if (live || answering) { busy = false; return { ok: false, method: 'none', detail: 'you are on a call with O-AI right now', attemptedAt }; }
    // A call O-AI places is a real two-way conversation: O-AI says its piece when you pick up,
    // then listens and answers like it does on a call you make. (It used to inject one recorded
    // line on a loop — which is exactly what "it repeats the same sentence" was.)
    const conversational = o.conversational !== false && typeof (deps && deps.onOutgoingCall) === 'function';
    let L = null, handedOff = false, wav = null;
    if (conversational) {
      liveNonce = require('crypto').randomBytes(16).toString('hex');
      currentInjection = buildLiveCallInjection(liveNonce);
      L = makeLive(null);
      if (live) { busy = false; return { ok: false, method: 'none', detail: 'you are on a call with O-AI right now', attemptedAt }; }
      live = L;                       // before anything opens, so an early "ready" is never lost
      try { deps.onOutgoingCall(L, { message, to }); } catch (e) { log('[ig-call] onOutgoingCall failed: ' + e.message); }
    } else {
      try { wav = await synthWav(message); } catch (_) { wav = null; }
      currentInjection = buildAudioInjection(wav || '', { gapMs: 1500 });
    }
    let thread = null;
    try {
      thread = await openThread(to);
      if (thread.error) return { ok: false, method: 'none', detail: thread.error, attemptedAt };
      progress('dialing', 'Starting the call…');
      const click = await waitFor(async () => { const r = await thread.win.webContents.executeJavaScript(buildClickScript()); return r && r.clicked ? r : null; }, 15000, 1000);
      if (click) {
        log('[ig-call] call button via ' + click.via);
        history.push(attemptedAt);
        const child = await waitFor(() => thread.getChild && thread.getChild(), 8000, 400);
        const callWin = child || thread.win;
        // Press "Start call" in the lobby, then make sure the lobby is really gone (= it's ringing).
        // Positive evidence only: the lobby appeared and then went away after our click, or the
        // screen itself says it's calling. An empty, still-loading page is NOT "ringing".
        let started = false, sawLobby = false;
        for (let i = 0; i < 14 && !started; i++) {
          await sleep(1000);
          if (callWin.isDestroyed()) break;
          const inLobby = await callWin.webContents.executeJavaScript(LOBBY_PROBE).catch(() => false);
          if (inLobby) {
            sawLobby = true;
            await callWin.webContents.executeJavaScript(START_CALL_CLICK).catch(() => false);
            await sleep(1500);
            if (!(await callWin.webContents.executeJavaScript(LOBBY_PROBE).catch(() => true))) started = true;
          } else if (sawLobby) started = true;
          else {
            const st0 = await callWin.webContents.executeJavaScript(CALL_STATE_PROBE).catch(() => null);
            if (st0 && /\b(calling|ringing|connecting)\b/i.test(String(st0.text || ''))) started = true;
          }
        }
        try { const st = await callWin.webContents.executeJavaScript(CALL_STATE_PROBE); log('[ig-call] after Start call: ' + JSON.stringify(st).slice(0, 300)); try { const tid = callThreadId(st.url); if (tid) setCallThreadId(cleanHandle(to), tid); } catch (_) {} } catch (_) {}
        if (!started) {
          log('[ig-call] the call never left the "Ready to call?" screen');
          const dmOk0 = await sendDm(thread.win, '⏰ O-AI: ' + message).catch(() => false);
          return dmOk0 ? { ok: true, method: 'dm', detail: 'Instagram didn\'t start the call (stuck on "Ready to call?") — sent a DM instead', attemptedAt }
                       : { ok: false, method: 'none', detail: 'Instagram didn\'t start the call (stuck on "Ready to call?")', attemptedAt };
        }
        log('[ig-call] ringing');
        progress('ringing', 'Ringing your phone — pick up on Instagram.');
        // Record what the call screen says (ringing / "can't call" / mic prompt) — the honest outcome.
        for (const t of [4000, 12000]) setTimeout(() => { try { if (!callWin.isDestroyed()) callWin.webContents.executeJavaScript(CALL_STATE_PROBE).then(st => log('[ig-call] call screen @' + (t / 1000) + 's: ' + JSON.stringify(st).slice(0, 300))).catch(() => {}); } catch (_) {} }, t);
        if (conversational) {
          L.callWin = untrack(callWin);          // the live call outlives this function; closeAll must not take it
          callWin.on('closed', () => L.end('call window closed'));
          L.on('end', () => { currentInjection = ''; closeAll(); busy = false; });
          setTimeout(() => { if (live === L && !L.ended) L.hangup(); }, 15 * 60000);   // hard cap
          let sawRinging = false;
          const answered = await waitFor(async () => {
            if (L.ended) return 'gone';
            if (L.ready) return 'yes';
            const st = await callWin.webContents.executeJavaScript(CALL_STATE_PROBE).catch(() => null);
            const state = callScreenState(st && st.text);
            if (state === 'ended') return 'gone';            // declined / failed — never "answered"
            if (state === 'ringing') { sawRinging = true; return null; }
            if (state === 'connected') { L.markReady('call screen'); return 'yes'; }
            return null;                                      // only positive evidence counts
          }, o.ringMs, 1500);
          if (answered !== 'yes') { const why = answered === 'gone' ? 'the call didn\'t connect' : 'you didn\'t pick up'; progress('unanswered', why[0].toUpperCase() + why.slice(1) + '.'); L.end(why); return { ok: false, method: 'none', detail: why, attemptedAt }; }
          handedOff = true;
          progress('talking', 'You picked up — talking with you now.');
          return { ok: true, method: 'call', detail: 'you picked up — O-AI is talking with you', attemptedAt, live: true };
        }
        progress('speaking', 'Connected — speaking your message.');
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
      // A handed-off conversation cleans itself up when the call ends (L.on('end') above).
      if (!handedOff) {
        if (L && !L.ended) { try { L.end('call did not connect'); } catch (_) {} }
        live = (live === L) ? null : live;
        currentInjection = '';
        closeAll();
        busy = false;
      }
    }
  }

  async function dm(opts) {
    const o = opts || {};
    const to = cleanHandle(o.to);
    if (!isValidHandle(to)) return { ok: false, detail: 'invalid Instagram username' };
    if (live || answering) return { ok: false, detail: 'you are on a call with O-AI right now' };
    if (busy) return { ok: false, detail: 'another call or message is in progress' };
    if (!(await status()).linked) return { ok: false, detail: 'spare account not linked' };
    busy = true;
    try {
      const thread = await openThread(to);
      if (thread.error) return { ok: false, detail: thread.error };
      await sleep(2000);
      const ok = await sendDm(thread.win, '⏰ O-AI: ' + String(o.message || '').slice(0, 600));
      return ok ? { ok: true, detail: 'sent' } : { ok: false, detail: 'could not find the message box' };
    } catch (e) { return { ok: false, detail: String((e && e.message) || e).slice(0, 200) }; }
    finally { closeAll(); busy = false; }
  }

  // ── Incoming calls: a hidden inbox window watches for the owner calling the spare account ──
  function makeLive(callWin) {
    const handlers = { ready: [], utterance: [], said: [], end: [] };
    const L = {
      wc: null, ready: false, ended: false, startedAt: now(), callWin: callWin || null,
      on(ev, cb) { (handlers[ev] = handlers[ev] || []).push(cb); return L; },
      _emit(ev, arg) { (handlers[ev] || []).forEach(cb => { try { cb(arg); } catch (_) {} }); },
      // The call window's webContents — set as soon as the window exists, so speaking never waits
      // on a message relay or on WebRTC having attached.
      get voice() {
        if (L.wc && !L.wc.isDestroyed()) return L.wc;
        try { if (L.callWin && !L.callWin.isDestroyed()) return L.callWin.webContents; } catch (_) {}
        return null;
      },
      // Speak a WAV into the call. __oaiSay returns a promise that settles when playback ends,
      // so this is a plain await with a safety timeout — no dependence on postMessage arriving.
      async say(wavB64) {
        const wc = L.voice;
        if (L.ended || !wc || !wavB64) return false;
        try {
          const armed = await wc.executeJavaScript('typeof window.__oaiSay==="function"').catch(() => false);
          if (!armed && currentInjection) { log('[ig-call] arming the voice in this window'); await wc.executeJavaScript(currentInjection).catch(() => {}); }
        } catch (_) {}
        return Promise.race([
          wc.executeJavaScript('window.__oaiSay&&window.__oaiSay(' + JSON.stringify(String(wavB64)) + ')')
            .then((v) => v !== false).catch((e) => { log('[ig-call] speak failed: ' + (e && e.message)); return false; }),
          new Promise((res) => setTimeout(() => res(false), 120000)),
        ]);
      },
      // Pickup, from whichever signal arrives first (WebRTC tap or the call screen). Idempotent.
      markReady(why) {
        if (L.ready || L.ended) return false;
        L.ready = true; log('[ig-call] connected (' + (why || 'rtc') + ')'); L._emit('ready'); return true;
      },
      async hangup() {
        try { if (L.wc && !L.wc.isDestroyed()) await L.wc.executeJavaScript(HANGUP_SCRIPT); } catch (_) {}
        await sleep(800);
        L.end('hung up');
      },
      end(why) {
        if (L.ended) return; L.ended = true;
        log('[ig-listen] call ended: ' + (why || ''));
        try { const cw = L.callWin; if (cw && cw !== listenWin && !cw.isDestroyed()) cw.destroy(); } catch (_) {}
        L._emit('end', why);
        if (live === L) live = null;
        // Back to the inbox so the next call can be seen.
        try { if (listenWin && !listenWin.isDestroyed()) listenWin.loadURL('https://www.instagram.com/direct/inbox/').catch(() => {}); } catch (_) {}
      },
    };
    return L;
  }
  async function pollIncoming() {
    if (!listenOpts || !listenWin || listenWin.isDestroyed() || live || answering || busy) return;
    let probe = null;
    try { probe = await listenWin.webContents.executeJavaScript(INCOMING_PROBE); } catch (e) { _listenNote('probe failed: ' + e.message); return; }
    if (!probe) return;
    // Heartbeat: once a minute, record that the watcher is alive and what the page looks like, so
    // "it never picked up" can be diagnosed from the log instead of guessed at.
    if (now() - (pollIncoming._beat || 0) > 60000) {
      pollIncoming._beat = now();
      _listenNote('watching ' + String(probe.url || '').slice(0, 60) + ' · title="' + probe.title + '" · ringing=' + probe.ringing + ' · buttons=' + JSON.stringify((probe.labels || []).slice(0, 8)));
    }
    if (!probe.ringing) return;
    _listenNote('INCOMING: "' + probe.text + '" · accept control: ' + (probe.accept || 'NONE FOUND'));
    if (!callerIsOwner(probe.text, listenOpts.ownerHandle, listenOpts.ownerName)) {
      if (!pollIncoming._warned || now() - pollIncoming._warned > 60000) { pollIncoming._warned = now(); _listenNote('ignoring a call that is not from @' + listenOpts.ownerHandle + ' (ring text: "' + probe.text + '")'); }
      return;
    }
    if (!probe.canAccept) { _listenNote('the owner is calling but no Accept control was found — buttons on screen: ' + JSON.stringify((probe.labels || []).slice(0, 12))); return; }
    answering = true;
    const L = makeLive(null);
    live = L;   // set before Accept: WebRTC can attach (and post 'live') within milliseconds
    try {
      const onChild = (w) => {
        if (L.ended) return;
        L.callWin = w;                      // NOT in inFlight: an outgoing call's cleanup must never close it
        w.on('closed', () => L.end('call window closed'));
      };
      listenWin.webContents.once('did-create-window', onChild);
      const clicked = await listenWin.webContents.executeJavaScript(ACCEPT_SCRIPT).catch(() => false);
      if (!clicked) { _listenNote('clicking Accept did not work'); try { listenWin.webContents.removeListener('did-create-window', onChild); } catch (_) {} live = null; return; }
      _listenNote('answered a call from the owner (via "' + clicked + '")');
      // Give WebRTC a moment to attach the remote audio; if it never does, hang up cleanly.
      setTimeout(() => { if (live === L && !L.ready) { log('[ig-listen] no audio from the call'); L.end('no audio'); } }, 20000);
      setTimeout(() => { if (live === L) L.hangup(); }, 15 * 60000); // hard cap: 15-minute calls
      try { listenOpts.onCall && listenOpts.onCall(L); } catch (e) { log('[ig-listen] onCall failed: ' + e.message); }
    } finally { answering = false; }
  }
  async function startListener(o) {
    stopListener();
    if (!o || !isValidHandle(o.ownerHandle)) return { ok: false, error: 'set your Instagram username first' };
    if (!(await status()).linked) return { ok: false, error: 'spare account not linked' };
    listenOpts = { ownerHandle: cleanHandle(o.ownerHandle), ownerName: String(o.ownerName || '').trim(), onCall: o.onCall };
    liveNonce = require('crypto').randomBytes(16).toString('hex');
    listenWin = new BrowserWindow(winOpts(false));
    listenWin.webContents.setWindowOpenHandler(({ url }) => IG_ORIGIN_RX.test(url)
      ? { action: 'allow', overrideBrowserWindowOptions: winOpts(false) } : { action: 'deny' });
    listenWin.on('closed', () => { listenWin = null; });
    listenWin.loadURL('https://www.instagram.com/direct/inbox/').catch(() => {});
    listenTimer = setInterval(() => { pollIncoming().catch(() => {}); }, 2000);
    // Keep the session fresh: reload the inbox every 30 minutes when idle.
    listenWin.__reload = setInterval(() => { try { if (!live && listenWin && !listenWin.isDestroyed()) listenWin.reload(); } catch (_) {} }, 30 * 60000);
    log('[ig-listen] listening for calls from @' + listenOpts.ownerHandle);
    return { ok: true };
  }
  function stopListener() {
    if (listenTimer) { clearInterval(listenTimer); listenTimer = null; }
    if (live) { try { live.end('listener stopped'); } catch (_) {} }
    if (listenWin && !listenWin.isDestroyed()) { try { clearInterval(listenWin.__reload); listenWin.destroy(); } catch (_) {} }
    listenWin = null; listenOpts = null; liveNonce = '';
    return { ok: true };
  }
  function listenerStatus() { return { listening: !!listenOpts, inCall: !!live, ownerHandle: listenOpts ? listenOpts.ownerHandle : '', ownerName: listenOpts ? listenOpts.ownerName : '' }; }

  // What's in the spare account's inbox right now (read-only, nothing is opened or marked read).
  async function inbox() {
    if (live || answering) return { ok: false, error: 'O-AI is on a call right now' };
    if (busy) return { ok: false, error: 'O-AI is already using Instagram' };
    // Checked BEFORE claiming the slot: an early return here used to leave busy stuck on,
    // which blocked every later call, message and the watcher until the app was restarted.
    let linked = false;
    try { linked = (await status()).linked; } catch (e) { return { ok: false, error: e.message }; }
    if (!linked) return { ok: false, error: 'spare account not linked' };
    if (busy || live || answering) return { ok: false, error: 'O-AI is already using Instagram' };
    busy = true;
    const win = track(new BrowserWindow(winOpts(false)));
    try {
      win.loadURL('https://www.instagram.com/direct/inbox/').catch(() => {});
      const r = await waitFor(async () => {
        if (/\/accounts\/login/.test(win.webContents.getURL())) return { login: true };
        const p = await win.webContents.executeJavaScript(INBOX_PROBE).catch(() => null);
        return p && !p.empty ? p : null;
      }, 25000, 1200);
      if (r && r.login) return { ok: false, error: 'the spare account is signed out — sign in again in Settings → Reach me' };
      if (!r) return { ok: false, error: 'couldn\'t read the inbox (Instagram didn\'t load the conversation list)' };
      log('[ig-inbox] read ' + r.rows.length + ' conversations');
      return { ok: true, rows: r.rows };
    } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 200) }; }
    finally { try { if (!win.isDestroyed()) win.destroy(); } catch (_) {} busy = false; }
  }

  // The last messages in the OWNER's own thread, and (optionally) a reply sent into it.
  // Only ever the owner's thread — O-AI never reads or answers anyone else's conversation.
  async function ownerThread(ownerHandle, opts) {
    const o = opts || {};
    const to = cleanHandle(ownerHandle);
    if (!isValidHandle(to)) return { ok: false, error: 'invalid Instagram username' };
    if (!(await status()).linked) return { ok: false, error: 'spare account not linked' };
    if (live || answering) return { ok: false, error: 'O-AI is on a call right now' };
    if (busy) return { ok: false, error: 'O-AI is already using Instagram' };
    busy = true;
    try {
      const thread = await openThread(to);
      if (thread.error) return { ok: false, error: thread.error };
      const msgs = await waitFor(async () => {
        const r = await thread.win.webContents.executeJavaScript(buildDmReadScript(to, o.limit || 8)).catch(() => null);
        return (r && r.length) ? r : null;
      }, 15000, 1200) || [];
      let sent = false;
      if (o.reply) sent = await sendDm(thread.win, String(o.reply).slice(0, 900)).catch(() => false);
      return { ok: true, messages: msgs, sent };
    } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 200) }; }
    finally { closeAll(); busy = false; }
  }

  // ── Watching YOUR thread ────────────────────────────────────────────────────────────────
  // One hidden window stays on the owner's own conversation and polls the DOM, so a reply takes
  // seconds instead of a full open-navigate-read-close round trip every minute. Only ever this
  // one thread: messages from anyone else are never loaded, let alone answered.
  let dmWin = null, dmTimer = null, dmOpts = null, dmSeenKeys = [], dmBusyTurn = false, dmIdleSince = 0;
  function dmWatchStatus() { return { watching: !!dmOpts, handle: dmOpts ? dmOpts.handle : '', ready: !!(dmWin && !dmWin.isDestroyed()) }; }
  async function startDmWatch(o) {
    stopDmWatch();
    const handle = cleanHandle(o && o.ownerHandle);
    if (!isValidHandle(handle)) return { ok: false, error: 'invalid Instagram username' };
    if (!(await status()).linked) return { ok: false, error: 'spare account not linked' };
    dmOpts = { handle, onMessage: (o && o.onMessage) || (() => {}), fast: 8000, slow: 30000 };
    dmSeenKeys = [];          // the first look adopts whatever is on screen and answers nothing
    dmIdleSince = now();
    dmWin = new BrowserWindow(winOpts(false));
    dmWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    dmWin.on('closed', () => { dmWin = null; });
    const nav = await navigateToThread(dmWin, handle);
    if (nav.error) { stopDmWatch(); return { ok: false, error: nav.error }; }
    log('[ig-dm] watching your chat');
    _scheduleDmPoll(dmOpts.fast);
    return { ok: true };
  }
  function stopDmWatch() {
    if (dmTimer) { clearTimeout(dmTimer); dmTimer = null; }
    if (dmWin && !dmWin.isDestroyed()) { try { dmWin.destroy(); } catch (_) {} }
    dmWin = null; dmOpts = null; dmBusyTurn = false;
  }
  function _scheduleDmPoll(ms) {
    if (dmTimer) clearTimeout(dmTimer);
    if (!dmOpts) return;
    dmTimer = setTimeout(() => { _pollDm().catch(() => {}); }, ms);
  }
  async function _pollDm() {
    if (!dmOpts || !dmWin || dmWin.isDestroyed() || dmBusyTurn || live || answering) { _scheduleDmPoll(dmOpts ? dmOpts.slow : 30000); return; }
    // Where the window actually IS, checked every time: an expired session quietly parks it on
    // the login page, where the reader goes on returning an empty list forever.
    if (!isThreadUrl(String(dmWin.webContents.getURL() || ''))) {
      const nav = await navigateToThread(dmWin, dmOpts.handle).catch(() => ({ error: 'could not reopen the chat' }));
      if (nav.error) { log('[ig-dm] lost your chat (' + nav.error + ') — stopping so it can be started again'); stopDmWatch(); return; }
      dmSeenKeys = []; _scheduleDmPoll(dmOpts.fast); return;
    }
    let msgs = null;
    try { msgs = await dmWin.webContents.executeJavaScript(buildDmReadScript(dmOpts.handle, 12)); } catch (_) {}
    const idle = () => (now() - dmIdleSince > 120000 ? dmOpts.slow : dmOpts.fast);
    if (!msgs || !msgs.length) { _scheduleDmPoll(idle()); return; }
    const keys = msgs.map((m) => String((m && m.from) || '') + '|' + String((m && m.text) || '').slice(0, 300));
    const tail = newOwnerMessages(dmSeenKeys, keys);
    dmSeenKeys = keys.slice(-16);
    if (!tail.length) { _scheduleDmPoll(idle()); return; }
    // Everything that arrived since the last look, in order — a wake word sent on its own line
    // and the question after it are one turn, not a dropped message plus an unanswered one.
    const fresh = msgs.slice(msgs.length - tail.length).filter((m) => m && m.from === dmOpts.handle);
    const text = fresh.map((m) => String(m.text || '').trim()).filter(Boolean).join('\n');
    if (!text) { _scheduleDmPoll(idle()); return; }
    dmIdleSince = now();
    dmBusyTurn = true;
    try { await dmOpts.onMessage(text, { count: fresh.length }); }
    catch (e) { log('[ig-dm] handler failed: ' + e.message); }
    finally { dmBusyTurn = false; _scheduleDmPoll(dmOpts.fast); }
  }
  // Reply in the window that is already open on the thread — no reopening.
  async function dmReply(text) {
    const t = String(text || '').slice(0, 900);
    if (!t) return false;
    if (dmWin && !dmWin.isDestroyed() && isThreadUrl(String(dmWin.webContents.getURL() || ''))) {
      const ok = await sendDm(dmWin, t).catch(() => false);
      if (ok) { dmIdleSince = now(); return true; }
    }
    const r = await ownerThread(dmOpts ? dmOpts.handle : '', { reply: t });
    return !!(r && r.sent);
  }
  function cancel() { closeAll(); currentInjection = ''; busy = false; }

  return { openLogin, status, unlink, call, dm, cancel, inbox, ownerThread, startDmWatch, stopDmWatch, dmWatchStatus, dmReply,
    startListener, stopListener, listenerStatus, isBusy: () => busy, history: () => history.slice() };
}

module.exports = {
  PARTITION, GATED_PERMISSIONS, permissionAllowed, isValidHandle, cleanHandle, inQuietHours, canCall, dmUrl,
  buildAudioInjection, CALL_BUTTON_SELECTORS, buildClickScript, COMPOSER_SELECTORS, buildTypeScript,
  buildLiveCallInjection, INCOMING_PROBE, ACCEPT_SCRIPT, HANGUP_SCRIPT, callerIsOwner,
  MESSAGE_BTN_PROBE, MESSAGE_CLICK, EXPAND_CLICK, CALL_STATE_PROBE, isThreadUrl, START_CALL_CLICK, LOBBY_PROBE, callThreadId,
  INBOX_PROBE, buildDmReadScript, RING_RX_SRC, ACCEPT_RX_SRC, callScreenState, newOwnerMessages,
  createInstagramCaller,
};
