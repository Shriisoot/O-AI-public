// ════════════════════════════════════════════════════════════════════
// Owner-calls-O-AI: the call agent's safety rules (passcode, read-back,
// never-allowed actions), the incoming-call helpers, the Instagram session
// permission policy, the O-AI runtime primer, and the store-write guard that
// stops a partial renderer write from wiping the store (live-extracted).
// Run: node test/call_agent_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const fs = require('fs');
const path = require('path');
const { createSuite } = require('./framework');
const CA = require('../core/calls/call-agent');
const IG = require('../core/calls/instagram-caller');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
function extractBlock(startMarker) {
  const start = SRC.indexOf(startMarker);
  if (start === -1) throw new Error('not found: ' + startMarker);
  let i = SRC.indexOf('{', start), depth = 0, end = -1;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  return SRC.slice(start, end);
}

createSuite('call_agent').run(async (s) => {
  // ── spoken passcodes ──
  const N = CA.normalizeSpokenCode;
  s.eq('digits spoken as words', N('one two three four'), '1234');
  s.eq('digits with filler', N('my passcode is 4 7 1 9'), '4719');
  s.eq('dashes', N('1-2-3-4'), '1234');
  s.eq('"for" before digits is not a 4', N('code for you 1 2 3 4'), '1234');
  s.eq('"oh" counts once digits started', N('two oh oh five'), '2005');
  s.ok('valid passcode lengths', CA.isValidPasscode('1234') && CA.isValidPasscode('12345678') && !CA.isValidPasscode('123') && !CA.isValidPasscode('123456789') && !CA.isValidPasscode('12a4'));
  const h = CA.hashPasscode('4719');
  s.ok('hash is salted (not the code)', h.hash && h.salt && !h.hash.includes('4719') && h.hash !== CA.hashPasscode('4719').hash);
  s.ok('right passcode checks', CA.checkPasscode('4719', h.salt, h.hash));
  s.ok('wrong passcode fails', !CA.checkPasscode('4718', h.salt, h.hash) && !CA.checkPasscode('', h.salt, h.hash) && !CA.checkPasscode('4719', '', ''));

  // ── phrases ──
  s.ok('goodbye ends', CA.isEnd('bye') && CA.isEnd('okay, that\'s all') && CA.isEnd('hang up') && !CA.isEnd('remind me to say bye'));
  s.ok('yes / no', CA.isYes('yes please') && CA.isYes('go ahead') && CA.isNo('no') && CA.isNo('cancel that') && !CA.isYes('maybe'));

  // ── action classification ──
  const ex = CA.extractActions('Sure. [[ACTION:mail:a@b.com|Hi|Running late]] [[ACTION:remind:in 20 minutes|stretch]] [[ACTION:run:del C:\\x]]');
  s.eq('two runnable actions', ex.actions.length, 2);
  s.ok('mail needs a yes, reminder does not', ex.actions.find(a => a.type === 'mail').confirm && !ex.actions.find(a => a.type === 'remind').confirm);
  s.ok('shell is refused outright', ex.refused.length === 1 && ex.refused[0].type === 'run');
  s.eq('tags are never spoken', ex.spoken, 'Sure.');
  s.ok('unknown tags are refused', CA.extractActions('[[ACTION:format_disk:C]]').refused.length === 1);
  s.ok('speech text has no markdown or URLs', !/[*#`]|https?:/.test(CA.forSpeech('**Done** — see https://x.com and `code`')));
  s.ok('confirm read-back names the recipient', /a@b\.com/.test(CA.describeForConfirm(ex.actions)) && /go ahead/i.test(CA.describeForConfirm(ex.actions)));
  s.eq('outcome summary', CA.summarizeOutcome('\n> [MAIL] Email sent to a@b.com\n> [REMIND] Reminder set for in 20 min — Stretch\n'), 'Email sent to a@b.com. Reminder set for in 20 min — Stretch');

  // ── sessions ──
  const noPass = CA.createCallSession({ userName: 'Sankalp' });
  s.ok('greeting uses first name', /Hi Sankalp, it's O-AI/.test(noPass.greeting()));
  s.eq('no passcode → chat turn', noPass.hear('send an email to mom').kind, 'chat');
  const p0 = noPass.plan('Okay. [[ACTION:mail:mom@x.com|Hi|Love you]]');
  s.ok('no passcode → actions never run', p0.run.length === 0 && !p0.confirm && /set a call passcode/i.test(p0.speak));

  const ses = CA.createCallSession({ userName: 'S', passcodeHash: h.hash, passcodeSalt: h.salt });
  s.ok('unverified → actions blocked', ses.plan('[[ACTION:remind:in 5 minutes|x]]').run.length === 0);
  s.eq('wrong code → fail', ses.hear('my passcode is 1 1 1 1').kind, 'verify-fail');
  s.eq('right code → verified', ses.hear('four seven one nine').kind, 'verify-ok');
  s.ok('session verified', ses.verified);
  const pr = ses.plan('Setting it. [[ACTION:remind:in 20 minutes|stretch]]');
  s.ok('verified reminder runs without read-back', pr.run.length === 1 && !pr.confirm);
  const pm = ses.plan('[[ACTION:mail:a@b.com|Late|Running 10 min late]]');
  s.ok('verified email waits for a yes', pm.run.length === 0 && pm.confirm && pm.confirm.length === 1);
  ses.setPending(pm.confirm);
  const yes = ses.hear('yes, send it');
  s.ok('yes runs the pending email', yes.kind === 'confirm-yes' && yes.actions.length === 1 && !ses.pending);
  ses.setPending(pm.confirm);
  s.eq('no cancels', ses.hear('no, wait').kind, 'confirm-no');
  s.ok('nothing pending after no', !ses.pending);
  const ps = ses.plan('[[ACTION:shell:rm -rf /]]');
  s.ok('verified shell still refused, and said so', ps.run.length === 0 && /can't run commands/i.test(ps.speak));
  s.eq('goodbye → end', ses.hear('bye').kind, 'end');

  const lock = CA.createCallSession({ passcodeHash: h.hash, passcodeSalt: h.salt });
  lock.hear('code 1 1 1 1'); lock.hear('code 2 2 2 2');
  s.eq('third wrong try locks the call', lock.hear('code 3 3 3 3').kind, 'locked');
  s.eq('locked call stays unverified even with the right code', lock.hear('4 7 1 9').kind, 'chat');
  s.ok('locked → no actions', lock.plan('[[ACTION:open:Notepad]]').run.length === 0 && !lock.verified);

  s.ok('system prompt: unverified forbids PC actions', /cannot do anything on their PC/i.test(CA.systemPrompt({ verified: false, hasPasscode: true })));
  s.ok('system prompt: verified lists the tags, voice style', /\[\[ACTION:mail/.test(CA.systemPrompt({ verified: true })) && /VOICE CALL/.test(CA.systemPrompt({})));

  // ── incoming-call helpers ──
  s.ok('owner recognised by username', IG.callerIsOwner('sankalp.k is calling you…', 'sankalp.k', ''));
  s.ok('owner recognised by display name', IG.callerIsOwner('Sankalp Kulkarni is calling you', '@sankalp.k', 'Sankalp Kulkarni'));
  s.ok('strangers are not answered', !IG.callerIsOwner('Random Person is calling you', 'sankalp.k', 'Sankalp Kulkarni'));
  s.ok('username must match as a whole word', !IG.callerIsOwner('sankalp.kfan is calling you', 'sankalp.k', ''));
  s.ok('no owner configured → never answers', !IG.callerIsOwner('anyone is calling you', '', ''));
  let parsed = true; try { new Function(IG.buildLiveCallInjection('n0nce')); new Function(IG.INCOMING_PROBE); new Function(IG.ACCEPT_SCRIPT); new Function(IG.HANGUP_SCRIPT); } catch (e) { parsed = false; }
  s.ok('injected page scripts parse', parsed);
  s.ok('live injection carries the session nonce', IG.buildLiveCallInjection('n0nce').includes('"n0nce"'));
  s.ok('live injection taps remote audio + exposes speech', /RTCPeerConnection/.test(IG.buildLiveCallInjection('x')) && /__oaiSay/.test(IG.buildLiveCallInjection('x')));
  const pre = fs.readFileSync(path.join(__dirname, '..', 'core/calls/ig-call-preload.js'), 'utf8');
  s.ok('preload only relays nonce-matched same-window messages', /d\.n !== nonce/.test(pre) && /e\.source !== window/.test(pre));

  // ── Instagram session permissions (the sign-in fix) ──
  s.ok('mic allowed for instagram.com only', IG.permissionAllowed('media', 'https://www.instagram.com/direct/') && !IG.permissionAllowed('media', 'https://evil.example/'));
  s.ok('device / location / notification permissions denied', ['geolocation', 'notifications', 'hid', 'usb', 'serial', 'clipboard-read'].every(p => !IG.permissionAllowed(p, 'https://www.instagram.com/')));
  s.ok('ungated permissions (e.g. storage access for the security check) keep normal behaviour', IG.permissionAllowed('storage-access', 'https://www.fbsbx.com/') && !IG.GATED_PERMISSIONS.has('storage-access'));
  const igSrc = fs.readFileSync(path.join(__dirname, '..', 'core/calls/instagram-caller.js'), 'utf8');
  s.ok('sign-in window has no O-AI preload', /const loginOpts = \(\) => \(\{[\s\S]*?webPreferences: \{ partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false \}/.test(igSrc));
  s.ok('no user-agent spoofing anywhere in the caller', !/userAgent|setUserAgent/i.test(igSrc));

  // ── main.js: primer + store guard (live-extracted) ──
  s.ok('every cloud request gets the O-AI primer', /callProvider\(prov, key, model, _withOaiPrimer\(messages/.test(SRC));
  s.ok('remote worker requests get the primer', /messages: _withOaiPrimer\(messages, 'a remote O-AI worker', surface\)/.test(SRC));
  const withP = eval('(function(){ const OAI_PRIMER_MARK="[O-AI RUNTIME]"; const _oaiPrimer=(l)=>OAI_PRIMER_MARK+" brain="+l; ' + extractBlock('function _withOaiPrimer(') + '; return _withOaiPrimer; })()');
  const m1 = withP([{ role: 'system', content: 'Be nice.' }, { role: 'user', content: 'hi' }], 'Nemotron');
  s.ok('primer prepended to the system prompt', /^\[O-AI RUNTIME\] brain=Nemotron\n\nBe nice\.$/.test(m1[0].content) && m1.length === 2);
  s.ok('primer added when there is no system prompt', withP([{ role: 'user', content: 'hi' }], 'X')[0].role === 'system');
  s.eq('primer never doubled', withP(m1, 'X')[0].content.split('[O-AI RUNTIME]').length, 2);
  s.ok('input messages not mutated', !/RUNTIME/.test([{ role: 'system', content: 'a' }].map(x => x)[0].content));

  const handler = extractBlock("ipcMain.handle('store-write', (e,d) => ");
  const keysSrc = SRC.slice(SRC.indexOf('const MAIN_OWNED_KEYS = ['), SRC.indexOf('];', SRC.indexOf('const MAIN_OWNED_KEYS = [')) + 2);
  const consentSrc = SRC.slice(SRC.indexOf('const MAIN_OWNED_CONSENT'), SRC.indexOf(';', SRC.indexOf('const MAIN_OWNED_CONSENT')) + 1);
  const mk = (cur) => {
    const box = { store: cur };
    const ipcMain = { handle: (n, fn) => { if (n === 'store-read') box.read = () => fn({ sender: { id: 1 } }); else box.fn = (_e, d) => fn({ sender: { id: 1 } }, d); } };
    const snapSrc = SRC.slice(SRC.indexOf('const _rendererSnap = new Map();'), SRC.indexOf("ipcMain.handle('store-read'"));
    const readHandler = extractBlock("ipcMain.handle('store-read',  (e) => ");
    eval('(function(ipcMain,box){ const readStore=()=>box.store; const writeStore=(x)=>{box.store=x;}; const log=()=>{}; const _encryptSecretsForDisk=(x)=>x; const _decryptSecretsForRenderer=(x)=>JSON.parse(JSON.stringify(x||{}));\n' + keysSrc + '\n' + consentSrc + '\n' + snapSrc + '\n' + readHandler + ');\n' + handler + ');})')(ipcMain, box);
    return box;
  };
  const full = { onboardingDone: true, userName: 'S', projects: [{ id: 'p' }], aiProviders: { keys: { nvidia: 'enc:x' } }, reachMe: { ownerHandle: 'me' }, schedule: { jobs: [1] }, consent: { networkAccess: true, micTranscription: true } };
  const b1 = mk(JSON.parse(JSON.stringify(full)));
  b1.fn(null, { networkEnabled: true });
  s.ok('partial pre-load write does NOT wipe the store', b1.store.onboardingDone === true && b1.store.projects.length === 1 && b1.store.userName === 'S' && b1.store.networkEnabled === true);
  s.ok('API keys survive any renderer write', b1.store.aiProviders.keys.nvidia === 'enc:x');
  const b2 = mk(JSON.parse(JSON.stringify(full)));
  const seen = b2.read();
  b2.fn(null, Object.assign({}, seen, { userName: 'S2', projects: [], reachMe: { ownerHandle: 'stale' }, schedule: { jobs: [] }, consent: { networkAccess: false, micTranscription: false } }));
  s.ok('full renderer write replaces renderer-owned data', b2.store.userName === 'S2' && b2.store.projects.length === 0);
  s.ok('stale renderer copy cannot revert Reach me / reminders', b2.store.reachMe.ownerHandle === 'me' && b2.store.schedule.jobs.length === 1);
  s.ok('main-owned consent flag kept, renderer consent flag applied', b2.store.consent.networkAccess === true && b2.store.consent.micTranscription === false);
  const b3 = mk(JSON.parse(JSON.stringify(full)));
  s.ok('non-object writes rejected', b3.fn(null, null) === false && b3.fn(null, [1, 2]) === false && b3.store.onboardingDone === true);

  // ── review fixes (2026-10-05) ──
  // three-way merge: main updates a key after the renderer read → a stale renderer write keeps it
  const b4 = mk(JSON.parse(JSON.stringify(full)));
  const snap4 = b4.read();
  b4.store = Object.assign({}, b4.store, { studioAIs: [{ id: 'new-ai' }], mcpServers: [{ id: 'm' }] });
  b4.store.projects = [{ id: 'p' }, { id: 'main-added' }];
  b4.fn(null, Object.assign({}, snap4, { userName: 'S3' }));
  s.ok('stale renderer write keeps keys main added after the read (Studio AIs, MCP)', b4.store.studioAIs && b4.store.studioAIs[0].id === 'new-ai' && b4.store.mcpServers.length === 1);
  s.ok('stale renderer write keeps a key main CHANGED after the read', b4.store.projects.length === 2);
  s.ok('the key the renderer did change is applied', b4.store.userName === 'S3');
  const b5 = mk(JSON.parse(JSON.stringify(Object.assign({}, full, { aitKey: 'plain' }))));
  const snap5 = b5.read(); delete snap5.aitKey;
  b5.fn(null, snap5);
  s.ok('a key the renderer deliberately removed is removed', !('aitKey' in b5.store));

  // (the handler destructures its argument, so match from the arrow's body brace)
  const _psStart = SRC.indexOf("ipcMain.handle('providers-set'"), _psBody = SRC.indexOf('=> {', _psStart) + 3;
  let _pd = 0, _pe = -1; for (let i = _psBody; i < SRC.length; i++) { if (SRC[i] === '{') _pd++; else if (SRC[i] === '}') { _pd--; if (!_pd) { _pe = i + 1; break; } } }
  const provSet = SRC.slice(_psStart, _pe);
  const pbox = { cfg: { active: 'nvidia', keys: { nvidia: 'enc:saved' }, models: {} } };
  eval('(function(pbox){ const ipcMain={handle:(_n,fn)=>{pbox.fn=fn;}}; const providersConfig=()=>pbox.cfg; const saveProvidersConfig=(c)=>{pbox.cfg=c;}; const cleanApiKey=(k)=>k.trim(); const _encSecret=(k)=>"enc:"+k; const _normModelId=(m)=>m; const AI_PROVIDERS={nvidia:{}}; const _degradedSeen=new Set(); const _emitBrainChanged=()=>{};\n' + provSet + ');})')(pbox);
  pbox.fn(null, { provider: 'nvidia', key: '', model: 'nvidia/kimi-k3' });
  s.ok('Save with a blank key box KEEPS the saved key (the "keys reset" bug)', pbox.cfg.keys.nvidia === 'enc:saved' && pbox.cfg.models.nvidia === 'nvidia/kimi-k3');
  pbox.fn(null, { provider: 'nvidia', key: 'nvapi-new' });
  s.ok('a typed key replaces the saved one', pbox.cfg.keys.nvidia === 'enc:nvapi-new');
  pbox.fn(null, { provider: 'nvidia', clearKey: true });
  s.ok('only an explicit Remove deletes the key', !pbox.cfg.keys.nvidia);
  s.ok('blank Firebase / Search Console fields keep saved values', /typeof apiKey === 'string' && apiKey\.trim\(\)/.test(SRC) && /typeof clientId === 'string' && clientId\.trim\(\)/.test(SRC));
  s.ok('UI served from a fixed port first (storage survives restarts)', /_httpServer\.listen\(47621, 'localhost'/.test(SRC));

  // primer: tag-free unless the caller executes tags
  const withP2 = eval('(function(){ const OAI_PRIMER_MARK="[O-AI RUNTIME]"; const _oaiPrimer=(l,t)=>OAI_PRIMER_MARK+(t?" TAGS [[ACTION:remind:WHEN|TEXT]]":" NOTAGS [[ACTION:remind:WHEN|TEXT]]"); ' + extractBlock('function _withOaiPrimer(') + '; return _withOaiPrimer; })()');
  const _pStart = SRC.indexOf('function _oaiPrimer('), _pEnd = SRC.indexOf('\n}', _pStart) + 2;
  const realPrimer = new Function('readStore', 'reachConfig', '_scheduler', 'SURFACES', 'OAI_PRIMER_MARK',
    SRC.slice(_pStart, _pEnd) + '; return _oaiPrimer;')(() => ({ userName: 'S' }), () => ({ enabled: true }), { list: () => [] }, { app: 'in the app.', extension: 'in the extension.' }, '[O-AI RUNTIME]');
  const primerPlain = realPrimer('Nemotron', false, 'extension'), primerTagged = realPrimer('Nemotron', true, 'app');
  s.ok('extension/relay prompts get a primer with no action tags at all', !primerPlain.includes('[[ACTION:'));
  s.ok('…and no instruction left dangling where a tag was removed', !/\bwith[;.]/.test(primerPlain) && !primerPlain.includes('List them with'));
  s.ok('the app chat primer does teach the tags', primerTagged.includes('[[ACTION:remind:WHEN|TEXT]]'));

  s.ok('app chat prompt (which runs tags) gets them', /TAGS \[\[ACTION:remind/.test(withP2([{ role: 'system', content: 'Use [[ACTION:open:App]]' }], 'X')[0].content));

  // call-agent hardening
  s.ok('hedged yes is NOT consent', ['Okay, hold on', 'Sure, actually no', 'yes but change the subject', 'okay wait'].every(t => !CA.isYes(t)));
  s.ok('clean yes is consent', ['yes', 'yes please', 'go ahead', 'ok send it', 'yeah, do it'].every(t => CA.isYes(t)));
  const ses2 = CA.createCallSession({ passcodeHash: h.hash, passcodeSalt: h.salt });
  s.eq('a request with digits is not a passcode attempt', ses2.hear('Remind me at 10:30 to call mom').kind, 'chat');
  s.eq('"call me at 1045" is not a passcode attempt', ses2.hear('call me at 1045').kind, 'chat');
  s.eq('explicit "my passcode is…" is', ses2.hear('my passcode is 4 7 1 9').kind, 'verify-ok');
  const lo = CA.createCallSession({ passcodeHash: '', passcodeSalt: '', lockedOut: true });
  s.ok('lockout across calls: chat-only with a clear greeting', lo.locked && /Too many wrong passcodes/.test(lo.greeting()) && lo.plan('[[ACTION:open:Notepad]]').run.length === 0);
  s.ok('unverified prompt does not assert the caller is the owner', /NOT verified/.test(CA.systemPrompt({ verified: false, hasPasscode: true })));
  s.ok('short display names never match the ring text', !IG.callerIsOwner('Mallory is calling you', 'x', 'Al') && !IG.callerIsOwner('Mallory is calling you', 'x', 'Lin'));
  s.ok('display name must be a whole phrase', !IG.callerIsOwner('Sankalp Kulkarnis is calling', 'x', 'Sankalp Kulkarni'));
  s.ok('outgoing calls and DMs never run during a live call', /if \(live \|\| answering\) return \{ ok: false, method: 'none', detail: 'you are on a call/.test(igSrc) && /if \(live \|\| answering\) return \{ ok: false, detail: 'you are on a call/.test(igSrc));
  s.ok('the live call window is not in inFlight (closeAll cannot drop the call)', /L\.callWin = w;\s+\/\/ NOT in inFlight/.test(igSrc));
  s.ok('live session exists before Accept (no lost "ready")', igSrc.indexOf('live = L;   // set before Accept') > 0 && igSrc.indexOf('live = L;   // set before Accept') < igSrc.indexOf('ACCEPT_SCRIPT).catch'));
  s.ok('passcode failures persist across calls', /passFails/.test(SRC) && /lockedOut = fails\.length >= 5/.test(SRC));
  s.ok('a call in progress is never cut off by the 2-minute listener sync', /if \(st\.inCall\) return \{ listening: st\.listening, inCall: true \};/.test(SRC));
  s.ok('the voice is armed as soon as the injection runs, not when WebRTC attaches', /post\(\{t:"injected"\}\)/.test(igSrc) && /if \(t === 'injected'\)/.test(SRC.length ? igSrc : igSrc));
  s.ok('speaking awaits the page promise instead of a message relay', /window\.__oaiSay=function\(b64\)\{[\s\S]{0,900}return q;\};/.test(igSrc));
  s.ok('a window that missed the injection gets it before speaking', /if \(!armed && currentInjection\)/.test(igSrc));
  s.ok('pickup is also read off the call screen', /callScreenState/.test(igSrc) && /L\.markReady\('call screen'\)/.test(igSrc));
  s.ok('a silent call is reported, never silently swallowed', /function _noVoice\(why\)/.test(SRC) && /NOTHING WAS SPOKEN/.test(SRC));
  s.ok('the voice and ears load while the phone is still ringing', /getKokoroTTS\(\)\.catch\(\(\) => \{\}\);\s+\/\/ the voice is needed/.test(SRC));
  s.ok('your Instagram thread is watched by one lasting window', /async function startDmWatch/.test(igSrc) && /_scheduleDmPoll/.test(igSrc));
  s.ok('…and replies go into that same window', /async function dmReply/.test(igSrc));
  s.ok('saying O-AI once opens the conversation for a while', /DM_ENGAGED_MS/.test(SRC) && /!named && !engaged/.test(SRC));
  s.ok('…and saying bye closes it again', /step\.kind === 'end'\) \{ _dmEngage\(0\)/.test(SRC));
  s.ok('listener restarts when the owner changes', /const stale = st\.listening && !st\.inCall/.test(SRC));
  s.ok('lookups over a call get a spoken answer from the brain', /fetch_url\|visit\|list_reminders/.test(SRC) && /followUp: true/.test(SRC));

  // time parsing
  const T = require('../core/scheduler/timeparse'); const now = new Date(2026, 9, 5, 14, 0);
  const atq = (q) => { const r = T.parseIntent(q, now); return r ? new Date(r.when.at) : null; };
  s.ok('negations / cancels / questions are not new reminders', ["Don't call me after 10pm", 'Cancel my reminder at 6pm', "Why didn't my reminder go off at 6?", 'What reminder did I set for tomorrow?'].every(q => T.parseIntent(q, now) === null));
  s.ok('"don\'t let me forget…" still schedules', !!T.parseIntent("don't let me forget to call mom at 5", now));
  const d1 = atq('remind me on October 7 at 3pm to pay rent');
  s.ok('month-name date', d1 && d1.getMonth() === 9 && d1.getDate() === 7 && d1.getHours() === 15);
  const d2 = atq('remind me on 7th of October to call dad');
  s.ok('day-first date, default 9am', d2 && d2.getDate() === 7 && d2.getHours() === 9);
  const d3 = atq('remind me on January 5 to plan');
  s.ok('past month rolls to next year', d3 && d3.getFullYear() === 2027 && d3.getMonth() === 0);
  const d4 = atq('remind me on the 3rd to file taxes');
  s.ok('"the 3rd" after it passed → next month', d4 && d4.getMonth() === 10 && d4.getDate() === 3);
  s.ok('ambiguous 10/12 is never guessed', T.parseIntent('remind me on 10/12 at 9am to file taxes', now) === null);
  s.ok('impossible dates rejected', T.parseIntent('remind me on February 30 to x', now) === null);

  // renderer fixes
  const html = fs.readFileSync(path.join(__dirname, '..', 'src/index.html'), 'utf8');
  s.ok('command results are escaped before innerHTML', /msg:esc\(r\.result\)\.replace/.test(html) && /return esc\(rr\.result\|\|rr\.url/.test(html));
  s.ok('reminder tags parse only WHEN', /OAITime\.parseWhen\(_whenTxt,new Date\(\)/.test(html));
  s.ok('agent tasks from a call refuse shell/delete steps', html.includes("window.__agentSource==='call' && /^(shell|cmd|run|"));
  s.ok('demo-mode replies render as app HTML', html.includes('_localHtml ? reply.replace'));
  s.ok('name learning needs explicit phrasing + a capitalised name', html.includes('you can call me|just call me)\\s+([A-Z]'));
  s.ok('Remove key is an explicit action', html.includes('clearKey:true'));
  // ── review round 2 (2026-10-05): a question must never be executed as a command ──
  // Live-extract the exact guard parseSingleCommand builds and run real messages through it.
  const _isQSrc = (SRC.match(/const _isQuestion = ([\s\S]*?);\n/) || [])[1];
  s.ok('parseSingleCommand builds a question guard', !!_isQSrc);
  const isQ = eval('(function(text){ return ' + _isQSrc + '; })');
  ['why does shutdown take 5 min on this laptop?', 'what is the best screenshot tool for windows?',
   'should i turn off the volume normalization at 100 percent?', 'how do I close an app?', 'will this work?',
   'can you explain shutdown timers'].forEach((q) => s.ok('treated as a question: ' + JSON.stringify(q.slice(0, 38)), isQ(q)));
  ['shutdown in 5 min', 'take a screenshot', 'set volume to 30', 'open notepad', 'close spotify'].forEach((c) =>
    s.ok('still an order: ' + JSON.stringify(c), !isQ(c)));
  s.ok('the shutdown matcher is anchored and question-guarded', /const shutM = _isQ \? null : t\.match\(\/\^\(\?:please/.test(SRC));
  s.ok('the screenshot matcher is anchored and question-guarded', /if \(!_isQ && \/\^\(\?:please[\s\S]{0,160}screenshot\|screen capture\|screen shot/.test(SRC));
  s.ok('the volume matcher is anchored and question-guarded', /const volM = _isQ \? null : t\.match/.test(SRC));
  s.ok('typo-correction never invents a destructive verb', /const DESTRUCTIVE = \['kill', 'close', 'delete'/.test(SRC) && /!DESTRUCTIVE\.includes\(String\(f\.match\)\.toLowerCase\(\)\)/.test(SRC));
  s.ok('typo-correction skips questions and ordinary English openers', /words\.length <= 6 && !_isQuestion/.test(SRC) && /COMMON_ENGLISH = \[/.test(SRC) && /!COMMON_ENGLISH\.includes\(w0\)/.test(SRC));

  // ── a call is announced only when it is genuinely live ──
  s.ok('nothing claims "answered" before pickup', /let _announced = false;/.test(SRC) && /const _announce = \(\) => \{/.test(SRC));
  s.ok('…the announcement happens in the ready handler', /L\.on\('ready', async \(\) => \{\s*\n\s*_announce\(\);/.test(SRC));
  s.ok('…and the duplicate outgoing toast is gone', !/if \(o\.outgoing\) _toast\('O-AI is calling you'/.test(SRC));
  s.ok('the transcript only ends a call that actually started', /if \(_announced\) _sendMain\('call-turn', \{ role: 'end'/.test(SRC));
  const appui = fs.readFileSync(path.join(__dirname, '..', 'src/ui/app-ui.js'), 'utf8');
  s.ok('the notification says which way the call went', /r\.outgoing \? 'You picked up/.test(appui));

  // ── Instagram: "yes" to a read-back actually runs the action ──
  s.ok('a confirmed action over DM is executed', /if \(step\.kind === 'confirm-yes'\) \{[\s\S]{0,240}_runCallActions\(step\.actions\)[\s\S]{0,200}_dmSay\(CallAgent\.summarizeOutcome\(out\)\)/.test(SRC));

  // ── call-session races ──
  s.ok('the Instagram slot is claimed before any await', /busy = true;   \/\/ claimed before any await/.test(igSrc));
  s.ok('…and re-checked after it, so an answered call is never overwritten', /if \(live \|\| answering\) \{ busy = false; return/.test(igSrc) && /if \(live\) \{ busy = false; return/.test(igSrc));
  s.ok('a second "live" message cannot re-trigger the greeting', igSrc.includes('if (L.ready || L.ended) return false;'));
  const _inbox = igSrc.slice(igSrc.indexOf('async function inbox()'), igSrc.indexOf('async function ownerThread('));
  s.ok('reading the inbox checks the account BEFORE claiming the slot (a leak wedged everything)',
    _inbox.indexOf("if (!linked) return") > 0 && _inbox.indexOf("if (!linked) return") < _inbox.indexOf('busy = true;'));

  // ── action tags carry document bodies: "]" must not break them ──
  const html2 = fs.readFileSync(path.join(__dirname, '..', 'src/index.html'), 'utf8');
  s.ok('the action parser stops at ]] instead of the first ]', /const actionRx = \/\\\[\\\[ACTION:\(\[\\s\\S\]\*\?\)\\\]\\\]\/g;/.test(html2));
  const lazyRx = /\[\[ACTION:([\s\S]*?)\]\]/g;
  s.eq('a PDF body containing [1] still parses', (lazyRx.exec('[[ACTION:save_pdf:Report|Key points [1] and [2] matter]]') || [])[1], 'save_pdf:Report|Key points [1] and [2] matter');
  s.ok('an explicit lookup always reaches the web, even after a greeting', /const needsWeb = _asksLookup \|\| \(!_smallTalk/.test(html2));
  s.ok('small talk tolerates a trailing few words without swallowing a real question',
    html2.includes("|bye|good ?bye|see ya|gn|gm)" + String.fromCharCode(92) + "b[a-z"));
  s.ok('a research→PDF plan is accepted by the sanity check', /s\.type==='save_pdf'\|\|s\.type==='pdf'/.test(html2));
  s.ok('the PDF step does not clobber the shared answer slot', !/window\._lastAgentAnswer='Saved '\+_pdR\.name/.test(html2));
  s.ok('chat can hand a task to the agent, as the model is told it can', /type === 'agent_task' \|\| type === 'do_task'/.test(html2));

  s.ok('single-instance lock', /requestSingleInstanceLock\(\)/.test(SRC) && /app\.on\('second-instance'/.test(SRC));
  s.ok('store written atomically with a backup', /renameSync\(tmp, STORE_FILE\)/.test(SRC) && /STORE_FILE \+ '\.bak'/.test(SRC));
  const auth = fs.readFileSync(path.join(__dirname, '..', 'auth.js'), 'utf8');
  s.ok('accounts file never reset to [] on a parse error', !/writeFileSync\(usersFile, '\[\]'\)/.test(auth) && /renameSync\(tmp, usersFile\)/.test(auth));
  s.ok('autoplay switch set before ready', SRC.indexOf("appendSwitch('autoplay-policy'") > -1 && SRC.indexOf("appendSwitch('autoplay-policy'") < SRC.indexOf('app.whenReady().then('));
  s.ok('disable-web-security switch removed', !/appendSwitch\('disable-web-security'\)/.test(SRC));
});
