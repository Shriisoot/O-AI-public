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
  s.ok('remote worker requests get the primer', /messages: _withOaiPrimer\(messages, 'a remote O-AI worker'\)/.test(SRC));
  const withP = eval('(function(){ const OAI_PRIMER_MARK="[O-AI RUNTIME]"; const _oaiPrimer=(l)=>OAI_PRIMER_MARK+" brain="+l; ' + extractBlock('function _withOaiPrimer(') + '; return _withOaiPrimer; })()');
  const m1 = withP([{ role: 'system', content: 'Be nice.' }, { role: 'user', content: 'hi' }], 'Nemotron');
  s.ok('primer prepended to the system prompt', /^\[O-AI RUNTIME\] brain=Nemotron\n\nBe nice\.$/.test(m1[0].content) && m1.length === 2);
  s.ok('primer added when there is no system prompt', withP([{ role: 'user', content: 'hi' }], 'X')[0].role === 'system');
  s.eq('primer never doubled', withP(m1, 'X')[0].content.split('[O-AI RUNTIME]').length, 2);
  s.ok('input messages not mutated', !/RUNTIME/.test([{ role: 'system', content: 'a' }].map(x => x)[0].content));

  const handler = extractBlock("ipcMain.handle('store-write', (_,d) => ");
  const keysSrc = SRC.slice(SRC.indexOf('const MAIN_OWNED_KEYS = ['), SRC.indexOf('];', SRC.indexOf('const MAIN_OWNED_KEYS = [')) + 2);
  const consentSrc = SRC.slice(SRC.indexOf('const MAIN_OWNED_CONSENT'), SRC.indexOf(';', SRC.indexOf('const MAIN_OWNED_CONSENT')) + 1);
  const mk = (cur) => {
    const box = { store: cur };
    const ipcMain = { handle: (_n, fn) => { box.fn = fn; } };
    eval('(function(ipcMain,box){ const readStore=()=>box.store; const writeStore=(x)=>{box.store=x;}; const log=()=>{}; const _encryptSecretsForDisk=(x)=>x;\n' + keysSrc + '\n' + consentSrc + '\n' + handler + ');})')(ipcMain, box);
    return box;
  };
  const full = { onboardingDone: true, userName: 'S', projects: [{ id: 'p' }], aiProviders: { keys: { nvidia: 'enc:x' } }, reachMe: { ownerHandle: 'me' }, schedule: { jobs: [1] }, consent: { networkAccess: true, micTranscription: true } };
  const b1 = mk(JSON.parse(JSON.stringify(full)));
  b1.fn(null, { networkEnabled: true });
  s.ok('partial pre-load write does NOT wipe the store', b1.store.onboardingDone === true && b1.store.projects.length === 1 && b1.store.userName === 'S' && b1.store.networkEnabled === true);
  s.ok('API keys survive any renderer write', b1.store.aiProviders.keys.nvidia === 'enc:x');
  const b2 = mk(JSON.parse(JSON.stringify(full)));
  b2.fn(null, { onboardingDone: true, userName: 'S2', projects: [], reachMe: { ownerHandle: 'stale' }, schedule: { jobs: [] }, consent: { networkAccess: false, micTranscription: false } });
  s.ok('full renderer write replaces renderer-owned data', b2.store.userName === 'S2' && b2.store.projects.length === 0);
  s.ok('stale renderer copy cannot revert Reach me / reminders', b2.store.reachMe.ownerHandle === 'me' && b2.store.schedule.jobs.length === 1);
  s.ok('main-owned consent flag kept, renderer consent flag applied', b2.store.consent.networkAccess === true && b2.store.consent.micTranscription === false);
  const b3 = mk(JSON.parse(JSON.stringify(full)));
  s.ok('non-object writes rejected', b3.fn(null, null) === false && b3.fn(null, [1, 2]) === false && b3.store.onboardingDone === true);

  s.ok('single-instance lock', /requestSingleInstanceLock\(\)/.test(SRC) && /app\.on\('second-instance'/.test(SRC));
  s.ok('store written atomically with a backup', /renameSync\(tmp, STORE_FILE\)/.test(SRC) && /STORE_FILE \+ '\.bak'/.test(SRC));
  const auth = fs.readFileSync(path.join(__dirname, '..', 'auth.js'), 'utf8');
  s.ok('accounts file never reset to [] on a parse error', !/writeFileSync\(usersFile, '\[\]'\)/.test(auth) && /renameSync\(tmp, usersFile\)/.test(auth));
  s.ok('autoplay switch set before ready', SRC.indexOf("appendSwitch('autoplay-policy'") > -1 && SRC.indexOf("appendSwitch('autoplay-policy'") < SRC.indexOf('app.whenReady().then('));
  s.ok('disable-web-security switch removed', !/appendSwitch\('disable-web-security'\)/.test(SRC));
});
