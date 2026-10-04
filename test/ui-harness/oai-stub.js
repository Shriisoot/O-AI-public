// ═══════════════════════════════════════════════════════════════════════
// UI HARNESS STUB — stands in for the Electron preload bridge (window.oai)
// so the REAL src/index.html renders in a normal browser for visual QA.
// Loaded by test/ui-harness/serve.js, injected before the app's inline
// script (the app captures `const OAI = window.oai` at script start).
// Never shipped: the real app gets window.oai from preload.js.
// Every unknown method resolves {ok:true}; subscriptions (on*) are no-ops
// except onChatToken, which the fake chatStream drives so streaming UI can
// be exercised end-to-end.
// ═══════════════════════════════════════════════════════════════════════
(function () {
  'use strict';
  var now = Date.now();
  var SAMPLE_REPLY = [
    "Here's a quick plan for your **launch checklist**:",
    '',
    '1. Freeze the release branch',
    '2. Run the full test suite — `node test/run-all.js`',
    '3. Tag and push',
    '',
    '```js',
    'const ok = await runAll();',
    "if (!ok) throw new Error('gate failed');",
    '```',
    '',
    'Want me to set a reminder for tomorrow at 9?'
  ].join('\n');

  var DATA = {
    onboardingDone: true,
    userName: 'Sankalp',
    consent: { micTranscription: true, pcControl: false, networkAccess: true },
    ttsKokoro: true,
    autoSpeak: true,
    projects: [
      { id: 'p1', name: 'Launch prep', messages: [
        { role: 'user', content: 'Help me plan the release' },
        { role: 'assistant', content: SAMPLE_REPLY }
      ] },
      { id: 'p2', name: 'Premiere Pro tips', messages: [] }
    ],
    agentNotes: [{ text: 'Prefers concise replies', t: now }, { text: 'Works on O-AI, an Electron app', t: now }],
    conversationHistory: [
      { role: 'user', text: 'what can you do', t: now - 60000 },
      { role: 'ai', text: 'I can act on your PC, talk, and build AIs.', t: now - 59000 }
    ],
    modules: [],
    reminders: [],
    activityProfile: { voiceTranscripts: [] }
  };
  try { var saved = localStorage.getItem('__oai_harness_store'); if (saved) DATA = JSON.parse(saved); } catch (_) {}

  var tokenListeners = [];
  function resolve(v) { return Promise.resolve(v); }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  var overrides = {
    // auth — skip the login screen
    getSavedSession: function () { return resolve('demo@oai.local'); },
    restoreSession: function () { return resolve({ email: 'demo@oai.local', isAdmin: true, tokens: -1 }); },
    getSession: function () { return resolve({ email: 'demo@oai.local', isAdmin: true, tokens: -1 }); },
    // store
    readStore: function () { return resolve(JSON.parse(JSON.stringify(DATA))); },
    writeStore: function (d) { try { DATA = d; localStorage.setItem('__oai_harness_store', JSON.stringify(d)); } catch (_) {} return resolve({ ok: true }); },
    getSystemInfo: function () { return resolve({ platform: 'win32', cpuModel: 'AMD Ryzen 9 7950X', cpuCores: 16, totalRAM: 64, freeRAM: 41, arch: 'x64' }); },
    pathInfo: function () { return resolve({ home: 'C:\\Users\\demo', temp: 'C:\\Temp' }); },
    // model / providers
    getModelStatus: function () { return resolve({ ok: true, loaded: true, loading: false, modelPath: 'E:/models/Qwen2.5-7B-Instruct-Q4_K_M.gguf', engineAvailable: true }); },
    engineStatus: function () { return resolve({ ok: true, available: true }); },
    checkEngine: function () { return resolve({ ok: true, available: true }); },
    getInstalledModels: function () { return resolve({ ok: true, models: [{ name: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf', size: 4.7e9, path: 'E:/models/Qwen2.5-7B-Instruct-Q4_K_M.gguf' }] }); },
    providersGet: function () {
      return resolve({ ok: true, active: 'local', has: {}, models: {}, providers: [
        { id: 'anthropic', label: 'Anthropic (Claude)', defaultModel: 'claude-sonnet-4-5' },
        { id: 'openai', label: 'OpenAI (GPT)', defaultModel: 'gpt-4o' },
        { id: 'nvidia', label: 'NVIDIA NIM', defaultModel: 'nvidia/nemotron-3-ultra-550b-a55b' }
      ] });
    },
    kokoroStatus: function () { return resolve({ ok: true, ready: false, loading: false }); },
    whisperStatus: function () { return resolve({ ok: true, ready: false, loading: false }); },
    // chat — canned markdown answer; chatStream also emits tokens
    chat: function () { return wait(500).then(function () { return { ok: true, content: SAMPLE_REPLY }; }); },
    chatStream: function (o) {
      var sid = o && o.streamId;
      var parts = SAMPLE_REPLY.match(/[\s\S]{1,6}/g) || [];
      var i = 0;
      return new Promise(function (res) {
        (function tick() {
          if (i >= parts.length) { res({ ok: true, content: SAMPLE_REPLY }); return; }
          var d = { streamId: sid, delta: parts[i++] };
          tokenListeners.forEach(function (cb) { try { cb(d); } catch (_) {} });
          setTimeout(tick, 18);
        })();
      });
    },
    onChatToken: function (cb) { tokenListeners.push(cb); return function () { tokenListeners = tokenListeners.filter(function (x) { return x !== cb; }); }; },
    // misc that render lists
    getScanData: function () { return resolve({ ok: true, totalFound: 412, apps: [] }); },
    studioList: function () { return resolve({ ok: true, items: [] }); },
    toolhubInstalled: function () { return resolve({ ok: true, tools: [] }); },
    cursorStatus: function () { return resolve({ ok: true, enabled: true, running: true }); },
    pcControlStatus: function () { return resolve({ ok: true, allowed: false }); },
    networkStatus: function () { return resolve({ ok: true, allowed: true }); },
    bridgeStatus: function () { return resolve({ ok: true, running: true, port: 7421, lastReqMsAgo: 4000 }); },
    // brain / reminders / reach — shapes mirror main.js
    brainStatus: function () { return resolve({ kind: 'cloud', provider: 'nvidia', providerLabel: 'NVIDIA NIM', model: 'nvidia/nemotron-3-ultra-550b-a55b', label: 'Nemotron 3 Ultra 550B', tier: 'frontier', highEnd: true, network: true }); },
    scheduleList: function () { return resolve({ ok: true, jobs: [
      { id: 'j1', kind: 'remind', text: 'Stand-up with the team', at: now + 25 * 60000, whenLabel: 'in 25 min', repeat: '' },
      { id: 'j2', kind: 'call', text: 'Leave for the airport', at: now + 5 * 3600000, whenLabel: 'today 6:30 PM', repeat: '' },
      { id: 'j3', kind: 'remind', text: 'Water the plants', at: now + 20 * 3600000, whenLabel: 'tomorrow 9:00 AM', repeat: 'every day' }
    ] }); },
    scheduleAdd: function (o) { return resolve({ ok: true, job: { id: 'j' + Date.now(), kind: o.kind, text: o.text, at: o.at, whenLabel: new Date(o.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), repeat: '' } }); },
    reachGet: function () { return resolve({ ok: true, enabled: false, ownerHandle: '', quietStart: '23:00', quietEnd: '07:00', awayCall: true, awayMinutes: 10, linked: false, eligible: true, brainLabel: 'Nemotron 3 Ultra 550B', lastCall: null }); },
    onChatReasoning: function (cb) { return function () {}; }
  };

  var calls = [];
  window.__oaiHarnessCalls = calls;           // inspect from devtools: which bridge methods the UI hit
  window.oai = new Proxy({}, {
    get: function (_t, name) {
      if (typeof name !== 'string') return undefined;
      // Not a thenable / serialisable — otherwise `await window.oai` or JSON.stringify would hang or recurse.
      if (name === 'then' || name === 'toJSON' || name === 'constructor') return undefined;
      if (Object.prototype.hasOwnProperty.call(overrides, name)) {
        return function () { calls.push(name); return overrides[name].apply(null, arguments); };
      }
      if (/^on[A-Z]/.test(name)) return function () { calls.push(name); return function () {}; };
      if (/^(minimize|maximize|close|send|show|set|track)/.test(name)) return function () { calls.push(name); };
      return function () { calls.push(name); return resolve({ ok: true }); };
    }
  });
  window.__OAI_HARNESS__ = true;
})();
