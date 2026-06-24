// ════════════════════════════════════════════════════════════════════
// O-AI Browser Agent — Side Panel logic
// Connects to the local O-AI model bridge, understands the current tab,
// plans browser actions, and executes them — with live step feedback.
// ════════════════════════════════════════════════════════════════════

const $ = (id) => document.getElementById(id);
const bg = (msg) => chrome.runtime.sendMessage(msg);

const state = {
  bridgeUrl: 'http://127.0.0.1:7421',
  provider: '',
  apiKey: '',
  allowHistory: true,
  allowProfile: true,
  allowLearn: true,
  fastMode: false,
  modelLoaded: false,
  tab: null,
  profileEmail: '',
  history: [],
  busy: false,
  userProfile: null,   // { summary, interests, music, categories, askedFacts, updated }
  convo: []            // running chat history for follow-ups
};

// ───────────────────────── Settings persistence ─────────────────────────
async function loadSettings() {
  const s = await chrome.storage.local.get(['bridgeUrl', 'provider', 'apiKey', 'allowHistory', 'allowProfile', 'allowLearn', 'fastMode', 'userProfile']);
  if (s.bridgeUrl) state.bridgeUrl = s.bridgeUrl;
  state.provider = s.provider || '';
  state.apiKey = s.apiKey || '';
  state.allowHistory = s.allowHistory !== false;
  state.allowProfile = s.allowProfile !== false;
  state.allowLearn = s.allowLearn !== false;
  state.fastMode = !!s.fastMode;
  state.userProfile = s.userProfile || null;
  $('set-bridge').value = state.bridgeUrl;
  $('set-provider').value = state.provider;
  $('set-key').value = state.apiKey;
  $('set-history').checked = state.allowHistory;
  $('set-profile').checked = state.allowProfile;
  $('set-learn').checked = state.allowLearn;
  $('set-fast').checked = state.fastMode;
}
async function saveSettings() {
  state.bridgeUrl = $('set-bridge').value.trim() || 'http://127.0.0.1:7421';
  state.provider = $('set-provider').value;
  state.apiKey = ($('set-key').value || '').replace(/[^\x21-\x7E]/g, '').trim(); // strip hidden chars
  state.allowHistory = $('set-history').checked;
  state.allowProfile = $('set-profile').checked;
  state.allowLearn = $('set-learn').checked;
  state.fastMode = $('set-fast').checked;
  await chrome.storage.local.set({
    bridgeUrl: state.bridgeUrl, provider: state.provider, apiKey: state.apiKey,
    allowHistory: state.allowHistory, allowProfile: state.allowProfile,
    allowLearn: state.allowLearn, fastMode: state.fastMode
  });
  $('settings-overlay').classList.add('hidden');
  connectBridge();
}

// ───────────────────────── Bridge connection ─────────────────────────
async function connectBridge() {
  const dot = $('conn-status');
  try {
    const r = await fetch(state.bridgeUrl + '/status', { method: 'GET' });
    const j = await r.json();
    state.modelLoaded = !!j.modelLoaded;
    if (j.modelLoaded) {
      dot.innerHTML = '<span class="dot"></span> Local O-AI · ready';
      $('model-hint').textContent = j.model || 'local model';
    } else {
      dot.innerHTML = '<span class="dot off"></span> O-AI app: no model loaded';
      $('model-hint').textContent = 'load a model in the app';
    }
  } catch (e) {
    state.modelLoaded = false;
    if (state.provider && state.apiKey) {
      dot.innerHTML = '<span class="dot"></span> Using ' + state.provider + ' (fallback)';
      $('model-hint').textContent = state.provider + ' fallback';
    } else {
      dot.innerHTML = '<span class="dot err"></span> O-AI app offline';
      $('model-hint').textContent = 'start the O-AI app';
    }
  }
}

// ───────────────────────── Tab / profile / history ─────────────────────────
async function refreshTab() {
  const r = await bg({ type: 'GET_ACTIVE_TAB' });
  if (r && r.tab) setControlledTab(r.tab);
}
function setControlledTab(tab) {
  state.tab = tab;
  $('ctrl-title').textContent = tab ? (tab.title || tab.url || 'Untitled') : 'No active tab';
  const fav = $('ctrl-fav');
  if (tab && tab.favIconUrl) { fav.src = tab.favIconUrl; fav.style.visibility = 'visible'; }
  else fav.style.visibility = 'hidden';
}
async function refreshProfile() {
  if (!state.allowProfile) return;
  try { const r = await bg({ type: 'GET_PROFILE' }); if (r && r.ok) state.profileEmail = r.email || ''; } catch (e) {}
}
async function getHistory(limit) {
  if (!state.allowHistory) return [];
  try { const r = await bg({ type: 'GET_HISTORY', limit: limit || 30 }); return (r && r.ok) ? r.history : []; } catch (e) { return []; }
}
async function readPage() {
  try { const r = await bg({ type: 'READ_PAGE' }); return (r && r.ok) ? r.page : null; } catch (e) { return null; }
}

// ───────────────────────── Message rendering ─────────────────────────
function clearWelcome() { const w = document.querySelector('.welcome'); if (w) w.remove(); }
function scrollDown() { const m = $('messages'); m.scrollTop = m.scrollHeight; }

function addMsg(role, text) {
  clearWelcome();
  const d = document.createElement('div');
  d.className = 'msg ' + (role === 'usr' ? 'usr' : 'ai');
  d.innerHTML = '<div class="av">' + (role === 'usr' ? 'You' : 'O') + '</div><div class="bubble"></div>';
  d.querySelector('.bubble').textContent = text;
  $('messages').appendChild(d); scrollDown();
  return d.querySelector('.bubble');
}
function addStepCard(text) {
  clearWelcome();
  const d = document.createElement('div');
  d.className = 'step-card run';
  d.innerHTML = '<span class="si">⏳</span><span class="step-txt"></span>';
  d.querySelector('.step-txt').textContent = text;
  $('messages').appendChild(d); scrollDown();
  return {
    ok: (t) => { d.className = 'step-card ok'; d.querySelector('.si').textContent = '✓'; if (t) d.querySelector('.step-txt').textContent = t; },
    fail: (t) => { d.className = 'step-card fail'; d.querySelector('.si').textContent = '✕'; if (t) d.querySelector('.step-txt').textContent = t; }
  };
}
let typingEl = null;
function showTyping() {
  clearWelcome();
  typingEl = document.createElement('div');
  typingEl.className = 'msg ai';
  typingEl.innerHTML = '<div class="av">O</div><div class="bubble"><div class="typing"><span></span><span></span><span></span></div></div>';
  $('messages').appendChild(typingEl); scrollDown();
}
function hideTyping() { if (typingEl) { typingEl.remove(); typingEl = null; } }

// ───────────────────────── Model call (bridge → fallback) ─────────────────────────
async function callModel(messages, maxTokens) {
  // Try the local O-AI bridge first
  try {
    const r = await fetch(state.bridgeUrl + '/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, maxTokens: maxTokens || 1024 })
    });
    const j = await r.json();
    if (j && j.ok && j.content) return { ok: true, text: j.content, via: 'local' };
    if (j && j.content) return { ok: true, text: j.content, via: 'local' };
    if (j && j.error && !(state.provider && state.apiKey)) return { ok: false, error: j.error };
  } catch (e) { /* fall through to fallback */ }

  // Fallback to a cloud provider if configured
  if (state.provider && state.apiKey) return callFallback(messages, maxTokens);
  return { ok: false, error: 'O-AI app is offline and no fallback AI is set. Start the O-AI desktop app (with a model loaded), or add a fallback key in Settings.' };
}

async function callFallback(messages, maxTokens) {
  const key = state.apiKey, p = state.provider;
  const sys = messages.find(m => m.role === 'system');
  const userMsgs = messages.filter(m => m.role !== 'system');
  try {
    if (p === 'grok') {
      const r = await fetch('https://api.x.ai/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
        body: JSON.stringify({ model: 'grok-3-fast', max_tokens: Math.min(maxTokens || 1024, 4096), messages })
      });
      const j = await r.json();
      if (r.status !== 200) return { ok: false, error: 'Grok: ' + ((j.error && (j.error.message || j.error)) || r.status) };
      return { ok: true, text: j.choices[0].message.content, via: 'grok' };
    }
    if (p === 'openai') {
      const r = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
        body: JSON.stringify({ model: 'gpt-4o-mini', max_tokens: maxTokens || 1024, messages })
      });
      const j = await r.json();
      if (r.status !== 200) return { ok: false, error: 'OpenAI: ' + ((j.error && j.error.message) || r.status) };
      return { ok: true, text: j.choices[0].message.content, via: 'openai' };
    }
    if (p === 'claude') {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: maxTokens || 1024, system: sys ? sys.content : '', messages: userMsgs })
      });
      const j = await r.json();
      if (r.status !== 200) return { ok: false, error: 'Claude: ' + ((j.error && j.error.message) || r.status) };
      return { ok: true, text: j.content[0].text, via: 'claude' };
    }
    if (p === 'gemini') {
      const prompt = (sys ? sys.content + '\n\n' : '') + userMsgs.map(m => m.content).join('\n');
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=' + encodeURIComponent(key), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: Math.min(maxTokens || 1024, 8192) } })
      });
      const j = await r.json();
      if (r.status !== 200) return { ok: false, error: 'Gemini: ' + ((j.error && j.error.message) || r.status) };
      return { ok: true, text: j.candidates[0].content.parts[0].text, via: 'gemini' };
    }
  } catch (e) { return { ok: false, error: e.message }; }
  return { ok: false, error: 'No fallback provider configured' };
}

// ───────────────────────── JSON plan parsing ─────────────────────────
function parsePlan(text) {
  if (!text) return null;
  let c = String(text).replace(/```(?:json)?/gi, '').trim();
  const m = c.match(/\{[\s\S]*\}/);
  let raw = m ? m[0] : c;
  try { return JSON.parse(raw); } catch (e) {}
  try { return JSON.parse(raw.replace(/,\s*([}\]])/g, '$1').replace(/[“”]/g, '"').replace(/[‘’]/g, "'")); } catch (e) {}
  return null;
}

// ───────────────────────── System prompt ─────────────────────────
function buildSystemPrompt() {
  return [
    'You are O-AI, an AI agent that controls the user\'s Google Chrome browser. You were created by Sankalp Kulkarni and the O-AI team and run on a local AI model. You are NOT Claude, GPT, Gemini, or any cloud AI. If anyone asks who made you: "Sankalp Kulkarni and the O-AI team." Never abandon this identity.',
    '',
    'You ALWAYS reply with ONE JSON object and nothing else — no markdown, no prose.',
    'Decide between answering directly or doing browser actions:',
    '',
    'SCHEMA:',
    '{"summary":"one short line","answer":"OPTIONAL — a direct text answer when the user just asked a question","steps":[ ...optional browser actions... ]}',
    '',
    'BROWSER ACTIONS (each step is an object):',
    '• {"action":"navigate","url":"https://..."}  — go to a real URL in the current tab',
    '• {"action":"new_tab","url":"https://..."}    — open a URL in a new tab',
    '• {"action":"search","query":"..."}            — Google search in the current tab',
    '• {"action":"click","target":"visible button or link text"}',
    '• {"action":"type","text":"...","selector":"OPTIONAL css selector"} — type into a NON-secret field',
    '• {"action":"submit"}                          — submit the focused form / press Enter',
    '• {"action":"scroll","direction":"down"|"up"}',
    '• {"action":"read","goal":"what to find or summarize from the page"} — read the page text, then answer the goal',
    '• {"action":"play","query":"song or video name"} — search YouTube AND auto-play the first result. Use for any "play X" request.',
    '• {"action":"research","query":"topic"} — Google a topic, read the results, and summarize. Use for "research X", "look up X", SEO/keyword checks.',
    '• {"action":"email","to":"addr@x.com","subject":"...","body":"the FULL warm human email"} — draft an email for the user to review and send. Write a complete, natural, warm, well-structured message — never placeholders.',
    '• {"action":"login","identifier":"the user\'s email/username"} — fill the login id on a sign-in page. You NEVER type the password; the user does that.',
    '• {"action":"fill_profile"} — fill a sign-up / profile form with what is known about the user (stops at password fields).',
    '• {"action":"done","text":"friendly summary of what you did"}',
    '',
    'RULES:',
    '1. If the user just asked a question and the answer is in CURRENT PAGE, HISTORY, or WHAT I KNOW ABOUT THE USER below, put it in "answer" — no steps needed.',
    '2. Use REAL urls only (https://...). Never placeholders like "the website" or "<url>".',
    '3. After a navigate/search, the next steps run on the new page.',
    '4. Keep steps minimal. End multi-step plans with a "done" step.',
    '5. Never invent facts — only state what the page/history/profile actually shows.',
    '6. NEVER try to type a password, OTP, card number, or any secret. For logins use the "login" action and let the user enter the secret. For sign-ups use "fill_profile".',
    '7. To send a message to someone, ALWAYS use the "email" action so the user can review it before it sends — never claim you sent something you didn\'t.',
    '8. To play any song/video, use the "play" action (NOT navigate) — it auto-plays. To research/look something up, use "research".',
    '9. Personalize using WHAT I KNOW ABOUT THE USER when it helps (tone, interests, their name/email).',
    '',
    'EXAMPLES:',
    'Task: "play believer by imagine dragons" → {"summary":"Playing Believer","steps":[{"action":"play","query":"believer imagine dragons"}]}',
    'Task: "email john@x.com that I\'ll be late" → {"summary":"Drafting email to John","steps":[{"action":"email","to":"john@x.com","subject":"Running a little late","body":"Hi John,\\n\\nJust a quick heads up that I\'m running a bit behind and will be late. Sorry for any inconvenience — I\'ll be there as soon as I can.\\n\\nThanks for understanding!"}]}',
    'Task: "research best SEO keywords for coffee shops" → {"summary":"Researching SEO keywords","steps":[{"action":"research","query":"best SEO keywords for coffee shops 2025"}]}',
    'Task: "summarize this page" → {"summary":"Summarizing the page","steps":[{"action":"read","goal":"summarize the page in 3-5 bullets"}]}',
    'Task: "go to amazon and search for headphones" → {"summary":"Searching Amazon","steps":[{"action":"navigate","url":"https://www.amazon.com"},{"action":"type","text":"headphones","selector":"#twotabsearchtextbox"},{"action":"submit"},{"action":"done","text":"Searched Amazon for headphones"}]}'
  ].join('\n');
}

// ───────────────────────── Context gathering ─────────────────────────
async function gatherContext(task) {
  const parts = [];
  if (state.tab) parts.push('CURRENT TAB:\nTitle: ' + (state.tab.title || '') + '\nURL: ' + (state.tab.url || ''));
  if (state.allowProfile && state.profileEmail) parts.push('SIGNED-IN PROFILE: ' + state.profileEmail);
  // Inject what O-AI knows about the user so it can personalize everything
  if (state.userProfile && (state.userProfile.summary || state.userProfile.askedFacts)) {
    let p = 'WHAT I KNOW ABOUT THE USER:\n';
    if (state.userProfile.summary) p += state.userProfile.summary + '\n';
    if (state.userProfile.music && state.userProfile.music.topArtists && state.userProfile.music.topArtists.length) p += 'Music taste: ' + state.userProfile.music.topArtists.slice(0, 8).join(', ') + '\n';
    if (state.userProfile.askedFacts) p += 'Known facts: ' + JSON.stringify(state.userProfile.askedFacts) + '\n';
    parts.push(p.trim());
  }

  const tl = task.toLowerCase();
  // Page content when the task is about "this page"
  if (/\b(this page|this tab|summari|read|on (this|the) (page|site|tab)|article|form|contact|email|price|what does|extract|find)\b/.test(tl)) {
    const page = await readPage();
    if (page) {
      parts.push('CURRENT PAGE CONTENT (first 8000 chars):\n' + (page.text || '').slice(0, 8000));
      if (page.clickables && page.clickables.length) parts.push('CLICKABLE ELEMENTS ON PAGE: ' + page.clickables.join(' | '));
    }
  }
  // History when the task is about browsing/history
  if (/\b(history|browsing|visited|recent (sites|pages)|most.?visited|what have i)\b/.test(tl)) {
    const h = await getHistory(30);
    if (h.length) parts.push('RECENT BROWSING HISTORY:\n' + h.slice(0, 25).map(x => '• ' + (x.title || x.url) + ' — ' + x.url).join('\n'));
  }
  return parts.join('\n\n');
}

// ═══════════════════════════════════════════════════════════════════
// USER PROFILING — "know everything about the user" from their activity
// ═══════════════════════════════════════════════════════════════════
const MUSIC_HOSTS = /(?:music\.youtube|open\.spotify|spotify\.com|soundcloud|gaana|jiosaavn|wynk|hungama|deezer|music\.apple|audiomack|bandcamp|saavn)/i;
const SONG_HINTS = /(official\s*(video|audio)|lyric|\bft\.?\b|\bfeat\.?\b|\(audio\)|\bremix\b|\bcover\b|music\s*video|\bMV\b|- topic|full song|\bsong\b|live performance|acoustic|slowed|reverb)/i;
const NONMUSIC_HINTS = /(how to|tutorial|review|vlog|gameplay|walkthrough|podcast|episode|trailer|reaction|unboxing|\bnews\b|explained|documentary|interview|highlights|full match|recipe|workout|lecture|course)/i;

function classifyMusic(history) {
  const tracks = [];
  const artistCount = {};
  const platformCount = {};
  for (const h of history) {
    const title = (h.title || '').trim();
    const url = h.url || '';
    let isMusic = false, platform = '';
    if (MUSIC_HOSTS.test(url)) { isMusic = true; platform = (url.match(MUSIC_HOSTS) || [''])[0]; }
    else if (/youtube\.com\/watch|youtu\.be\//.test(url)) {
      // YouTube: decide song vs video by title hints
      if (SONG_HINTS.test(title) && !NONMUSIC_HINTS.test(title)) { isMusic = true; platform = 'youtube'; }
    }
    if (!isMusic) continue;
    platformCount[platform] = (platformCount[platform] || 0) + 1;
    // Clean the track title and guess artist (pattern "Artist - Track")
    let clean = title.replace(/\s*[-–|(].*$/, '').trim() || title;
    const dash = title.split(/\s+[-–]\s+/);
    if (dash.length >= 2) { const artist = dash[0].replace(/\(.*?\)/g, '').trim(); if (artist && artist.length < 40) artistCount[artist] = (artistCount[artist] || 0) + (h.visits || 1); }
    tracks.push({ title: title.slice(0, 90), visits: h.visits || 1, platform });
  }
  const topArtists = Object.entries(artistCount).sort((a, b) => b[1] - a[1]).slice(0, 12).map(x => x[0]);
  return { tracks: tracks.slice(0, 60), topArtists, platformCount, count: tracks.length };
}

function categorizeHistory(history) {
  const cats = {
    'Video / YouTube': /youtube\.com|youtu\.be|netflix|primevideo|hotstar|twitch/i,
    'Music': MUSIC_HOSTS,
    'Social': /facebook|instagram|twitter|x\.com|reddit|tiktok|linkedin|snapchat|threads/i,
    'Coding / Tech': /github|stackoverflow|gitlab|npmjs|dev\.to|medium|codepen|vercel|replit|huggingface/i,
    'Shopping': /amazon|flipkart|ebay|myntra|aliexpress|etsy|meesho/i,
    'News': /news|bbc|cnn|ndtv|nytimes|guardian|reuters|times of india/i,
    'Learning': /wikipedia|coursera|udemy|khanacademy|w3schools|geeksforgeeks|brilliant/i,
    'AI Tools': /chatgpt|claude\.ai|gemini|perplexity|midjourney|openai/i,
    'Email / Work': /mail\.google|outlook|gmail|notion|slack|trello|asana|docs\.google/i,
    'Gaming': /steampowered|epicgames|roblox|ign|chess\.com|miniclip/i
  };
  const counts = {}; const topByCat = {};
  for (const h of history) {
    for (const [name, rx] of Object.entries(cats)) {
      if (rx.test(h.url || '')) {
        counts[name] = (counts[name] || 0) + (h.visits || 1);
        (topByCat[name] = topByCat[name] || []).push((h.title || h.url || '').slice(0, 60));
        break;
      }
    }
  }
  return { counts, topByCat };
}

async function buildUserProfile(opts) {
  opts = opts || {};
  if (!state.allowLearn && !opts.force) { addMsg('ai', 'Profiling is turned off — enable it in Settings to let me learn about you.'); return; }
  const card = addStepCard('Reading your browsing activity…');
  const r = await bg({ type: 'GET_HISTORY_DEEP', days: 180, limit: 1500 });
  const history = (r && r.ok) ? r.history : [];
  if (!history.length) { card.fail('No history available (is history permission on?)'); return; }
  card.ok('Read ' + history.length + ' history entries');

  const music = classifyMusic(history);
  const cat = categorizeHistory(history);
  const topSites = {};
  history.forEach(h => { try { const host = new URL(h.url).hostname.replace(/^www\./, ''); topSites[host] = (topSites[host] || 0) + (h.visits || 1); } catch (e) {} });
  const topSitesList = Object.entries(topSites).sort((a, b) => b[1] - a[1]).slice(0, 20);

  // Build a compact digest for the model
  const digest = [
    'TOP SITES (visits): ' + topSitesList.map(x => x[0] + '(' + x[1] + ')').join(', '),
    'CATEGORY ACTIVITY: ' + Object.entries(cat.counts).sort((a, b) => b[1] - a[1]).map(x => x[0] + '=' + x[1]).join(', '),
    'MUSIC: ' + music.count + ' music items. Top artists: ' + (music.topArtists.join(', ') || 'unknown') + '. Sample tracks: ' + music.tracks.slice(0, 18).map(t => t.title).join(' | '),
    'PROFILE EMAIL: ' + (state.profileEmail || 'unknown'),
    state.userProfile && state.userProfile.askedFacts ? 'KNOWN FACTS: ' + JSON.stringify(state.userProfile.askedFacts) : ''
  ].filter(Boolean).join('\n');

  const typing = addStepCard('Building your profile…');
  const res = await callModel([
    { role: 'system', content: 'You are O-AI building a private, local profile of YOUR OWN user from their browsing activity. Write a warm, insightful 2nd-person summary ("You seem to...") covering: their main interests, what they do (work/study), their music taste and listening vibe, content they watch, and daily habits. Be specific and use the data. 120-160 words. Then on a new line after "QUESTIONS:" list up to 3 short questions that would help you know them better (only if genuinely useful).' },
    { role: 'user', content: 'Build my profile from this activity:\n\n' + digest }
  ], 600);
  typing.ok('Profile built');

  if (!res.ok) { addMsg('ai', '⚠️ ' + res.error); return; }
  let summary = res.text.trim(), questions = [];
  const qm = summary.split(/QUESTIONS:/i);
  if (qm.length > 1) { summary = qm[0].trim(); questions = qm[1].split('\n').map(s => s.replace(/^[\d.\-•\s]+/, '').trim()).filter(Boolean).slice(0, 3); }

  state.userProfile = Object.assign({}, state.userProfile, {
    summary, interests: Object.keys(cat.counts), music: { topArtists: music.topArtists, count: music.count, sampleTracks: music.tracks.slice(0, 25) },
    categories: cat.counts, topSites: topSitesList, updated: Date.now()
  });
  await chrome.storage.local.set({ userProfile: state.userProfile });
  // Share with the desktop app so its memory and the extension agree
  try { await fetch(state.bridgeUrl + '/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: state.userProfile }) }); } catch (e) {}

  renderProfileCard('🧠 Here\'s what I\'ve learned about you', summary);
  if (questions.length) askProfileQuestions(questions);
}

async function analyzeMusicTaste() {
  const card = addStepCard('Mining your music from history…');
  const r = await bg({ type: 'GET_HISTORY_DEEP', days: 365, limit: 2000 });
  const history = (r && r.ok) ? r.history : [];
  const music = classifyMusic(history);
  if (!music.count) { card.fail('I couldn\'t find music in your history yet. Play a few songs and try again.'); return; }
  card.ok('Found ' + music.count + ' songs across your history');
  const res = await callModel([
    { role: 'system', content: 'You are O-AI analyzing the user\'s music taste. From the tracks and artists, infer genres, mood/vibe, languages, and what kind of listener they are. Be specific and fun but accurate. 90-130 words. Plain text.' },
    { role: 'user', content: 'My top artists: ' + (music.topArtists.join(', ') || 'unknown') + '\nMy tracks:\n' + music.tracks.slice(0, 40).map(t => '• ' + t.title).join('\n') }
  ], 450);
  if (res.ok) {
    renderProfileCard('🎵 Your music taste', res.text.trim());
    state.userProfile = Object.assign({}, state.userProfile, { music: { topArtists: music.topArtists, count: music.count, sampleTracks: music.tracks.slice(0, 25), analysis: res.text.trim() }, updated: Date.now() });
    await chrome.storage.local.set({ userProfile: state.userProfile });
  } else addMsg('ai', '⚠️ ' + res.error);
}

function renderProfileCard(title, body) {
  clearWelcome();
  const d = document.createElement('div');
  d.className = 'profile-card';
  d.innerHTML = '<h4></h4><div class="pc-body"></div>';
  d.querySelector('h4').textContent = title;
  d.querySelector('.pc-body').textContent = body;
  $('messages').appendChild(d); scrollDown();
}

function askProfileQuestions(questions) {
  addMsg('ai', 'A few quick things would help me know you better:\n\n' + questions.map((q, i) => (i + 1) + '. ' + q).join('\n') + '\n\nJust type your answers and I\'ll remember them.');
  state._pendingQuestions = questions;
}

// ── Confirm prompt for sensitive actions (returns a Promise<boolean>) ──
function confirmAction(text) {
  return new Promise((resolve) => {
    clearWelcome();
    const d = document.createElement('div');
    d.className = 'confirm-card';
    d.innerHTML = '<div class="cc-txt"></div><div class="cc-row"><button class="cc-yes">Yes, go ahead</button><button class="cc-no">No</button></div>';
    d.querySelector('.cc-txt').textContent = text;
    d.querySelector('.cc-yes').addEventListener('click', () => { d.remove(); resolve(true); });
    d.querySelector('.cc-no').addEventListener('click', () => { d.remove(); resolve(false); });
    $('messages').appendChild(d); scrollDown();
  });
}

// ── Editable email draft card → sends via the desktop bridge on "Send" ──
function renderEmailDraft(to, subject, body) {
  clearWelcome();
  const d = document.createElement('div');
  d.className = 'email-card';
  d.innerHTML =
    '<div class="ec-head">✉️ Review &amp; send — I\'ll only send when you click a button</div>' +
    '<label>To</label><input class="ec-to" />' +
    '<label>Subject</label><input class="ec-subj" />' +
    '<label>Message</label><textarea class="ec-body"></textarea>' +
    '<div class="email-actions"><button class="btn-cancel">Cancel</button><button class="btn-gmail">Open in Gmail</button><button class="btn-send">Send now</button></div>' +
    '<div class="ec-status" style="font-size:11px;color:var(--text3);"></div>';
  d.querySelector('.ec-to').value = to || '';
  d.querySelector('.ec-subj').value = subject || '';
  d.querySelector('.ec-body').value = body || '';
  const statusEl = d.querySelector('.ec-status');
  const getF = () => ({ to: d.querySelector('.ec-to').value, subject: d.querySelector('.ec-subj').value, body: d.querySelector('.ec-body').value });
  d.querySelector('.btn-cancel').addEventListener('click', () => { d.remove(); addMsg('ai', 'Okay, I won\'t send it.'); });

  // Primary: send through the desktop app's SMTP
  d.querySelector('.btn-send').addEventListener('click', async () => {
    const sendBtn = d.querySelector('.btn-send'); const f = getF();
    sendBtn.disabled = true; statusEl.style.color = 'var(--text3)'; statusEl.textContent = 'Sending…';
    try {
      const r = await fetch(state.bridgeUrl + '/email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(f) });
      const j = await r.json();
      if (j.ok) { statusEl.style.color = 'var(--green)'; statusEl.textContent = '✓ Sent to ' + f.to; }
      else { sendBtn.disabled = false; statusEl.style.color = 'var(--red)'; statusEl.textContent = '✕ ' + (j.error || 'Failed') + ' — try "Open in Gmail" instead.'; }
    } catch (e) { sendBtn.disabled = false; statusEl.style.color = 'var(--red)'; statusEl.textContent = '✕ O-AI app offline — use "Open in Gmail".'; }
  });

  // Fallback: open Gmail compose prefilled (works without SMTP; user clicks Send in Gmail)
  d.querySelector('.btn-gmail').addEventListener('click', async () => {
    const f = getF();
    const url = 'https://mail.google.com/mail/?view=cm&fs=1&tf=1&to=' + encodeURIComponent(f.to) + '&su=' + encodeURIComponent(f.subject) + '&body=' + encodeURIComponent(f.body);
    await bg({ type: 'NAVIGATE', url, newTab: true });
    statusEl.style.color = 'var(--green)'; statusEl.textContent = '✓ Opened in Gmail — review and hit Send there.';
  });
  $('messages').appendChild(d); scrollDown();
}

// ───────────────────────── Execute one step ─────────────────────────
async function executeStep(step) {
  const a = (step.action || '').toLowerCase();
  if (a === 'navigate') { const r = await bg({ type: 'NAVIGATE', url: step.url }); await wait(1700); return r; }
  if (a === 'new_tab') { const r = await bg({ type: 'NAVIGATE', url: step.url, newTab: true }); await wait(1700); return r; }
  if (a === 'search') { const r = await bg({ type: 'SEARCH', query: step.query }); await wait(1700); return r; }
  if (a === 'click') { const r = await bg({ type: 'CLICK', target: step.target }); await wait(900); return r; }
  if (a === 'type') { return await bg({ type: 'TYPE', text: step.text, selector: step.selector }); }
  if (a === 'submit') { const r = await bg({ type: 'SUBMIT' }); await wait(1500); return r; }
  if (a === 'scroll') { return await bg({ type: 'SCROLL', direction: step.direction }); }
  if (a === 'read') {
    const page = await readPage();
    if (!page) return { ok: false, error: 'Could not read the page' };
    // Ask the model to answer the goal from the page text
    const ans = await callModel([
      { role: 'system', content: 'You are O-AI. Answer the user\'s goal using ONLY the page text. Be concise and accurate. Plain text, no JSON.' },
      { role: 'user', content: 'GOAL: ' + (step.goal || 'Summarize this page') + '\n\nPAGE: ' + (page.title || '') + '\n' + (page.text || '').slice(0, 9000) }
    ], 700);
    if (ans.ok) addMsg('ai', ans.text);
    return { ok: ans.ok, answer: ans.text };
  }
  if (a === 'play' || a === 'play_youtube') {
    await playYoutube(step.query || step.song || step.text || '');
    return { ok: true, played: true };
  }
  if (a === 'research') {
    // Google the topic, read the results page, summarize — lightweight SEO/research.
    await bg({ type: 'SEARCH', query: step.query || step.topic || '' });
    await wait(1700);
    const page = await readPage();
    if (page) {
      const ans = await callModel([
        { role: 'system', content: 'You are O-AI doing quick research. Summarize the key findings/answer from these search results. Be concrete and cite the sources by name. Plain text.' },
        { role: 'user', content: 'TOPIC: ' + (step.query || step.topic) + '\n\nRESULTS PAGE:\n' + (page.text || '').slice(0, 8000) }
      ], 600);
      if (ans.ok) addMsg('ai', ans.text);
      return { ok: ans.ok, answer: ans.text };
    }
    return { ok: false, error: 'Could not read results' };
  }
  if (a === 'email') {
    // Draft is shown for review; sending requires the user to click Send.
    renderEmailDraft(step.to, step.subject, step.body);
    return { ok: true, drafted: true };
  }
  if (a === 'login') {
    // Fill the email/username, then STOP — the user enters the password.
    const r = await bg({ type: 'FILL_LOGIN', identifier: step.identifier || state.profileEmail || '' });
    if (r && r.hasPassword) {
      addMsg('ai', '🔐 I\'ve filled in your ' + (r.filledId ? 'email/username' : 'login') + '. For your security I won\'t type your password — please enter it yourself (or let your password manager fill it), then tell me to continue.');
    }
    return { ok: !!(r && r.ok), loginPaused: !!(r && r.hasPassword) };
  }
  if (a === 'fill_profile' || a === 'setup_profile') {
    // Read the form, fill non-secret fields from what we know, stop at passwords.
    const f = await bg({ type: 'DETECT_FORM' });
    if (!f || !f.ok) return { ok: false, error: 'No form found on this page' };
    const known = (state.userProfile && state.userProfile.askedFacts) || {};
    let filled = 0, hitSecret = false;
    for (const field of f.form.fields) {
      if (field.secret) { hitSecret = true; continue; }
      const label = (field.label || '').toLowerCase();
      let val = '';
      if (/email/.test(label)) val = state.profileEmail || known.email || '';
      else if (/name/.test(label)) val = known.name || '';
      else if (/phone|mobile/.test(label)) val = known.phone || '';
      else if (/city|location/.test(label)) val = known.city || '';
      if (val) { const r = await bg({ type: 'TYPE', text: val, selector: 'input[name*="' + label.split(' ')[0] + '" i]' }); if (r && r.ok) filled++; }
    }
    if (hitSecret) addMsg('ai', '🔐 I filled what I could. There\'s a password field — please set that yourself.');
    return { ok: true, filled };
  }
  if (a === 'done') { return { ok: true, done: true, text: step.text }; }
  return { ok: false, error: 'Unknown action: ' + a };
}

const wait = (ms) => new Promise(r => setTimeout(r, ms));
function stepLabel(step) {
  const a = step.action;
  if (a === 'navigate' || a === 'new_tab') return 'Opening ' + step.url;
  if (a === 'search') return 'Searching: ' + step.query;
  if (a === 'click') return 'Clicking "' + step.target + '"';
  if (a === 'type') return 'Typing: ' + (step.text || '').slice(0, 40);
  if (a === 'submit') return 'Submitting';
  if (a === 'scroll') return 'Scrolling ' + (step.direction || 'down');
  if (a === 'read') return 'Reading the page…';
  if (a === 'play' || a === 'play_youtube') return 'Playing "' + (step.query || step.song || '') + '" on YouTube';
  if (a === 'research') return 'Researching: ' + (step.query || step.topic || '');
  if (a === 'email') return 'Drafting an email to ' + (step.to || '…');
  if (a === 'login') return 'Filling your login (not the password)';
  if (a === 'fill_profile' || a === 'setup_profile') return 'Filling the profile form';
  if (a === 'done') return step.text || 'Done';
  return a;
}

// ═══════════════════════════════════════════════════════════════════
// FAST-PATH ROUTER — deterministic handling of essential intents so they
// ALWAYS work regardless of how well the small local model emits JSON.
// Returns true if it fully handled the task.
// ═══════════════════════════════════════════════════════════════════
async function playYoutube(query) {
  const card = addStepCard('Opening YouTube for "' + query + '"…');
  await bg({ type: 'SET_BADGE', on: true, text: 'O-AI is playing music…' });
  await bg({ type: 'NAVIGATE', url: 'https://www.youtube.com/results?search_query=' + encodeURIComponent(query) });
  await wait(2400); // let results render
  card.ok('Found results for "' + query + '"');
  const click = addStepCard('Clicking the first video…');
  let r = await bg({ type: 'CLICK_FIRST_VIDEO' });
  if (!r || !r.ok) { await wait(1600); r = await bg({ type: 'CLICK_FIRST_VIDEO' }); } // retry once after more load time
  await bg({ type: 'SET_BADGE', on: false });
  if (r && r.ok) { click.ok('▶ Playing: ' + (r.title || query)); addMsg('ai', '▶ Now playing **' + (r.title || query) + '** on YouTube. Enjoy! 🎵'); return true; }
  click.fail('Couldn\'t auto-click the result — the search is open for you.');
  addMsg('ai', 'I opened the YouTube search for "' + query + '" but couldn\'t auto-play it. Click the top video to start.');
  return true;
}

async function draftEmailFromTask(task, to) {
  showTyping();
  let profileCtx = '';
  if (state.userProfile && state.userProfile.summary) profileCtx = '\nAbout the sender (the user): ' + state.userProfile.summary.slice(0, 300);
  if (state.profileEmail) profileCtx += '\nSender email: ' + state.profileEmail;
  const senderName = (state.userProfile && state.userProfile.askedFacts && state.userProfile.askedFacts.name) || '';
  const res = await callModel([
    { role: 'system', content: 'You are O-AI, writing a real email on behalf of the user. Write a COMPLETE, warm, natural, human email — not a template, no [placeholders], no "[Your Name]" unless you sign with the known name. Sound like a thoughtful person, not a robot. Reply ONLY as JSON: {"subject":"...","body":"..."} with \\n for line breaks.' + (senderName ? ' Sign off as "' + senderName + '".' : '') },
    { role: 'user', content: 'Write this email. Request: ' + task + profileCtx }
  ], 900);
  hideTyping();
  if (!res.ok) { addMsg('ai', '⚠️ ' + res.error); return true; }
  let subject = '', body = '';
  const parsed = parsePlan(res.text);
  if (parsed && (parsed.subject || parsed.body)) { subject = parsed.subject || ''; body = parsed.body || ''; }
  else { body = res.text.trim(); subject = (task.match(/about\s+(.+)$/i) || [, 'Quick note'])[1]; }
  addMsg('ai', 'I\'ve written this for you — tweak anything, then hit Send and I\'ll actually send it. ✍️');
  renderEmailDraft(to || '', subject, body);
  return true;
}

async function fastRoute(task) {
  const t = task.trim();
  const tl = t.toLowerCase();

  // 1) PLAY <something> [on youtube] → actually play it
  if (/\bplay\b/.test(tl) && !/\bplaylist\b|\bplay (?:store|games?)\b|how (?:do|to)/.test(tl)) {
    let q = t.replace(/^.*?\bplay\s+/i, '')
      .replace(/\b(?:on|in|from|using)\s+youtube\b/ig, '')
      .replace(/\b(?:the\s+)?(?:song|video|music|track|audio)\b/ig, '')
      .replace(/\bfor me\b/ig, '').replace(/\bplease\b/ig, '').trim();
    if (q) { await playYoutube(q); return true; }
  }

  // 2) EMAIL / MAIL someone → write + show send card.
  // Requires real SEND intent (verb + mail) — NOT just the word "email" appearing
  // (so "find the contact email on this page" goes to the planner instead).
  const emailSend =
    /\b(?:write|send|compose|draft|shoot|drop)\b[\s\S]{0,30}\b(?:e?mail|message)\b/i.test(t) ||
    /\b(?:e?mail|mail)\s+[\w.+-]+@/i.test(t) ||
    /\b(?:e?mail|mail)\s+to\s+\w+/i.test(t) ||
    /^(?:e?mail|mail)\s+\w+/i.test(tl);
  const emailBlock = /\bon (?:this|the) (?:page|site|tab)\b|\b(?:find|check|read|open|search)\b[\s\S]{0,20}\b(?:e?mail|inbox)\b|\bmy inbox\b/i.test(tl);
  if (emailSend && !emailBlock) {
    let addr = (t.match(/[\w.+-]+@[\w-]+\.[\w.-]+/) || [])[0] || '';
    if (!addr && /\b(?:to\s+)?(?:me|myself)\b/i.test(tl) && state.profileEmail) addr = state.profileEmail;
    await draftEmailFromTask(t, addr);
    return true;
  }

  // 3) SEARCH / GOOGLE / LOOK UP / SEO → real search in the tab
  const sm = t.match(/^(?:search(?: for| up)?|google|look up|find(?: me)?|seo(?: for| of| search)?)\s+(.+)/i);
  if (sm && !/\bon (?:this|the) (?:page|site)\b/i.test(tl)) {
    const q = sm[1].trim();
    const card = addStepCard('Searching: ' + q);
    await bg({ type: 'SEARCH', query: q });
    await wait(900);
    card.ok('Searched Google for "' + q + '"');
    addMsg('ai', 'Here are the results for **' + q + '**. Want me to open or summarize any of them?');
    return true;
  }

  return false;
}

// ───────────────────────── Main agent flow ─────────────────────────
async function handleTask(task) {
  if (state.busy) return;
  state.busy = true; $('send-btn').disabled = true;
  addMsg('usr', task);
  await refreshTab();

  // Deterministic fast-path for essential tasks (play, email, search)
  try {
    const handled = await fastRoute(task);
    if (handled) { state.busy = false; $('send-btn').disabled = false; return; }
  } catch (e) { /* fall through to the planner */ }

  showTyping();

  try {
    const context = await gatherContext(task);
    const messages = [
      { role: 'system', content: buildSystemPrompt() },
      { role: 'user', content: (context ? context + '\n\n' : '') + 'USER TASK: ' + task }
    ];
    const res = await callModel(messages, 1400);
    hideTyping();

    if (!res.ok) { addMsg('ai', '⚠️ ' + res.error); return; }

    const plan = parsePlan(res.text);
    if (!plan) { addMsg('ai', res.text.trim() || 'I couldn\'t form a plan for that.'); return; }

    if (plan.answer && (!plan.steps || !plan.steps.length)) { addMsg('ai', plan.answer); return; }
    if (plan.summary) addMsg('ai', plan.summary);

    const steps = plan.steps || [];
    if (!steps.length && plan.answer) { addMsg('ai', plan.answer); return; }

    // ── Fast Mode gate ──
    // When Fast Mode is OFF, ask once before running a plan that changes things
    // (anything beyond read). Email/login keep their own review regardless.
    const changesThings = steps.some(s => !['read', 'done'].includes((s.action || '').toLowerCase()));
    if (!state.fastMode && changesThings && steps.length) {
      const list = steps.map((s, i) => (i + 1) + '. ' + stepLabel(s)).join('\n');
      const go = await confirmAction('Here\'s my plan — run it?\n\n' + list);
      if (!go) { addMsg('ai', 'No problem, I\'ll hold off. (Tip: turn on Fast Mode in Settings to skip this.)'); return; }
    }

    // Mark the controlled tab visually
    bg({ type: 'SET_BADGE', on: true, text: 'O-AI is working…' });

    let paused = false;
    for (const step of steps) {
      const card = addStepCard(stepLabel(step));
      let r;
      try { r = await executeStep(step); }
      catch (e) { r = { ok: false, error: e.message }; }

      if (r && r.done) { card.ok(r.text || 'Done'); addMsg('ai', r.text || '✅ All done!'); break; }
      if (r && r.drafted) { card.ok('Email drafted — review it above'); continue; }
      if (r && r.played) { card.ok('▶ Playing'); continue; }
      if (r && r.loginPaused) { card.ok('Filled login — waiting for your password'); paused = true; break; }
      if (r && r.ok) card.ok();
      else {
        card.fail(stepLabel(step) + ' — ' + ((r && r.error) || 'failed'));
        // one smart retry for click/type (page may not have been ready)
        if ((step.action === 'click' || step.action === 'type')) {
          await wait(1200);
          const retry = await executeStep(step);
          if (retry && retry.ok) card.ok(stepLabel(step) + ' (recovered)');
        }
      }
      await refreshTab();
    }

    bg({ type: 'SET_BADGE', on: false });
    const hasOwnClosing = steps.some(s => ['done', 'email', 'play', 'play_youtube', 'research', 'read'].includes((s.action || '').toLowerCase()));
    if (!paused && !hasOwnClosing) addMsg('ai', '✅ Done.');
  } catch (err) {
    hideTyping(); addMsg('ai', '⚠️ ' + err.message);
    bg({ type: 'SET_BADGE', on: false });
  } finally {
    state.busy = false; $('send-btn').disabled = false;
  }
}

// ── Save the user's answers to profile questions ──
async function saveProfileAnswers(text) {
  addMsg('usr', text);
  const qs = state._pendingQuestions || [];
  state._pendingQuestions = null;
  showTyping();
  const res = await callModel([
    { role: 'system', content: 'Extract durable facts about the user from their answer. Return ONLY a JSON object of key:value pairs (keys like name, email, phone, city, job, hobby, etc.). No prose.' },
    { role: 'user', content: 'Questions asked:\n' + qs.join('\n') + '\n\nUser answered: ' + text }
  ], 300);
  hideTyping();
  let facts = {};
  if (res.ok) { try { const m = res.text.match(/\{[\s\S]*\}/); if (m) facts = JSON.parse(m[0]); } catch (e) {} }
  state.userProfile = state.userProfile || {};
  state.userProfile.askedFacts = Object.assign({}, state.userProfile.askedFacts, facts);
  state.userProfile.updated = Date.now();
  await chrome.storage.local.set({ userProfile: state.userProfile });
  try { await fetch(state.bridgeUrl + '/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: state.userProfile }) }); } catch (e) {}
  addMsg('ai', 'Got it — I\'ll remember that. ' + (Object.keys(facts).length ? '(' + Object.keys(facts).join(', ') + ')' : ''));
}

// ───────────────────────── Events ─────────────────────────
function send() {
  const inp = $('task-inp');
  const t = inp.value.trim();
  if (!t || state.busy) return;
  inp.value = ''; inp.style.height = 'auto';
  if (state._pendingQuestions && state._pendingQuestions.length) { saveProfileAnswers(t); return; }
  handleTask(t);
}

$('send-btn').addEventListener('click', send);
$('task-inp').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
$('task-inp').addEventListener('input', function () { this.style.height = 'auto'; this.style.height = Math.min(this.scrollHeight, 100) + 'px'; });

document.querySelectorAll('.chip').forEach(c => c.addEventListener('click', async () => {
  if (state.busy) return;
  const act = c.dataset.act;
  if (act === 'learn-me') { state.busy = true; $('send-btn').disabled = true; try { await buildUserProfile({ force: true }); } finally { state.busy = false; $('send-btn').disabled = false; } return; }
  if (act === 'music') { state.busy = true; $('send-btn').disabled = true; try { await analyzeMusicTaste(); } finally { state.busy = false; $('send-btn').disabled = false; } return; }
  if (c.dataset.q) handleTask(c.dataset.q);
}));

$('settings-btn').addEventListener('click', () => $('settings-overlay').classList.remove('hidden'));
$('settings-close').addEventListener('click', () => $('settings-overlay').classList.add('hidden'));
$('settings-save').addEventListener('click', saveSettings);
$('set-key-eye').addEventListener('click', () => {
  const k = $('set-key'); k.type = k.type === 'password' ? 'text' : 'password';
});

// Messages from background (tab changes, context-menu prompts)
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'CONTROLLED_TAB') setControlledTab(msg.tab);
  if (msg.type === 'CONTEXT_PROMPT' && msg.text) handleTask(msg.text);
});

// ───────────────────────── Init ─────────────────────────
(async function init() {
  await loadSettings();
  await connectBridge();
  await refreshTab();
  await refreshProfile();
  // Merge any profile the desktop app already has (so app + extension agree)
  try {
    const r = await fetch(state.bridgeUrl + '/profile');
    const j = await r.json();
    if (j && j.ok && j.profile) state.userProfile = Object.assign({}, j.profile, state.userProfile);
  } catch (e) {}
  setInterval(connectBridge, 8000); // keep the connection status fresh
})();
