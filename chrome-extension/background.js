// ════════════════════════════════════════════════════════════════════
// O-AI Browser Agent — Background Service Worker (Manifest V3)
// Handles: side-panel open, tab tracking ("which tab is in control"),
// history & profile access, and executing real browser actions on pages.
// ════════════════════════════════════════════════════════════════════

// Open the side panel when the toolbar icon is clicked
chrome.runtime.onInstalled.addListener(() => {
  try { chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }); } catch (e) {}
  // Right-click context menu → send selection to O-AI
  try {
    chrome.contextMenus.create({ id: 'oai-ask', title: 'Ask O-AI about "%s"', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'oai-page', title: 'Summarize this page with O-AI', contexts: ['page'] });
  } catch (e) {}
});

chrome.contextMenus && chrome.contextMenus.onClicked.addListener((info) => {
  const text = info.menuItemId === 'oai-page'
    ? 'Summarize this page'
    : ('Tell me about: ' + (info.selectionText || ''));
  chrome.runtime.sendMessage({ type: 'CONTEXT_PROMPT', text }).catch(() => {});
});

// ── Track the active tab so the panel can show "Controlling: <tab>" ──
let controlledTabId = null;

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab || null;
}

function broadcastControlled(tab) {
  controlledTabId = tab ? tab.id : null;
  chrome.runtime.sendMessage({
    type: 'CONTROLLED_TAB',
    tab: tab ? { id: tab.id, title: tab.title, url: tab.url, favIconUrl: tab.favIconUrl } : null
  }).catch(() => {});
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try { const tab = await chrome.tabs.get(tabId); broadcastControlled(tab); } catch (e) {}
});
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (tabId === controlledTabId && (info.title || info.url || info.status === 'complete')) broadcastControlled(tab);
});

// ── Inject a function into a tab and return its result ──
async function runInTab(tabId, func, args) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args: args || [] });
  return res ? res.result : null;
}

// ── Page-side action functions (run inside the page context) ──
function _pageReadText() {
  const title = document.title;
  const url = location.href;
  // Collect visible, meaningful text
  const walker = document.createElement('div');
  walker.innerHTML = document.body ? document.body.innerHTML : '';
  // Use innerText of body but cap it
  let text = (document.body && document.body.innerText) ? document.body.innerText : '';
  text = text.replace(/\s+/g, ' ').trim().slice(0, 12000);
  // Collect clickable elements (links + buttons) with their labels
  const clickables = [];
  document.querySelectorAll('a,button,[role="button"],input[type="submit"]').forEach((el, i) => {
    if (i > 120) return;
    const label = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (label && label.length < 80) clickables.push(label);
  });
  return { title, url, text, clickables: [...new Set(clickables)].slice(0, 60) };
}

function _pageClickByText(target) {
  const t = (target || '').toLowerCase().trim();
  const els = [...document.querySelectorAll('a,button,[role="button"],input[type="submit"],[onclick]')];
  // exact, then contains
  let el = els.find(e => ((e.innerText || e.value || '').toLowerCase().trim() === t));
  if (!el) el = els.find(e => ((e.innerText || e.value || e.getAttribute('aria-label') || '').toLowerCase().includes(t)));
  if (el) { el.scrollIntoView({ block: 'center' }); el.click(); return { ok: true, clicked: (el.innerText || el.value || t).slice(0, 60) }; }
  return { ok: false, error: 'No clickable element matching "' + target + '"' };
}

function _pageTypeText(args) {
  const { text, selector } = args;
  let field;
  if (selector) field = document.querySelector(selector);
  if (!field) field = document.activeElement;
  if (!field || !('value' in field || field.isContentEditable)) {
    field = document.querySelector('input[type="text"],input[type="search"],input[type="email"],input:not([type]),textarea,[contenteditable="true"]');
  }
  if (!field) return { ok: false, error: 'No input field found' };
  // SAFETY: never type into a password / secret field. The user must do that themselves.
  const ftype = (field.type || '').toLowerCase();
  const fname = ((field.name || '') + ' ' + (field.id || '') + ' ' + (field.autocomplete || '')).toLowerCase();
  if (ftype === 'password' || /pass|pwd|otp|cvv|card|secret/.test(fname)) {
    return { ok: false, password: true, error: 'That is a password/secret field — O-AI will not type it. Please enter it yourself.' };
  }
  field.focus();
  if (field.isContentEditable) { field.textContent = text; }
  else { field.value = text; }
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, typed: text.slice(0, 60) };
}

// Fill a login form's IDENTIFIER (email/username) only, then report whether a
// password field exists so the agent can hand off to the user for the secret.
function _pageFillLogin(args) {
  const { identifier } = args;
  const idField = document.querySelector(
    'input[type="email"],input[autocomplete="username"],input[name*="email" i],input[name*="user" i],input[id*="email" i],input[id*="user" i],input[type="text"]'
  );
  let filledId = false;
  if (idField && identifier) {
    idField.focus();
    idField.value = identifier;
    idField.dispatchEvent(new Event('input', { bubbles: true }));
    idField.dispatchEvent(new Event('change', { bubbles: true }));
    filledId = true;
  }
  const pwField = document.querySelector('input[type="password"]');
  if (pwField) { try { pwField.focus(); pwField.scrollIntoView({ block: 'center' }); } catch (e) {} }
  return { ok: true, filledId, hasPassword: !!pwField };
}

// Read a page's form fields (labels + types) so the agent can help set up a profile.
function _pageDetectForm() {
  const fields = [];
  document.querySelectorAll('input,select,textarea').forEach((el, i) => {
    if (i > 60) return;
    const type = (el.type || el.tagName || '').toLowerCase();
    if (type === 'hidden') return;
    let label = el.getAttribute('aria-label') || el.placeholder || el.name || el.id || '';
    const lblEl = el.id ? document.querySelector('label[for="' + el.id + '"]') : null;
    if (lblEl) label = lblEl.innerText || label;
    fields.push({ label: (label || '').slice(0, 60).trim(), type, secret: (type === 'password') });
  });
  return { url: location.href, title: document.title, fields };
}

function _pageSubmit() {
  const field = document.activeElement;
  if (field) {
    const form = field.closest && field.closest('form');
    if (form) { form.requestSubmit ? form.requestSubmit() : form.submit(); return { ok: true }; }
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    return { ok: true };
  }
  return { ok: false, error: 'No focused field to submit' };
}

function _pageScroll(direction) {
  const amount = (direction === 'up') ? -window.innerHeight * 0.85 : window.innerHeight * 0.85;
  window.scrollBy({ top: amount, behavior: 'smooth' });
  return { ok: true, scrollY: window.scrollY };
}

// Deep-read the WHOLE page (not just the viewport): clean text, headings, links.
function _pageDeepRead() {
  let text = '';
  if (document.body) {
    const clone = document.body.cloneNode(true);
    clone.querySelectorAll('script,style,noscript,svg').forEach(e => e.remove());
    text = (clone.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
  }
  const headings = [...document.querySelectorAll('h1,h2,h3')].map(h => (h.innerText || '').trim()).filter(Boolean).slice(0, 50);
  const links = [...document.querySelectorAll('a[href]')].map(a => ({ t: (a.innerText || '').trim().slice(0, 70), h: a.href })).filter(l => l.t).slice(0, 100);
  return { title: document.title, url: location.href, headings, links, text: text.slice(0, 30000), length: text.length };
}

// Extract REAL contacts from the entire DOM — never invented. Emails/phones/socials.
function _pageExtractContacts() {
  const emails = new Set(), phones = new Set(), socials = new Set();
  // mailto: / tel: links are the highest-confidence source
  document.querySelectorAll('a[href^="mailto:"]').forEach(a => { const e = decodeURIComponent(a.getAttribute('href').replace(/^mailto:/i, '').split('?')[0]).trim(); if (/@/.test(e)) emails.add(e); });
  document.querySelectorAll('a[href^="tel:"]').forEach(a => { const p = a.getAttribute('href').replace(/^tel:/i, '').trim(); if (p.replace(/\D/g, '').length >= 7) phones.add(p); });
  // Text scan
  const text = (document.body ? document.body.innerText : '') + ' ' + [...document.querySelectorAll('[content],[data-email]')].map(e => e.getAttribute('content') || e.getAttribute('data-email') || '').join(' ');
  (text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []).forEach(e => emails.add(e));
  // Conservative phone patterns (avoid matching random number runs)
  (text.match(/\+\d[\d\s().-]{8,}\d/g) || []).forEach(p => { if (p.replace(/\D/g, '').length >= 9 && p.replace(/\D/g, '').length <= 15) phones.add(p.trim()); });
  (text.match(/\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/g) || []).forEach(p => phones.add(p.trim()));
  // Social profile links
  document.querySelectorAll('a[href]').forEach(a => { const h = a.href; if (/(?:instagram|twitter|x|facebook|linkedin|youtube|github|t\.me|wa\.me|whatsapp|tiktok)\.com?\//i.test(h)) socials.add(h.split('?')[0]); });
  return { url: location.href, title: document.title, emails: [...emails].slice(0, 60), phones: [...phones].slice(0, 40), socials: [...socials].slice(0, 50) };
}

// Click Gmail's Send button on an open compose window (real send, no SMTP).
function _pageGmailClickSend() {
  const btn = document.querySelector('[aria-label^="Send"][role="button"], div[role="button"][data-tooltip^="Send"], div[role="button"][aria-label*="Send"]');
  if (btn) { btn.click(); return { ok: true, via: 'button' }; }
  const body = document.querySelector('div[aria-label="Message Body"], div[role="textbox"][aria-label*="Message"]');
  if (body) { body.focus(); body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, ctrlKey: true, bubbles: true })); return { ok: true, via: 'ctrl-enter' }; }
  return { ok: false, error: 'Gmail Send button not found (is the compose window open?)' };
}

// Open an Instagram DM thread by display name (or the top/most-recent chat).
// Works on the Instagram inbox page; matches the name the user actually sees.
function _pageIgOpenThread(name) {
  const threads = [...document.querySelectorAll('a[href^="/direct/t/"]')];
  const list = threads.length ? threads : [...document.querySelectorAll('div[role="listitem"]')];
  if (!list.length) return { ok: false, error: 'No conversations visible yet (still loading or not logged in)' };
  // No name → the top conversation (Instagram lists most-recent first)
  if (!name) {
    const el = list[0];
    const target = el.closest('a,div[role="button"],div[role="listitem"]') || el;
    target.click();
    const label = (el.innerText || '').split('\n')[0] || 'your top chat';
    return { ok: true, opened: label.slice(0, 40) };
  }
  const n = name.toLowerCase().trim();
  // Exact-ish first, then contains
  let target = list.find(el => ((el.innerText || '').split('\n')[0] || '').toLowerCase().trim() === n)
            || list.find(el => (el.innerText || '').toLowerCase().includes(n));
  if (target) {
    const click = target.closest('a,div[role="button"],div[role="listitem"]') || target;
    click.click();
    return { ok: true, opened: name };
  }
  // List who IS there so the agent can be honest / pick the closest
  const names = list.slice(0, 12).map(el => ((el.innerText || '').split('\n')[0] || '').trim()).filter(Boolean);
  return { ok: false, notFound: true, available: names, error: 'No chat named "' + name + '" in your DM list' };
}

// Type into an Instagram / chat message box and send it (Enter). Best-effort.
function _pageChatTypeSend(args) {
  const box = document.querySelector('div[role="textbox"][contenteditable="true"], textarea[placeholder*="Message" i], div[aria-label*="Message" i][contenteditable="true"]');
  if (!box) return { ok: false, error: 'No message box found — open the chat with the person first.' };
  box.focus();
  const text = args.text || '';
  if (box.tagName === 'TEXTAREA') { box.value = text; box.dispatchEvent(new Event('input', { bubbles: true })); }
  else { document.execCommand && document.execCommand('insertText', false, text); if (!box.innerText) box.textContent = text; box.dispatchEvent(new Event('input', { bubbles: true })); }
  // Press Enter to send
  setTimeout(() => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true })); box.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true })); }, 120);
  return { ok: true, typed: text.slice(0, 60) };
}

// Click the first real video on a YouTube results page (actually plays the song).
function _pageClickFirstVideo() {
  const sels = ['a#video-title', 'a#video-title-link', 'ytd-video-renderer a#thumbnail', 'ytd-rich-item-renderer a#thumbnail', 'a.ytd-video-renderer'];
  let link = null;
  for (const s of sels) {
    const cands = [...document.querySelectorAll(s)];
    link = cands.find(a => a.href && /\/watch\?v=/.test(a.href));
    if (link) break;
  }
  if (!link) { const any = [...document.querySelectorAll('a[href*="/watch?v="]')]; link = any.find(a => a.offsetParent !== null) || any[0]; }
  if (link) { link.scrollIntoView({ block: 'center' }); link.click(); return { ok: true, title: (link.title || link.getAttribute('aria-label') || link.innerText || 'video').slice(0, 90) }; }
  return { ok: false, error: 'No video result found yet (page may still be loading)' };
}

// ── Central message router ──
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.type) {
        case 'GET_ACTIVE_TAB': {
          const tab = await getActiveTab();
          if (tab) broadcastControlled(tab);
          sendResponse({ ok: true, tab: tab ? { id: tab.id, title: tab.title, url: tab.url, favIconUrl: tab.favIconUrl } : null });
          break;
        }
        case 'LIST_TABS': {
          const tabs = await chrome.tabs.query({ currentWindow: true });
          sendResponse({ ok: true, tabs: tabs.map(t => ({ id: t.id, title: t.title, url: t.url, active: t.active })) });
          break;
        }
        case 'GET_PROFILE': {
          chrome.identity.getProfileUserInfo({ accountStatus: 'ANY' }, (info) => {
            sendResponse({ ok: true, email: info.email || '', id: info.id || '' });
          });
          return true; // async
        }
        case 'GET_HISTORY': {
          const items = await chrome.history.search({ text: '', maxResults: msg.limit || 40, startTime: 0 });
          sendResponse({ ok: true, history: items.map(h => ({ title: h.title, url: h.url, visits: h.visitCount, last: h.lastVisitTime })) });
          break;
        }
        case 'GET_HISTORY_DEEP': {
          // Pull a large window of history for profiling (titles + urls + visit counts).
          const days = msg.days || 120;
          const start = Date.now() - days * 86400000;
          const items = await chrome.history.search({ text: '', maxResults: msg.limit || 1500, startTime: start });
          sendResponse({ ok: true, history: items.map(h => ({ title: h.title || '', url: h.url || '', visits: h.visitCount || 1, last: h.lastVisitTime || 0 })) });
          break;
        }
        case 'FILL_LOGIN': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageFillLogin, [{ identifier: msg.identifier }]);
          sendResponse(r || { ok: false, error: 'No result' });
          break;
        }
        case 'DETECT_FORM': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageDetectForm);
          sendResponse(r ? { ok: true, form: r } : { ok: false, error: 'No form found' });
          break;
        }
        case 'READ_PAGE': {
          const tab = await getActiveTab();
          if (!tab) { sendResponse({ ok: false, error: 'No active tab' }); break; }
          const data = await runInTab(tab.id, _pageReadText);
          sendResponse({ ok: true, page: data });
          break;
        }
        case 'NAVIGATE': {
          let url = msg.url || '';
          if (!/^https?:\/\//i.test(url)) url = 'https://' + url.replace(/^\/+/, '');
          const tab = await getActiveTab();
          if (msg.newTab || !tab) { const nt = await chrome.tabs.create({ url }); broadcastControlled(nt); }
          else { await chrome.tabs.update(tab.id, { url }); }
          sendResponse({ ok: true, url });
          break;
        }
        case 'SEARCH': {
          const url = 'https://www.google.com/search?q=' + encodeURIComponent(msg.query || '');
          const tab = await getActiveTab();
          if (tab) await chrome.tabs.update(tab.id, { url });
          else await chrome.tabs.create({ url });
          sendResponse({ ok: true, url });
          break;
        }
        case 'CLICK': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageClickByText, [msg.target]);
          sendResponse(r || { ok: false, error: 'No result' });
          break;
        }
        case 'TYPE': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageTypeText, [{ text: msg.text, selector: msg.selector }]);
          sendResponse(r || { ok: false, error: 'No result' });
          break;
        }
        case 'SUBMIT': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageSubmit);
          sendResponse(r || { ok: false, error: 'No result' });
          break;
        }
        case 'SCROLL': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageScroll, [msg.direction || 'down']);
          sendResponse(r || { ok: false, error: 'No result' });
          break;
        }
        case 'CLICK_FIRST_VIDEO': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageClickFirstVideo);
          sendResponse(r || { ok: false, error: 'No result' });
          break;
        }
        case 'DEEP_READ': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageDeepRead);
          sendResponse(r ? { ok: true, page: r } : { ok: false, error: 'Could not read page' });
          break;
        }
        case 'EXTRACT_CONTACTS': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageExtractContacts);
          sendResponse(r ? { ok: true, contacts: r } : { ok: false, error: 'Could not scan page' });
          break;
        }
        case 'GMAIL_SEND_CLICK': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageGmailClickSend);
          sendResponse(r || { ok: false, error: 'No result' });
          break;
        }
        case 'CHAT_TYPE_SEND': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageChatTypeSend, [{ text: msg.text }]);
          sendResponse(r || { ok: false, error: 'No result' });
          break;
        }
        case 'IG_OPEN_THREAD': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageIgOpenThread, [msg.name || '']);
          sendResponse(r || { ok: false, error: 'No result' });
          break;
        }
        case 'SET_BADGE': {
          const tab = await getActiveTab();
          if (tab) chrome.tabs.sendMessage(tab.id, { type: 'OAI_BADGE', on: !!msg.on, text: msg.text }).catch(() => {});
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ ok: false, error: 'Unknown message type: ' + msg.type });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err.message });
    }
  })();
  return true; // keep the channel open for async sendResponse
});
