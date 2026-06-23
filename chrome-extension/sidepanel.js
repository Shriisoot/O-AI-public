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
  modelLoaded: false,
  tab: null,
  profileEmail: '',
  history: [],
  busy: false,
  convo: []  // running chat history for follow-ups
};

// ───────────────────────── Settings persistence ─────────────────────────
async function loadSettings() {
  const s = await chrome.storage.local.get(['bridgeUrl', 'provider', 'apiKey', 'allowHistory', 'allowProfile']);
  if (s.bridgeUrl) state.bridgeUrl = s.bridgeUrl;
  state.provider = s.provider || '';
  state.apiKey = s.apiKey || '';
  state.allowHistory = s.allowHistory !== false;
  state.allowProfile = s.allowProfile !== false;
  $('set-bridge').value = state.bridgeUrl;
  $('set-provider').value = state.provider;
  $('set-key').value = state.apiKey;
  $('set-history').checked = state.allowHistory;
  $('set-profile').checked = state.allowProfile;
}
async function saveSettings() {
  state.bridgeUrl = $('set-bridge').value.trim() || 'http://127.0.0.1:7421';
  state.provider = $('set-provider').value;
  state.apiKey = ($('set-key').value || '').replace(/[^\x21-\x7E]/g, '').trim(); // strip hidden chars
  state.allowHistory = $('set-history').checked;
  state.allowProfile = $('set-profile').checked;
  await chrome.storage.local.set({
    bridgeUrl: state.bridgeUrl, provider: state.provider, apiKey: state.apiKey,
    allowHistory: state.allowHistory, allowProfile: state.allowProfile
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
    '• {"action":"type","text":"...","selector":"OPTIONAL css selector"} — type into a field',
    '• {"action":"submit"}                          — submit the focused form / press Enter',
    '• {"action":"scroll","direction":"down"|"up"}',
    '• {"action":"read","goal":"what to find or summarize from the page"} — read the page text, then answer the goal',
    '• {"action":"done","text":"friendly summary of what you did"}',
    '',
    'RULES:',
    '1. If the user just asked a question and the answer is in CURRENT PAGE or HISTORY below, put it in "answer" — no steps needed.',
    '2. Use REAL urls only (https://...). Never placeholders like "the website" or "<url>".',
    '3. After a navigate/search, the next steps run on the new page.',
    '4. Keep steps minimal. End multi-step plans with a "done" step.',
    '5. Never invent facts — only state what the page/history actually shows.'
  ].join('\n');
}

// ───────────────────────── Context gathering ─────────────────────────
async function gatherContext(task) {
  const parts = [];
  if (state.tab) parts.push('CURRENT TAB:\nTitle: ' + (state.tab.title || '') + '\nURL: ' + (state.tab.url || ''));
  if (state.allowProfile && state.profileEmail) parts.push('SIGNED-IN PROFILE: ' + state.profileEmail);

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
  if (a === 'done') return step.text || 'Done';
  return a;
}

// ───────────────────────── Main agent flow ─────────────────────────
async function handleTask(task) {
  if (state.busy) return;
  state.busy = true; $('send-btn').disabled = true;
  addMsg('usr', task);
  await refreshTab();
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

    // Mark the controlled tab visually
    bg({ type: 'SET_BADGE', on: true, text: 'O-AI is working…' });

    for (const step of steps) {
      const card = addStepCard(stepLabel(step));
      let r;
      try { r = await executeStep(step); }
      catch (e) { r = { ok: false, error: e.message }; }

      if (r && r.done) { card.ok(r.text || 'Done'); addMsg('ai', r.text || '✅ All done!'); break; }
      if (r && r.ok) card.ok();
      else {
        card.fail(stepLabel(step) + ' — ' + ((r && r.error) || 'failed'));
        // one smart retry for click (page may not have been ready)
        if ((step.action === 'click' || step.action === 'type') ) {
          await wait(1200);
          const retry = await executeStep(step);
          if (retry && retry.ok) card.ok(stepLabel(step) + ' (recovered)');
        }
      }
      await refreshTab();
    }

    bg({ type: 'SET_BADGE', on: false });
    if (!steps.some(s => (s.action || '') === 'done')) addMsg('ai', '✅ Done.');
  } catch (err) {
    hideTyping(); addMsg('ai', '⚠️ ' + err.message);
    bg({ type: 'SET_BADGE', on: false });
  } finally {
    state.busy = false; $('send-btn').disabled = false;
  }
}

// ───────────────────────── Events ─────────────────────────
function send() {
  const inp = $('task-inp');
  const t = inp.value.trim();
  if (!t || state.busy) return;
  inp.value = ''; inp.style.height = 'auto';
  handleTask(t);
}

$('send-btn').addEventListener('click', send);
$('task-inp').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
$('task-inp').addEventListener('input', function () { this.style.height = 'auto'; this.style.height = Math.min(this.scrollHeight, 100) + 'px'; });

document.querySelectorAll('.chip').forEach(c => c.addEventListener('click', () => {
  if (state.busy) return;
  handleTask(c.dataset.q);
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
  setInterval(connectBridge, 8000); // keep the connection status fresh
})();
