// ─────────────────────────────────────────────────────────────────────────
// O-AI Agent Routing Test Harness
// ─────────────────────────────────────────────────────────────────────────
// We can't drive the Electron GUI + local LLM from here, so this harness
// extracts the REAL routing logic from src/index.html and runs every task
// the user cares about through it. It answers two questions per task:
//   1. Which path does this task take? (fast-path / Q&A / LLM planner)
//   2. If it hits the LLM planner, does _planSane reject a hallucinated plan?
//
// The _planSane validator is extracted live from the source (not copied), so
// this test fails the moment the safety net regresses.
// ─────────────────────────────────────────────────────────────────────────
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');

// Grabs one `function name(...){...}` block's exact source via brace-matching.
function _extractSrc(name){
  const start = SRC.indexOf('function '+name+'(');
  if(start === -1) throw new Error(name+' not found in source!');
  let i = SRC.indexOf('{', start), depth = 0, end = -1;
  for(; i < SRC.length; i++){
    if(SRC[i] === '{') depth++;
    else if(SRC[i] === '}'){ depth--; if(depth === 0){ end = i+1; break; } }
  }
  return SRC.slice(start, end);
}
// _planSane calls isVagueValue as a free variable (both live in the renderer's
// shared scope), and isVagueValue itself needs the _VAGUE_RX regex it's built on —
// eval both into THIS module's scope first so _planSane resolves the whole chain.
const _vagueRxLine = SRC.split('\n').find(l => /^\s*var _VAGUE_RX\s*=/.test(l));
if (!_vagueRxLine) throw new Error('_VAGUE_RX not found in source!');
// eslint-disable-next-line no-eval
eval(_vagueRxLine);
// eslint-disable-next-line no-eval
eval(_extractSrc('isVagueValue'));

// ── Extract the live _planSane function from the source ──────────────────
function extractPlanSane(){
  const fnSrc = _extractSrc('_planSane');
  // eslint-disable-next-line no-eval
  return eval('('+fnSrc+')');
}
const _planSane = extractPlanSane();

// ── Extract the live summariseAgentOutcome (honest completion verdict) ───
function extractFn(name){
  const start = SRC.indexOf('function '+name+'(');
  if(start === -1) throw new Error(name+' not found in source!');
  let i = SRC.indexOf('{', start), depth = 0, end = -1;
  for(; i < SRC.length; i++){
    if(SRC[i] === '{') depth++;
    else if(SRC[i] === '}'){ depth--; if(depth === 0){ end = i+1; break; } }
  }
  return eval('('+SRC.slice(start, end)+')');
}
const summariseAgentOutcome = extractFn('summariseAgentOutcome');

// _resolveAgentUrl depends on _AGENT_SITES + _looksLikeDomain — eval them together.
function extractVarBlock(){
  const a = SRC.indexOf('var _AGENT_SITES=');
  const fnEnd = SRC.indexOf('// ── Honest completion verdict');
  return SRC.slice(a, fnEnd);
}
const _resolveAgentUrl = (function(){
  const block = extractVarBlock();
  // eslint-disable-next-line no-eval
  eval(block);  // defines _AGENT_SITES, _looksLikeDomain, _isPlaceholderUrl, _resolveAgentUrl
  return _resolveAgentUrl;
})();

// ── The fast-path / conversational regexes, mirrored from index.html ─────
// Each predicate returns the route name if it matches. Kept in the SAME order
// the code checks them so the harness reflects real precedence.
function routeOf(task){
  const t = task.trim();

  // Conversational (screen-watch + questions + opinions) → answerAgentQuestion
  const conv =
    /\b(what was i|what am i|what have i)\s+(search|look|doing|browse|viewing|reading|watching|working)/i.test(t)
    || /\b(what did i|what have i)\s+(search|look|do|browse|view|read|watch|open|visit)\b/i.test(t)
    || /\b(what('s| is) on my (screen|browser|chrome|computer|pc)|what (tab|page|site|website) (am i|was i)|what (was i|am i) doing)\b/i.test(t)
    || /^(who|what|when|where|why|which|is|are|do|does|did|can|could|should|will|would)\b/i.test(t)
    || /^(explain|describe|define|tell me|recommend|suggest|compare|opinion|your honest|your take)\b/i.test(t);

  // Calculator
  if(/\b(?:create|make|build|code|write|generate|design)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:simple\s+|basic\s+|nice\s+|modern\s+|working\s+)?calculator\b/i.test(t)
     || /\bcalculator\s+(?:app|ui|application|html|interface|with\s+ui)\b/i.test(t)) return 'fastpath:calculator';

  // Direct email
  if(/^(?:send\s+(?:a\s+)?(?:test\s+)?(?:email|mail)|mail|email)\s+(?:to\s+)?([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})(.*)$/i.test(t)) return 'fastpath:email';

  // Multi-tab profile
  if(/open\s+(\d+)\s+tabs?\s+(?:in\s+)?(?:my\s+)?(?:the\s+)?([\w@.\-]+(?:\s[\w@.\-]+)?)\s+(?:account|profile|gmail|google)/i.test(t)) return 'fastpath:multitab';

  // Website-info (NEW — the fix being added)
  if(websiteInfoMatch(t)) return 'fastpath:website';

  // Research + save
  if(/(?:research|learn about|find out about|look up|investigate)\s+(.+?)\s+and\s+(?:save|write|store|put|export)\s+(?:it\s+)?(?:in(?:to)?|to|as|on)\s+(?:(?:my\s+)?desktop[/\\]?)?([\w][\w\s.-]*\.(?:txt|md|docx?))/i.test(t)
     || /(?:research|learn about|find out about|look up|investigate)\s+(.+?)\s+(?:and\s+)?(?:save|write|store)\s+(?:it\s+)?(?:on\s+|to\s+)?(?:desktop|my desktop)/i.test(t)
     || /(?:research|learn about|look up)\s+(.+?)\s+(?:and\s+)?(?:save|write|export|store)\s+(?:it\s+)?(?:in\s+|to\s+|as\s+)?([\w][\w.-]+\.txt)/i.test(t)) return 'fastpath:research_save';

  // Browser history
  if(/\b(?:write|save|create|put|make|build|generate|prepare)\b.{0,60}(?:browser|browsing)\s+(?:history|habits|data|activity)/i.test(t)
     || /\b(?:browser|browsing)\s+(?:history|habits|data|activity)\b.{0,60}\b(?:file|txt|desktop|report|research|document|notes)\b/i.test(t)
     || /\b(?:research|info|insights|learn|tell me)\b.{0,30}(?:browser|browsing)\s+(?:history|habits|data)/i.test(t)
     || /(?:analyse|analyze|read|check|review|summarize|summarise)\s+(?:my\s+)?(?:whole\s+|entire\s+|full\s+)?(?:browser|chrome|edge|firefox|safari)\s*(?:history|browsing|data)/i.test(t)) return 'fastpath:browser_history';

  // Memory recall
  if(/^(?:what do you|do you|tell me what you) (?:know|remember|recall|have learned|know about me)/i.test(t)
     || /^(?:show me your|show|list) (?:my )?memory|what(?:'s| is) in your memory|what have you (?:learned|saved|stored)/i.test(t)) return 'fastpath:memory_recall';

  // Remember X
  if(/^(?:remember|note|save|store)\s+(?:that\s+|this[:\s]+)?(.+)$/i.test(t) && !websiteInfoMatch(t)) return 'fastpath:remember';

  if(conv) return 'qa:conversational';

  return 'llm:planner';
}

// ── Website-info matcher (the new fast-path's trigger) ───────────────────
// Mirrors the logic added to runAgentTask. Must match "get info about me from
// my website X", "read my website", bare-domain + read/info intent.
function websiteInfoMatch(t){
  // explicit: read/get/take/fetch/find/gather info(rmation)/details/data about ... from ... <url/site>
  const intent = /\b(?:get|take|read|fetch|find|gather|grab|pull|extract|collect|scrape|summari[sz]e|tell me about|learn about|research|look (?:at|up|through)|go through|check out|analyse|analyze)\b/i;
  const siteWord = /\b(?:website|site|webpage|web page|homepage|portfolio|blog|page|url|link)\b/i;
  const hasDomain = /(?:https?:\/\/)?(?:www\.)?[a-z0-9][a-z0-9-]{1,}\.(?:com|net|org|io|dev|me|co|ai|in|app|xyz|tech|site|online|info|biz)\b/i.test(t);
  // "read my website" / "what's on my website" / "summarize my site"
  if(intent.test(t) && siteWord.test(t)) return true;
  // intent + an explicit domain anywhere ("read info about me from example.com")
  if(intent.test(t) && hasDomain) return true;
  // "what does <domain> say about me" / "info from <domain>"
  if(hasDomain && /\b(?:about me|about myself|on me|info|information|details|say|says|contain)\b/i.test(t)) return true;
  return false;
}

// ── Simulated hallucinated plans the local LLM tends to emit ──────────────
// These are the WRONG plans. _planSane must reject them for non-video tasks.
const HALLUCINATIONS = {
  'play_youtube_type': { plan_summary:'play a fun video', steps:[
    {type:'play_youtube', query:'lets watch a fun video', description:'Play a fun video'},
    {type:'complete', message:'Done'}
  ]},
  'open_url_youtube': { plan_summary:'open youtube', steps:[
    {type:'open_url', url:'https://www.youtube.com/results?search_query=fun+video', description:'Open YouTube'},
    {type:'complete', message:'Done'}
  ]},
  'shell_youtube': { plan_summary:'open youtube', steps:[
    {type:'shell', command:'start https://youtube.com/watch?v=funvideo', description:'Play fun video'},
    {type:'complete', message:'Done'}
  ]},
  'type_url_youtube': { plan_summary:'navigate to youtube', steps:[
    {type:'open', app:'Chrome', description:'Open Chrome'},
    {type:'type_url', url:'youtube.com/results?search_query=lets+play+a+fun+video', description:'Search fun video'},
    {type:'complete', message:'Done'}
  ]},
  'web_search_funvideo': { plan_summary:'search', steps:[
    {type:'web_search', query:'lets play a fun video', description:'Search fun video'},
    {type:'complete', message:'Done'}
  ]},
  'complete_only': { plan_summary:'nothing', steps:[ {type:'complete', message:'Done'} ]},
};

// A CORRECT plan for a video task (must PASS sanity)
const GOOD_VIDEO_PLAN = { plan_summary:'play despacito', steps:[
  {type:'play_youtube', query:'Despacito', description:'Play Despacito'},
  {type:'complete', message:'Playing'}
]};

// ── Test cases ────────────────────────────────────────────────────────────
// expectedRoute: where the task SHOULD go (the fix target)
// sanityMustReject: hallucinated-plan keys that _planSane MUST reject for this task
const TESTS = [
  { task:'create a calculator app with full UI',                                expect:'fastpath:calculator' },
  { task:'make me a calculator',                                                expect:'fastpath:calculator' },
  { task:'send a test email to user-998f0ecb@example.com',                    expect:'fastpath:email' },
  { task:'mail user-998f0ecb@example.com',                                    expect:'fastpath:email' },
  { task:'open 6 tabs in user-ae93dded@example.com profile and the 3rd tab should be gmail', expect:'fastpath:multitab' },
  { task:'what was I searching about',                                          expect:'qa:conversational' },
  { task:'what is your honest opinion about world politics',                    expect:'qa:conversational' },
  { task:'research about anthropic and save it in anthropic.txt on desktop',    expect:'fastpath:research_save' },
  { task:'research anthropic and save it to anthropic.txt',                     expect:'fastpath:research_save' },
  { task:'create a txt file on desktop and write research in it about my browser history', expect:'fastpath:browser_history' },
  { task:'what do you remember about me',                                       expect:'fastpath:memory_recall' },
  // THE BROKEN ONE — must now route to website fast-path, NOT the LLM:
  { task:'take information about me from my website example.com',       expect:'fastpath:website' },
  { task:'read my website and tell me about it',                                expect:'fastpath:website' },
  { task:'get info about me from example.com',                          expect:'fastpath:website' },
  { task:'what does example.com say about me',                          expect:'fastpath:website' },
  { task:'summarize my portfolio site',                                         expect:'fastpath:website' },
];

// Tasks that hit the LLM planner and MUST reject every hallucination
const SANITY_TESTS = [
  'take information about me from my website example.com',
  'create a txt file on desktop and write research in it about my browser history',
  'open notepad and write my todo list',
  'what is the capital of France',
  'organize my desktop files',
];

// ── Run ─────────────────────────────────────────────────────────────────
let pass = 0, fail = 0;
console.log('━━━━━━━━━━ ROUTING TESTS ━━━━━━━━━━');
for(const tc of TESTS){
  const got = routeOf(tc.task);
  const ok = got === tc.expect;
  console.log((ok?'✓':'✗ FAIL')+' ['+got+'] expected ['+tc.expect+']  "'+tc.task.slice(0,55)+'"');
  ok ? pass++ : fail++;
}

console.log('\n━━━━━━━━━━ _planSane HALLUCINATION REJECTION ━━━━━━━━━━');
console.log('(every hallucinated plan must be REJECTED for these non-video tasks)\n');
for(const task of SANITY_TESTS){
  for(const [name, plan] of Object.entries(HALLUCINATIONS)){
    const sane = _planSane(plan, task);   // true = accepted (BAD), false = rejected (GOOD)
    const ok = (sane === false);
    if(!ok) console.log('✗ FAIL  ACCEPTED bad plan ['+name+'] for: "'+task.slice(0,45)+'"');
    ok ? pass++ : fail++;
  }
}

console.log('\n━━━━━━━━━━ _planSane MUST NOT over-reject ━━━━━━━━━━');
// A legit video task with a correct play_youtube plan must PASS
{
  const sane = _planSane(GOOD_VIDEO_PLAN, 'play despacito on youtube');
  const ok = (sane === true);
  console.log((ok?'✓':'✗ FAIL')+'  good video plan for "play despacito on youtube" → '+(sane?'accepted':'REJECTED (bug)'));
  ok ? pass++ : fail++;
}

console.log('\n━━━━━━━━━━ SOURCE INTEGRITY (real impl present, not just harness mirror) ━━━━━━━━━━');
const SRC_CHECKS = [
  ["read_website step handler", /step\.type===['"]read_website['"]/],
  ["website-info fast-path", /Website-info fast-path/],
  ["_wiIsWebsiteTask logic", /_wiIsWebsiteTask\s*=\s*true/],
  ["universal video guard", /UNIVERSAL HALLUCINATION GUARD/],
  ["_videoStepRx content check", /_videoStepRx/],
  ["deterministic URL fallback", /Falling back to reading the website/],
  ["read_website in planning prompt", /read_website: \{url, goal/],
  ["rule 37 never hallucinate", /NEVER HALLUCINATE ACTIONS/],
  ["fetchUrl usage", /OAI\.fetchUrl/],
];
for(const [name, rx] of SRC_CHECKS){
  const ok = rx.test(SRC);
  console.log((ok?'✓':'✗ FAIL')+'  '+name);
  ok ? pass++ : fail++;
}

console.log('\n━━━━━━━━━━ EXTRA REAL-WORLD PHRASINGS ━━━━━━━━━━');
const EXTRA = [
  // website variants
  { task:'can you read example.com and summarize it',          expect:'fastpath:website' },
  { task:'go through my portfolio and tell me what it says',           expect:'fastpath:website' },
  { task:'extract details from https://example.com/about',     expect:'fastpath:website' },
  // must NOT be mistaken for website tasks
  { task:'play despacito on youtube',                                  expect:'llm:planner' },  // video → planner (play_youtube fast-path lives elsewhere)
  { task:'what do you remember about me',                              expect:'fastpath:memory_recall' },
  { task:'remember that I love filter coffee',                         expect:'fastpath:remember' },
  // research+save must still win over website when it's a .txt save
  { task:'research anthropic and save it to anthropic.txt',            expect:'fastpath:research_save' },
];
for(const tc of EXTRA){
  const got = routeOf(tc.task);
  const ok = got === tc.expect;
  console.log((ok?'✓':'✗ FAIL')+' ['+got+'] expected ['+tc.expect+']  "'+tc.task.slice(0,50)+'"');
  ok ? pass++ : fail++;
}

console.log('\n━━━━━━━━━━ HONEST COMPLETION VERDICT (no more fake "done") ━━━━━━━━━━');
const OUTCOME_TESTS = [
  { name:'all steps ok → done',
    results:[{ok:true,type:'open',desc:'open chrome'},{ok:true,type:'type_url',desc:'go to gmail'},{ok:true,type:'complete',desc:'done'}],
    expectLevel:'ok' },
  { name:'all real steps FAILED → err (never claim done)',
    results:[{ok:false,type:'open',desc:'open valorant',error:'app not found'},{ok:true,type:'complete',desc:'done'}],
    expectLevel:'err' },
  { name:'some failed → partial/warn',
    results:[{ok:true,type:'open',desc:'open chrome'},{ok:false,type:'gmail_send',desc:'send email',error:'smtp not set'},{ok:true,type:'complete',desc:'done'}],
    expectLevel:'warn' },
  { name:'only cosmetic steps → ok (answered)',
    results:[{ok:true,type:'complete',desc:'done'}],
    expectLevel:'ok' },
  { name:'timeout failure surfaces as err',
    results:[{ok:false,type:'click_by_name',desc:'click send',error:'Step timed out (20s)'}],
    expectLevel:'err' },
];
for(const tc of OUTCOME_TESTS){
  const v = summariseAgentOutcome(tc.results, 'do the thing', '2.0');
  const ok = v.level === tc.expectLevel;
  console.log((ok?'✓':'✗ FAIL')+' ['+v.level+'] expected ['+tc.expectLevel+']  '+tc.name);
  if(!ok) console.log('     log was: '+v.log);
  // Critical invariant: a failure verdict must NEVER contain the word "DONE"
  if(tc.expectLevel==='err' && /\bDONE\b/.test(v.log)){ console.log('✗ FAIL  err verdict wrongly says DONE'); fail++; }
  ok ? pass++ : fail++;
}

console.log('\n━━━━━━━━━━ CLAP DETECTION MATH ━━━━━━━━━━');
// Mirror of the double-clap detector logic for unit testing the timing window.
function makeClapDetector(){
  var state={lastClapAt:0, lastTriggerAt:-1e9};
  return function feed(isClap, now){
    if(!isClap) return false;
    var dt = now - state.lastClapAt;
    state.lastClapAt = now;
    // two claps 120–700ms apart = double-clap; debounce 3s between triggers
    if(dt>=120 && dt<=700 && (now-state.lastTriggerAt)>3000){
      state.lastTriggerAt = now; state.lastClapAt = 0;
      return true;
    }
    return false;
  };
}
{
  const d = makeClapDetector();
  let r=[];
  r.push(['single clap', d(true, 1000), false]);
  r.push(['second clap 300ms later → TRIGGER', d(true, 1300), true]);
  r.push(['stray clap', d(true, 5000), false]);
  r.push(['too-fast second (50ms) no trigger', d(true, 5050), false]);
  const d2 = makeClapDetector();
  r.push(['clap', d2(true, 100), false]);
  r.push(['second clap 1200ms later (too slow) no trigger', d2(true, 1300), false]);
  for(const [name, got, exp] of r){
    const ok = got === exp;
    console.log((ok?'✓':'✗ FAIL')+'  '+name+' → '+got);
    ok ? pass++ : fail++;
  }
}

console.log('\n━━━━━━━━━━ URL RESOLVER (no more "visit the literal word") ━━━━━━━━━━');
const URL_TESTS = [
  ['youtube', 'https://www.youtube.com'],
  ['gmail', 'https://mail.google.com/mail/u/0/'],
  ['https://anthropic.com', 'https://anthropic.com'],
  ['example.com', 'https://example.com'],
  ['www.bbc.co.uk', 'https://www.bbc.co.uk'],
  ['youtube page', 'https://www.youtube.com'],
];
for(const [input, expect] of URL_TESTS){
  const got = _resolveAgentUrl(input);
  const ok = got === expect;
  console.log((ok?'✓':'✗ FAIL')+' "'+input+'" → '+got+(ok?'':'  (expected '+expect+')'));
  ok ? pass++ : fail++;
}
// Placeholders / garbage must become a SEARCH, never a literal navigation
const PLACEHOLDER_TESTS = ['something','the website','<url>','website','your thing','placeholder'];
for(const p of PLACEHOLDER_TESTS){
  const got = _resolveAgentUrl(p);
  const ok = got.startsWith('https://www.google.com/search?q=');
  console.log((ok?'✓':'✗ FAIL')+' placeholder "'+p+'" → '+(ok?'web search (good)':got));
  ok ? pass++ : fail++;
}

console.log('\n━━━━━━━━━━ _planSane REJECTS placeholder-URL plans ━━━━━━━━━━');
const PLACEHOLDER_PLANS = [
  { plan_summary:'visit something', steps:[{type:'open_url',url:'something',description:'visit'},{type:'complete'}] },
  { plan_summary:'go', steps:[{type:'type_url',url:'the website',description:'go'},{type:'complete'}] },
  { plan_summary:'go', steps:[{type:'open_url',url:'<url>',description:'open'},{type:'complete'}] },
];
for(const plan of PLACEHOLDER_PLANS){
  const sane = _planSane(plan, 'visit something for me');
  const ok = (sane === false);
  console.log((ok?'✓':'✗ FAIL')+'  placeholder-url plan ['+plan.steps[0].url+'] → '+(sane?'ACCEPTED (bug)':'rejected'));
  ok ? pass++ : fail++;
}
// A real-URL plan must still PASS
{
  const sane = _planSane({plan_summary:'open yt', steps:[{type:'open_url',url:'https://www.youtube.com',description:'open'},{type:'complete'}]}, 'visit youtube');
  const ok = sane === true;
  console.log((ok?'✓':'✗ FAIL')+'  real-url plan (youtube) → '+(sane?'accepted (good)':'REJECTED (bug)'));
  ok ? pass++ : fail++;
}

console.log('\n━━━━━━━━━━ SOURCE INTEGRITY v2 ━━━━━━━━━━');
const SRC_CHECKS2 = [
  ["honest verdict wired into loop", /summariseAgentOutcome\(_stepResults/],
  ["no unconditional DONE log", !/agentProgress\(100,'Complete!'\);agentLog\('DONE in '/.test(SRC)],
  ["double-clap detector", /detectClap|_clapState|onClap|double.?clap/i],
  ["research briefing store", /researchBriefings/],
  ["background research fn", /runBackgroundResearch|researchBriefing/i],
  ["URL resolver used in open_url", /_resolveAgentUrl\(step\.url/],
  ["placeholder-URL guard in _planSane", /PLACEHOLDER-URL GUARD/],
];
for(const [name, val] of SRC_CHECKS2){
  const ok = (typeof val==='boolean') ? val : val.test(SRC);
  console.log((ok?'✓':'✗ FAIL')+'  '+name);
  ok ? pass++ : fail++;
}

console.log('\n━━━━━━━━━━ HYBRID COMPUTE (main.js) ━━━━━━━━━━');
const MAIN = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const MAIN_CHECKS = [
  ["uses all CPU cores by default", /cores\s*-\s*1|os\.cpus\(\)\.length/],
  ["aggressive GPU offload (max)", /gpuLayers:\s*99|max offload/],
  ["hybrid label present", /Hybrid:|Hybrid compute/],
  ["honours user-pinned gpuLayers", /user-set|userGpuLayers/],
];
for(const [name, rx] of MAIN_CHECKS){
  const ok = rx.test(MAIN);
  console.log((ok?'✓':'✗ FAIL')+'  '+name);
  ok ? pass++ : fail++;
}

console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('RESULT: '+pass+' passed, '+fail+' failed');
process.exit(fail ? 1 : 0);
