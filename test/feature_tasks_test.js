// ════════════════════════════════════════════════════════════════════
// O-AI Feature-Task Test Harness (Vol 19 Ch6/Ch13)
// ════════════════════════════════════════════════════════════════════
// We cannot drive the Electron GUI + local LLM from CI, so this harness
// EXTRACTS THE REAL renderer logic from src/index.html (not a copy) and
// runs an ACTUAL task through every user-facing feature route:
//   • conversational vs action routing   (isConversationalTask)
//   • hallucination / sanity guard        (_planSane)
//   • URL / site resolution               (_resolveAgentUrl)
//   • Windows path expansion              (expandAgentPath)
//   • honest completion verdict           (summariseAgentOutcome)
//
// Because the functions are eval'd live from source, this suite fails the
// instant any of those behaviours regress. Each `ok(...)` is one feature
// exercised with a concrete task the user would actually type.
// ════════════════════════════════════════════════════════════════════
'use strict';
const fs = require('fs');
const path = require('path');
const { createSuite } = require('./framework');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');

// The agent paths reference DATA._userHome — stub a deterministic home.
global.DATA = { _userHome: 'C:/Users/Test' };

// ── Live extraction: walk braces from `function NAME(` to its close ──────
function extractFn(name) {
  const start = SRC.indexOf('function ' + name + '(');
  if (start === -1) throw new Error(name + ' not found in source!');
  let i = SRC.indexOf('{', start), depth = 0, end = -1;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  // eslint-disable-next-line no-eval
  return eval('(' + SRC.slice(start, end) + ')');
}

const isConversationalTask   = extractFn('isConversationalTask');
const summariseAgentOutcome  = extractFn('summariseAgentOutcome');
const expandAgentPath        = extractFn('expandAgentPath');

// _planSane calls isVagueValue, which needs the _VAGUE_RX regex — under 'use strict'
// eval declarations don't leak to scope, so (like _resolveAgentUrl below) bundle all
// three into ONE eval and return _planSane as the trailing expression.
const _planSane = (function () {
  const vagueRxLine = SRC.split('\n').find(l => /^\s*var _VAGUE_RX\s*=/.test(l));
  if (!vagueRxLine) throw new Error('_VAGUE_RX not found in source!');
  const isVagueSrc = (function () {
    const start = SRC.indexOf('function isVagueValue(');
    let i = SRC.indexOf('{', start), depth = 0, end = -1;
    for (; i < SRC.length; i++) { if (SRC[i] === '{') depth++; else if (SRC[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } } }
    return SRC.slice(start, end);
  })();
  const start = SRC.indexOf('function _planSane(');
  let i = SRC.indexOf('{', start), depth = 0, end = -1;
  for (; i < SRC.length; i++) { if (SRC[i] === '{') depth++; else if (SRC[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } } }
  const planSaneSrc = SRC.slice(start, end);
  // eslint-disable-next-line no-eval
  return eval(vagueRxLine + '\n' + isVagueSrc + '\n' + planSaneSrc + '\n;_planSane');
})();

// _resolveAgentUrl needs _AGENT_SITES + _looksLikeDomain + _isPlaceholderUrl.
// Eval the whole block and return the function as the trailing expression so
// it works under 'use strict' (where eval declarations don't leak to scope).
const _resolveAgentUrl = (function () {
  const a = SRC.indexOf('var _AGENT_SITES=');
  const z = SRC.indexOf('// ── Honest completion verdict');
  // eslint-disable-next-line no-eval
  return eval(SRC.slice(a, z) + '\n;_resolveAgentUrl');
})();

// small helpers
const plan = (...steps) => ({ steps });

createSuite('feature-tasks').run(async (t) => {

  // ══ FEATURE 1: Conversational vs Action routing ════════════════════
  // Questions / small talk MUST go to Q&A (true); computer actions MUST go
  // to the planner (false). This is the fix for "could not turn into a plan".
  const QNA = [
    'who is albert einstein',
    'what is the best antivirus for windows?',
    'why is the sky blue',
    'how does https encryption work',
    'explain how neural networks learn',
    'define recursion',
    'recommend a good budget laptop',
    'tell me about yourself',
    'what can you do',
    'hi', 'hello', 'hey', 'how are you', "what's up",
    'how does python handle memory',
    'what is my optimum mouse sensitivity',
  ];
  QNA.forEach(q => t.ok('Q&A route: "' + q + '"', isConversationalTask(q) === true));

  const ACTIONS = [
    'open chrome',
    'take a screenshot',
    'send an email to john@example.com',
    'create a file report.txt on my desktop',
    'play despacito on youtube',
    'analyse my browser history',
    'delete the file old.txt',
    'search for cats and click wikipedia',
    'install python',
    'how to install python',      // "how to install" = action, not Q&A
    'how do i install node',      // ditto
    'shutdown the pc',
    'set volume to 50',
    'type hello world in notepad',
  ];
  ACTIONS.forEach(a => t.ok('Action route: "' + a + '"', isConversationalTask(a) === false));

  // The classic tricky pair must split correctly.
  t.ok('tricky: "how does python work" is Q&A',   isConversationalTask('how does python work') === true);
  t.ok('tricky: "how to install python" is action', isConversationalTask('how to install python') === false);

  // ══ FEATURE 2: Hallucination / sanity guard (_planSane) ════════════
  // #1 local-LLM failure: injecting a YouTube/"fun video" step for unrelated tasks.
  t.ok('reject: play_youtube injected into "summarise the news article"',
    _planSane(plan({ type: 'play_youtube', query: 'fun video' }), 'summarise the news article') === false);
  t.ok('reject: youtube open_url for "write me a report"',
    _planSane(plan({ type: 'open_url', url: 'https://youtube.com/watch?v=x' }), 'write me a report') === false);
  t.ok('accept: play_youtube for a real "play X on youtube" task',
    _planSane(plan({ type: 'play_youtube', query: 'despacito' }), 'play despacito on youtube') === true);

  // Placeholder-URL guard ("visit something" bug).
  t.ok('reject: open_url to placeholder "something"',
    _planSane(plan({ type: 'open_url', url: 'something' }), 'open a website for me') === false);
  t.ok('reject: navigate_to placeholder "the website"',
    _planSane(plan({ type: 'navigate_to', url: 'the website' }), 'go to the website') === false);
  t.ok('accept: open_url to a real domain',
    _planSane(plan({ type: 'open_url', url: 'https://github.com' }), 'open github') === true);

  // Empty / useless plans.
  t.ok('reject: null plan', _planSane(null, 'do something') === false);
  t.ok('reject: empty steps', _planSane(plan(), 'do something') === false);
  t.ok('reject: complete-only plan', _planSane(plan({ type: 'complete' }), 'do something') === false);

  // Browser-history tasks must analyse history, never wander to the web.
  t.ok('reject: web_search for a browser-history task',
    _planSane(plan({ type: 'web_search', query: 'cats' }), 'analyse my browsing history') === false);
  t.ok('accept: analyse_browser_history step for a browser-history task',
    _planSane(plan({ type: 'analyse_browser_history' }), 'analyse my browsing history') === true);

  // Website-reading tasks must actually touch the named domain.
  t.ok('reject: plan ignores the website the user named',
    _planSane(plan({ type: 'open', app: 'chrome' }), 'read wikipedia.org and tell me about it') === false);
  t.ok('accept: read_website for a "read X.com" task',
    _planSane(plan({ type: 'read_website', url: 'wikipedia.org' }), 'read wikipedia.org and tell me about it') === true);

  // File tasks must actually create/write the file.
  t.ok('reject: multi-step file task with no file step',
    _planSane(plan({ type: 'open_url', url: 'https://x.com' }, { type: 'wait' }), 'save my notes to a txt file on desktop') === false);
  t.ok('accept: create_file for a file task',
    _planSane(plan({ type: 'create_file', path: '%DESKTOP%/notes.txt', content: 'hi' }), 'save my notes to a txt file on desktop') === true);

  // ══ FEATURE 3: URL / site resolution (_resolveAgentUrl) ════════════
  t.eq('resolve: youtube keyword',       _resolveAgentUrl('youtube'), 'https://www.youtube.com');
  t.eq('resolve: gmail keyword',         _resolveAgentUrl('gmail'), 'https://mail.google.com/mail/u/0/');
  t.eq('resolve: bare domain github.com', _resolveAgentUrl('github.com'), 'https://github.com');
  t.eq('resolve: full url untouched',    _resolveAgentUrl('https://x.com/foo'), 'https://x.com/foo');
  t.eq('resolve: www domain',            _resolveAgentUrl('www.example.org'), 'https://www.example.org');
  t.eq('resolve: "youtube tab" strips suffix', _resolveAgentUrl('youtube tab'), 'https://www.youtube.com');
  t.eq('resolve: empty → empty',         _resolveAgentUrl(''), '');
  t.ok('resolve: placeholder "the website" → search, not literal',
    /google\.com\/search\?q=/.test(_resolveAgentUrl('the website')));
  t.ok('resolve: unknown phrase → web search',
    /google\.com\/search\?q=/.test(_resolveAgentUrl('best pizza near me')));

  // ══ FEATURE 4: Windows path expansion (expandAgentPath) ════════════
  t.eq('path: %USERPROFILE%', expandAgentPath('%USERPROFILE%/Desktop/a.txt'), 'C:/Users/Test/Desktop/a.txt');
  t.eq('path: %DESKTOP%',     expandAgentPath('%DESKTOP%/x'), 'C:/Users/Test/Desktop/x');
  t.eq('path: %DOCUMENTS% + backslash normalise', expandAgentPath('%DOCUMENTS%\\y\\z'), 'C:/Users/Test/Documents/y/z');
  t.eq('path: %USERNAME%',    expandAgentPath('%USERNAME%'), 'Test');
  t.eq('path: %TEMP%',        expandAgentPath('%TEMP%/z'), 'C:/Windows/Temp/z');

  // ══ FEATURE 5: Honest completion verdict (summariseAgentOutcome) ═══
  // The anti-"says done but isn't" guarantee.
  const allOk = summariseAgentOutcome([{ type: 'open', ok: true }, { type: 'type', ok: true }], 'open notepad and type', '2.0');
  t.ok('verdict: all steps ok → level ok + Complete!', allOk.level === 'ok' && allOk.progress === 'Complete!');

  const allFail = summariseAgentOutcome([{ type: 'open', ok: false, desc: 'open app' }], 'open app', '1.0');
  t.ok('verdict: every step failed → level err (never claims success)', allFail.level === 'err');
  t.ok('verdict: failure never says "all done"', !/all done|completed/i.test(allFail.speak));

  const partial = summariseAgentOutcome([{ type: 'open', ok: true }, { type: 'type', ok: false, desc: 'type text' }], 'open + type', '1.5');
  t.ok('verdict: partial success → level warn', partial.level === 'warn');

  const cosmetic = summariseAgentOutcome([{ type: 'complete', ok: true }, { type: 'speak', ok: true }], 'chat', '0.5');
  t.ok('verdict: cosmetic-only plan → ok/Done', cosmetic.level === 'ok');

  // Critical: a "complete" step must NOT mask a failed real step (false-success).
  const masked = summariseAgentOutcome([{ type: 'complete', ok: true }, { type: 'create_file', ok: false, desc: 'create file' }], 'make a file', '1.0');
  t.ok('verdict: cosmetic complete does NOT mask a failed real step', masked.level === 'err');
});
