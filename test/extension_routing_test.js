// ─────────────────────────────────────────────────────────────────────────
// O-AI Chrome Extension — fast-path routing test
// Mirrors the intent regexes in chrome-extension/sidepanel.js (fastRoute) and
// asserts each phrasing routes to the right deterministic handler. Guards
// against over-triggering (e.g. "display", "play store", "check my mail").
// ─────────────────────────────────────────────────────────────────────────

function route(task) {
  const t = task.trim();
  const tl = t.toLowerCase();

  // 0) SMALLTALK / GREETING / "who are you"
  const s = t.toLowerCase().replace(/[!.?,]+$/, '').trim();
  const greet = /^(hi+|hey+|hello+|hiya|heya|yo|sup|wassup|what'?s up|good (morning|afternoon|evening|night)|gm|gn|how are you( doing)?|how'?s it going|hru|how do you do|thanks( a lot| so much)?|thank you|thx|ty|okay|ok|cool|nice|great|awesome|lol|haha+|bye|see ya|good night)$/;
  const meta = /^(who are you|what are you|what can you do|what do you do|what (?:all )?can you help (?:me )?with|introduce yourself|what'?s your name|your name|are you (?:claude|gpt|chatgpt|ai))\??$/;
  if (greet.test(s) || meta.test(s)) return { route: 'chat' };

  // 0-dbg) DEBUG
  if (/\bdebug\b/i.test(tl) && /\b(page|site|browser|this|tab|website|errors?|issues?)\b/i.test(tl)) return { route: 'debug' };
  // 0-grp) GROUP TABS
  if (/\b(group|organi[sz]e|tidy|arrange|stack)\b[\s\S]*\btabs?\b/i.test(tl)) return { route: 'group' };
  // 0-gh) GITHUB
  if (/\bgithub\b/i.test(tl) || (/\brepo(?:sitory)?s?\b/i.test(tl) && /\b(list|show|create|make|new|delete|remove|my|edit|update)\b/i.test(tl))) return { route: 'github' };
  // 0-sc) SEARCH X AND OPEN/CLICK Y
  if (/^(?:search|google|look up|find)\s+(?:for\s+)?(.+?)\s+(?:and\s+)?(?:then\s+)?(?:and\s+)?(?:click|open|visit|go to|select|tap)\b(.+)$/i.test(t)) return { route: 'search-open' };

  // 0-mem-a) RECALL
  if (tl.match(/\bwhat(?:'?s| is| was)?\s+my\s+(website|site|email|gmail|name|instagram|insta|ig|phone|number)\b/)) return { route: 'recall' };
  // 0-mem-b) REFERENCE RESOLUTION
  if (/^(?:visit|open|go to|go|launch|navigate to|take me to|show me|pull up|bring up)\s+(?:it|that|this|there|the (?:site|website|page|link)|my (?:site|website|web\s?site|portfolio|page|blog))\s*$/i.test(t)) return { route: 'visit-mem' };

  // 0a) INSTAGRAM DM
  const igExplicit = /\binstagram\b|\binsta\b|\big\b/i.test(tl);
  const dmVerb = /^(?:dm|msg)\b/i.test(tl) || /\bdirect message\b/i.test(tl);
  const looseMsg = /^(?:message|text|msg|dm)\s+[@a-z0-9]/i.test(tl) || /\bmessage the (?:one|person|guy|girl)\b/i.test(tl);
  const emailish = /\b(?:e?mail|gmail)\b/i.test(tl) || /[\w.+-]+@[\w-]+\.\w+/.test(t);
  if ((igExplicit && /\b(dm|message|msg|text|send)\b/i.test(tl)) || dmVerb || (looseMsg && !emailish)) return { route: 'instagram' };
  // 0b) CONTACTS
  if (/\b(contacts?|emails?|phone numbers?|phone no|reach (?:them|him|her|out))\b/i.test(tl)
      && /\b(all|every|list|find|get|extract|scrape|give|show|grab|fetch)\b/i.test(tl)) return { route: 'contacts' };
  // 0c) MUSIC RECOMMENDATIONS
  if (/\b(recommend|suggest|suggestions?|what should i (?:listen|hear)|any (?:song|music))\b/i.test(tl)
      && /\b(song|songs|music|track|artist|listen|playlist|tune)\b/i.test(tl)) return { route: 'music' };
  if (/\b(as per|based on|according to|from) my music taste\b/i.test(tl)) return { route: 'music' };

  // 0d) INSTAGRAM BIO
  if (/\bbio\b/i.test(tl) && /\binstagram\b|\binsta\b|\big\b/i.test(tl) && /\b(change|update|set|edit|make|rewrite|put)\b/i.test(tl)) return { route: 'bio' };
  // 0e) COMPETITORS
  if (/\b(competitors?|competition|rivals?|alternatives?)\b/i.test(tl)) return { route: 'competitors' };
  // 0f) AUDIT / RANKING
  const aboutSite = /\b(site|website|page|web|this|here|my (?:site|page|web))\b/i.test(tl);
  const rankingQ = /\b(rank|ranking|seo|serp|search engine|google ranking|page ?speed)\b/i.test(tl)
    || /\b(stopping|holding back|keeping|prevent\w*|why (?:isn'?t|is\s+my|am i|aren'?t|not))\b[\s\S]*\b(rank|ranking|top|#?\s?1|first|number one|traffic)\b/i.test(tl);
  const auditQ = /\b(audit)\b/i.test(tl)
    || /\bwhat(?:'?s| is)?\s+(?:missing|wrong|good|perfect|bad)\b/i.test(tl)
    || /\b(review|analyz[es]?|improve|check|fix)\b[\s\S]*\b(site|website|page|web)\b/i.test(tl);
  if ((rankingQ && (aboutSite || /\bmy\b/i.test(tl))) || (auditQ && aboutSite)) return { route: 'audit' };

  // 1) PLAY — only a real play COMMAND (starts with play/put on after polite prefix)
  const playStrip = tl.replace(/^(?:(?:hey|yo|ok|okay|please|pls|plz|can you|could you|would you|will you|umm+|so|just|now)\s+)+/i, '').trim();
  if (/^(?:play|put on|start playing|queue up|gimme)\s+.+/i.test(playStrip)
      && !/\b(game|games|gaming|chess|play store|playlist setting|role[\s-]?play|play around)\b/i.test(tl)) return { route: 'play' };

  // 1.2) INCOGNITO
  if (/\bincognito\b|\bprivate (?:tab|window|mode)\b/i.test(tl)) return { route: 'incognito' };

  // 1.5) FILL FORM
  if (/\bfill\b/i.test(tl) && /\b(form|application|this|details|info|out|signup|sign[\s-]?up|profile|fields?)\b/i.test(tl)) return { route: 'fill' };

  // 2) EMAIL — requires real send intent (verb + mail), not just the word "email"
  const emailSend =
    /\b(?:write|send|compose|draft|shoot|drop)\b[\s\S]{0,30}\b(?:e?mail|message)\b/i.test(t) ||
    /\b(?:e?mail|mail)\s+[\w.+-]+@/i.test(t) ||
    /\b(?:e?mail|mail)\s+to\s+\w+/i.test(t) ||
    /^(?:e?mail|mail)\s+\w+/i.test(tl);
  const emailBlock = /\bon (?:this|the) (?:page|site|tab)\b|\b(?:find|check|read|open|search)\b[\s\S]{0,20}\b(?:e?mail|inbox)\b|\bmy inbox\b/i.test(tl);
  if (emailSend && !emailBlock) return { route: 'email' };

  // 2.5) RESEARCH (background)
  if (/^(?:research|look up|find out(?:\s+about)?|tell me about|what(?:'?s| is)?(?: the)? latest (?:on|about|in)?)\s+(.+)/i.test(t)) return { route: 'research' };

  // 3) SEARCH / GOOGLE (browser)
  const sm = t.match(/^(?:search(?: for| up)?|google|seo(?: for| of| search)?)\s+(.+)/i);
  if (sm && !/\bon (?:this|the) (?:page|site)\b/i.test(tl)) return { route: 'search', query: sm[1].trim() };

  // FINAL GUARD: no action intent → chat
  const hasActionIntent =
    /\b(open|go to|visit|search|google|look up|research|find|email|mail|send|dm|message|msg|text|click|type|fill|submit|scroll|read|summari[sz]e|audit|competitor|bio|repo|github|download|navigate|post|log ?in|sign ?in|apply|incognito|tab|history|browsing|visited)\b/i.test(tl)
    || /[\w.+-]+@[\w-]+\.\w+/.test(t)
    || /\b[a-z0-9-]+\.(com|org|net|io|in|dev|co|app|ai|xyz|me)\b/i.test(tl);
  if (!hasActionIntent) return { route: 'chat' };

  return { route: 'planner' };
}

const cases = [
  // PLAY
  ['play believer by imagine dragons', 'play'],
  ['play despacito on youtube', 'play'],
  ['play me some lofi music', 'play'],
  ['can you play shape of you', 'play'],
  // NOT play
  ['display my history', 'planner'],
  ['open play store', 'planner'],
  ['how do i play chess', 'chat'],
  ['make a playlist', 'chat'],
  // EMAIL
  ['email john@x.com that i will be late', 'email'],
  ['write a mail to my boss about leave', 'email'],
  ['send an email to sara', 'email'],
  ['shoot an email to the team', 'email'],
  ['compose a mail to hr', 'email'],
  // NOT email
  ['check my mail', 'planner'],
  ['read my inbox', 'planner'],
  ['open my email', 'planner'],
  // SEARCH / SEO
  ['search for best headphones', 'search'],
  ['google python tutorials', 'search'],
  ['look up the weather in mumbai', 'research'],
  ['seo for coffee shops', 'search'],
  ['find me cheap flights', 'planner'],
  // NOT search (page-scoped → planner/read)
  ['find the contact email on this page', 'contacts'],
  ['summarize this page', 'planner'],
  ['what is on this tab', 'planner'],
  // INSTAGRAM
  ['dm @john_doe saying hey', 'instagram'],
  ['message someone on instagram', 'instagram'],
  ['send a msg to @sara on insta', 'instagram'],
  ['message muhammad saying hi', 'instagram'],          // display name, no @, no "instagram"
  ['msg muhammad i will be there at 5', 'instagram'],
  ['text sara hey', 'instagram'],
  ['message the one i talk to most', 'instagram'],
  // NOT instagram (email wins)
  ['email john@x.com that i will be late', 'email'],
  ['send an email to sara', 'email'],
  ['write a mail to muhammad', 'email'],
  // CONTACTS
  ['give me all the contacts on this website', 'contacts'],
  ['extract all emails from this page', 'contacts'],
  ['list every phone number here', 'contacts'],
  // MUSIC RECOMMENDATIONS
  ['recommend me some songs', 'music'],
  ['suggest music based on my taste', 'music'],
  ['what should i listen to', 'music'],
  ['give me song suggestions as per my music taste', 'music'],
  // NOT music-rec (this is a play command)
  ['play despacito', 'play'],
  // INSTAGRAM BIO
  ['change my instagram bio to building cool things', 'bio'],
  ['update my insta bio to "designer & dreamer"', 'bio'],
  // COMPETITORS
  ['find competitors for my website', 'competitors'],
  ['who are my competition', 'competitors'],
  ['alternatives to this product', 'competitors'],
  // AUDIT
  ['audit my website', 'audit'],
  ['what is missing on this site', 'audit'],
  ['improve my website seo', 'audit'],
  ['whats wrong with this page', 'audit'],
  // @handle DM still works
  ['dm @mu_desh saying hey bro', 'instagram'],
  // SMALLTALK → chat (NOT google)
  ['hi', 'chat'],
  ['hey', 'chat'],
  ['how are you', 'chat'],
  ['thanks', 'chat'],
  ['who are you', 'chat'],
  ['what can you do', 'chat'],
  // RANKING question → audit the real page (NOT google)
  ['what is stopping my website from ranking #1', 'audit'],
  ['why is my site not ranking', 'audit'],
  ['how do i improve my seo', 'audit'],
  // greeting prefix to a command should NOT be smalltalk
  ['hey play despacito', 'play'],
  // MEMORY: recall + reference resolution
  ["what's my website", 'recall'],
  ['what is my email', 'recall'],
  ['visit it', 'visit-mem'],
  ['open my website', 'visit-mem'],
  ['go there', 'visit-mem'],
  ['pull up my site', 'visit-mem'],
  // a real URL is NOT a memory reference → planner/navigate
  ['visit youtube.com', 'planner'],
  // SEARCH → CLICK RESULT
  ['search sankalp kulkarni and click and open example.com', 'search-open'],
  ['google best laptops and open amazon.com', 'search-open'],
  ['search for headphones', 'search'],   // plain search, no click
  // DEBUG + GROUP TABS (Claude-like browser control)
  ['debug this page', 'debug'],
  ['debug the browser', 'debug'],
  ['group my tabs', 'group'],
  ['organize these tabs', 'group'],
  // GITHUB
  ['list my github repos', 'github'],
  ['create a repo called test on github', 'github'],
  ['delete file readme.md in repo test', 'github'],
  ['connect github', 'github'],
  // PLAY over-trigger fixes — these must NOT play
  ["let's play a game", 'chat'],
  ['i want to play games later', 'chat'],
  ['that was a good play', 'chat'],
  ['yeah cool thanks', 'chat'],
  ['hmm interesting', 'chat'],
  // PLAY should still work as a command
  ['can you play shape of you', 'play'],
  ['put on some lofi', 'play'],
  // INCOGNITO
  ['open example.com in incognito 10 times', 'incognito'],
  ['visit google.com in incognito', 'incognito'],
  // FILL FORM
  ['fill this form', 'fill'],
  ['fill out the application', 'fill'],
  // RESEARCH (background) vs SEARCH (browser)
  ['research the best crm tools', 'research'],
  ['find out about quantum computing', 'research'],
  ['tell me about the eiffel tower', 'research'],
  ['google best crm tools', 'search'],
];

let pass = 0, fail = 0;
for (const [task, expected] of cases) {
  const got = route(task).route;
  const ok = got === expected;
  console.log((ok ? '✓' : '✗') + '  "' + task + '" → ' + got + (ok ? '' : '  (expected ' + expected + ')'));
  ok ? pass++ : fail++;
}
console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
