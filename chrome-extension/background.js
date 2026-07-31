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
let _incogWin = null; // reused incognito window for multi-tab opens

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
  if (el) {
    el.scrollIntoView({ block: 'center' });
    try { var r = el.getBoundingClientRect(); document.dispatchEvent(new CustomEvent('oai-cursor', { detail: { x: r.left + r.width / 2, y: r.top + r.height / 2, click: true } })); } catch (e) {}
    el.click(); return { ok: true, clicked: (el.innerText || el.value || t).slice(0, 60) };
  }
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

// Fill a form INTELLIGENTLY: match each field to the right value by its label/type,
// fill ONLY what we actually know, never invent, never touch secrets, never overwrite.
// Works with React/Vue/Angular (native setter + full event sequence) and same-origin iframes.
function _pageSmartFill(data) {
  function labelOf(el) {
    let l = el.getAttribute('aria-label') || '';
    const lb = el.getAttribute('aria-labelledby');
    if (!l && lb) { try { l = lb.split(/\s+/).map(id => { const e = document.getElementById(id); return e ? e.innerText : ''; }).join(' '); } catch (e) {} }
    if (!l && el.id) { try { const le = (el.getRootNode() || document).querySelector('label[for="' + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id) + '"]'); if (le) l = le.innerText; } catch (e) {} }
    if (!l) { const p = el.closest && el.closest('label'); if (p) l = p.innerText; }
    // preceding label-ish text node / sibling
    if (!l) { let s = el.previousElementSibling; let hops = 0; while (s && hops < 2) { if (/label|span|div|p/i.test(s.tagName) && (s.innerText || '').trim().length < 50) { l = s.innerText; break; } s = s.previousElementSibling; hops++; } }
    if (!l) l = el.placeholder || '';
    l = (l + ' ' + (el.name || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute('autocomplete') || '') + ' ' + (el.getAttribute('data-testid') || ''));
    return l.replace(/\s+/g, ' ').trim().toLowerCase();
  }
  function setVal(el, val) {
    const tag = el.tagName;
    const proto = tag === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : (tag === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype);
    el.focus();
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
    try { const setter = Object.getOwnPropertyDescriptor(proto, 'value').set; setter.call(el, val); } catch (e) { try { el.value = val; } catch (x) {} }
    if (el.isContentEditable) { el.textContent = val; }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: val, inputType: 'insertText' }));
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }
  function valueFor(el) {
    const type = (el.type || '').toLowerCase();
    const lbl = labelOf(el);
    if (type === 'email' || /e-?mail/.test(lbl)) return data.email;
    if (/first[\s_]*name|given[\s_]*name|\bfname\b|\bfirst\b/.test(lbl)) return data.firstName;
    if (/last[\s_]*name|sur[\s_]*name|family[\s_]*name|\blname\b|\blast\b/.test(lbl)) return data.lastName;
    if (/full[\s_]*name|your name|\bname\b|applicant/.test(lbl)) return data.fullName;
    if (type === 'tel' || /phone|mobile|cell|contact number|whatsapp/.test(lbl)) return data.phone;
    if (type === 'url' || /website|portfolio|\burl\b|\bsite\b|linkedin|github/.test(lbl)) return data.website;
    if (/city|town/.test(lbl)) return data.city;
    if (el.tagName === 'TEXTAREA' && /cover|message|about you|why|tell us|introduce|note/.test(lbl)) return data.coverLetter;
    return '';
  }
  function collectFields(root) {
    let out = [...root.querySelectorAll('input, textarea, [contenteditable="true"]')];
    root.querySelectorAll('iframe').forEach(f => { try { if (f.contentDocument) out = out.concat(collectFields(f.contentDocument)); } catch (e) {} });
    return out;
  }
  const fields = collectFields(document);
  const filled = []; const unmatched = []; let hitSecret = false;
  for (const el of fields) {
    const type = (el.type || '').toLowerCase();
    if (['hidden', 'submit', 'button', 'file', 'checkbox', 'radio', 'image', 'reset', 'range', 'color'].includes(type)) continue;
    if (el.disabled || el.readOnly || el.offsetParent === null && !el.isContentEditable) { /* skip hidden/disabled */ if (el.offsetParent === null) continue; }
    const idn = ((el.name || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute('autocomplete') || '')).toLowerCase();
    if (type === 'password' || /pass|pwd|otp|cvv|cvc|\bcard\b|ssn|secret|security code/.test(idn)) { hitSecret = true; continue; }
    if ((el.value && el.value.trim()) || (el.isContentEditable && (el.innerText || '').trim())) continue; // never overwrite
    const val = valueFor(el);
    if (val) {
      try { const r = el.getBoundingClientRect(); document.dispatchEvent(new CustomEvent('oai-cursor', { detail: { x: r.left + r.width / 2, y: r.top + r.height / 2, click: true } })); } catch (e) {}
      setVal(el, val); filled.push((labelOf(el) || type).slice(0, 30));
    } else {
      const lbl = labelOf(el);
      if (lbl && lbl.length < 40) unmatched.push(lbl);
    }
  }
  return { ok: true, filled, unmatched: [...new Set(unmatched)].slice(0, 12), hitSecret };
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
// Returns {notReady:true} when the list hasn't rendered yet so the caller can poll.
function _pageIgOpenThread(name) {
  let rows = [...document.querySelectorAll('a[href^="/direct/t/"]')];
  if (!rows.length) {
    const pane = document.querySelector('div[aria-label*="Chats" i], div[aria-label*="conversation" i], div[role="list"]');
    if (pane) rows = [...pane.querySelectorAll('[role="listitem"], div[role="button"], a')];
  }
  if (!rows.length) rows = [...document.querySelectorAll('[role="listitem"]')];
  rows = rows.filter(el => (el.innerText || '').trim().length > 0);
  if (!rows.length) return { ok: false, notReady: true, error: 'conversation list not loaded yet' };

  if (!name) {
    const el = rows[0];
    (el.closest('a,div[role="button"],[role="listitem"]') || el).click();
    return { ok: true, opened: ((el.innerText || '').split('\n')[0] || 'your top chat').slice(0, 40) };
  }
  const n = name.toLowerCase().trim();
  let target = rows.find(el => ((el.innerText || '').split('\n')[0] || '').toLowerCase().trim() === n)
            || rows.find(el => (el.innerText || '').toLowerCase().includes(n));
  if (target) { (target.closest('a,div[role="button"],[role="listitem"]') || target).click(); return { ok: true, opened: name }; }
  const names = [...new Set(rows.slice(0, 15).map(el => ((el.innerText || '').split('\n')[0] || '').trim()).filter(Boolean))];
  return { ok: false, notFound: true, available: names, error: 'No chat named "' + name + '" in your DM list' };
}

// Type into a chat message box and send. Tries Send button, then Enter. Polls-friendly.
function _pageChatTypeSend(args) {
  const box = document.querySelector('div[contenteditable="true"][role="textbox"], div[aria-label*="Message" i][contenteditable="true"], textarea[placeholder*="Message" i], div[role="textbox"][contenteditable="true"], textarea[dir="auto"]');
  if (!box) return { ok: false, notReady: true, error: 'message box not found' };
  box.focus();
  const text = args.text || '';
  if (box.tagName === 'TEXTAREA') {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(box, text); box.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    try { document.execCommand('selectAll', false, null); document.execCommand('insertText', false, text); } catch (e) {}
    if (!box.innerText) box.textContent = text;
    box.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
  }
  const sendBtn = [...document.querySelectorAll('div[role="button"],button')].find(b => /^send$/i.test((b.innerText || '').trim()));
  setTimeout(() => {
    if (sendBtn) sendBtn.click();
    else ['keydown', 'keyup'].forEach(t => box.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })));
  }, 220);
  return { ok: true, typed: text.slice(0, 60), via: sendBtn ? 'button' : 'enter' };
}

// Set the Instagram bio on the Edit Profile page (uses React's native setter).
function _pageInstagramBio(args) {
  const bio = document.querySelector('textarea[aria-label*="Bio" i], textarea[name="biography"], textarea#pepBio, textarea[maxlength="150"]');
  if (!bio) return { ok: false, notReady: true, error: 'bio field not found (open instagram.com/accounts/edit/)' };
  bio.focus();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  setter.call(bio, args.text); bio.dispatchEvent(new Event('input', { bubbles: true })); bio.dispatchEvent(new Event('change', { bubbles: true }));
  const submit = [...document.querySelectorAll('div[role="button"],button')].find(b => /^(submit|save)$/i.test((b.innerText || '').trim()));
  return { ok: true, set: args.text.slice(0, 80), hasSubmit: !!submit };
}

// Gather SEO/quality signals from the current page for an honest audit.
function _pageSeoAudit() {
  const q = s => document.querySelector(s);
  const title = document.title || '';
  const metaDesc = (q('meta[name="description"]') || {}).content || '';
  const h1 = [...document.querySelectorAll('h1')].map(h => (h.innerText || '').trim()).filter(Boolean);
  const imgs = [...document.querySelectorAll('img')];
  const bodyText = document.body ? document.body.innerText : '';
  return {
    url: location.href, title, titleLen: title.length,
    metaDesc, metaDescLen: metaDesc.length,
    h1, h1Count: h1.length, h2Count: document.querySelectorAll('h2').length,
    images: imgs.length, imagesNoAlt: imgs.filter(i => !i.getAttribute('alt')).length,
    wordCount: bodyText.split(/\s+/).filter(Boolean).length,
    links: document.querySelectorAll('a[href]').length,
    forms: document.querySelectorAll('form').length,
    hasViewport: !!q('meta[name="viewport"]'), hasOpenGraph: !!q('meta[property^="og:"]'),
    hasCanonical: !!q('link[rel="canonical"]'), hasFavicon: !!q('link[rel*="icon"]'),
    hasH1: h1.length > 0, hasContactEmail: /@[\w.-]+\.\w+/.test(bodyText),
    textSnippet: bodyText.replace(/\s+/g, ' ').slice(0, 4000)
  };
}

// Click the first real video on a YouTube results page (actually plays the song).

// On a Google/Bing results page, click the result matching a target domain/keyword
// (or the first organic result if no target). Powers "search X and open Y".
function _pageClickResultByDomain(target) {
  const tgt = (target || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].trim();
  const all = [...document.querySelectorAll('a[href^="http"]')].filter(a =>
    !/google\.[a-z]|gstatic|googleusercontent|youtube\.com\/redirect|accounts\.google|policies\.google|support\.google|webcache|translate\.google|bing\.com\/(?!ck)|microsoft\.com\/.*bing/.test(a.href)
  );
  let pick = null;
  if (tgt) pick = all.find(a => a.href.toLowerCase().includes(tgt));
  if (!pick) pick = all.find(a => a.querySelector('h3')) || all[0];
  if (pick) {
    pick.scrollIntoView({ block: 'center' });
    try { var r = pick.getBoundingClientRect(); document.dispatchEvent(new CustomEvent('oai-cursor', { detail: { x: r.left + r.width / 2, y: r.top + r.height / 2, click: true } })); } catch (e) {}
    pick.click(); return { ok: true, url: pick.href };
  }
  return { ok: false, error: 'No clickable result found on this page' };
}

// Scan the page for problems — broken images, JS errors, structural issues.
function _pageDebugScan() {
  if (!window.__oaiErrHook) {
    window.__oaiErrHook = true; window.__oaiErrors = window.__oaiErrors || [];
    window.addEventListener('error', e => { try { window.__oaiErrors.push((e.message || 'error') + (e.filename ? ' @ ' + e.filename.split('/').pop() : '')); } catch (x) {} });
    window.addEventListener('unhandledrejection', e => { try { window.__oaiErrors.push('promise: ' + ((e.reason && e.reason.message) || e.reason || '')); } catch (x) {} });
  }
  const imgs = [...document.querySelectorAll('img')];
  const broken = imgs.filter(i => i.complete && i.naturalWidth === 0).map(i => i.currentSrc || i.src).slice(0, 20);
  const mixed = location.protocol === 'https:' && [...document.querySelectorAll('[src]')].some(e => /^http:\/\//.test(e.getAttribute('src') || ''));
  return {
    url: location.href, title: document.title,
    images: imgs.length, brokenImages: broken,
    jsErrors: (window.__oaiErrors || []).slice(-30),
    links: document.querySelectorAll('a[href]').length,
    emptyLinks: [...document.querySelectorAll('a[href="#"],a[href=""],a:not([href])')].length,
    forms: document.querySelectorAll('form').length,
    mixedContent: mixed,
    viewport: !!document.querySelector('meta[name="viewport"]')
  };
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

// ── Gartic Phone: read the prompt you're being asked to draw ──
// Runs in the page. Best-effort: the drawing screen shows the sentence to draw
// near the top. We look for it in a few likely spots and fall back gracefully.
function _pageGarticReadPrompt() {
  try {
    const host = (location.hostname || '');
    if (!/garticphone\.com/i.test(host)) return { ok: false, error: 'not-gartic', host };
    // The draw screen puts the sentence in a header/label above the canvas.
    const cands = [];
    const push = (el) => { if (el) { const t = (el.textContent || '').trim(); if (t) cands.push(t); } };
    // Common containers (class names change over time, so we search broadly).
    document.querySelectorAll('header, .header, .sentence, .text, .title, h1, h2, h3, [class*="sentence"], [class*="prompt"], [class*="header"]').forEach(el => {
      const t = (el.textContent || '').trim();
      if (t && t.length >= 3 && t.length <= 120 && !/gartic|loading|waiting|invite|players?|round/i.test(t)) push(el);
    });
    // The most likely prompt is the longest short-ish sentence near the top of the page.
    let best = '';
    for (const c of cands) { if (c.length > best.length && c.length <= 120) best = c; }
    return { ok: !!best, prompt: best };
  } catch (e) { return { ok: false, error: e.message }; }
}

// ── Gartic Phone: replay vector strokes onto the drawing canvas ──
// Runs IN the page (isolated world). `payload.strokes` is an array of strokes,
// each stroke an array of [x,y] points in NORMALIZED 0..1 space. We map them into
// the real canvas rect (with padding) and replay them as pointer + mouse events so
// Gartic's own drawing code paints them. These are synthetic events — most canvas
// drawing apps accept them, but we do NOT just assume it worked: we snapshot the
// canvas (toDataURL, which works for both 2D and WebGL contexts) before and after
// drawing and compare. If the pixels never changed, we report an HONEST failure
// instead of a false "drew successfully" — this was the actual bug: the old code
// reported ok:true purely because dispatching events didn't throw, regardless of
// whether Gartic's canvas visibly responded to them.
async function _pageGarticDraw(payload) {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const snapshot = (c) => { try { return c.toDataURL(); } catch (e) { return null; } };
  try {
    const strokes = (payload && payload.strokes) || [];
    if (!strokes.length) return { ok: false, error: 'No strokes to draw' };

    // Find the drawing surface: the largest visible <canvas> on the page.
    const canvases = [...document.querySelectorAll('canvas')].filter(c => {
      const r = c.getBoundingClientRect();
      return r.width > 60 && r.height > 60 && c.offsetParent !== null;
    });
    if (!canvases.length) return { ok: false, error: 'No drawing canvas found (are you on the Gartic Phone draw screen?)' };
    canvases.sort((a, b) => {
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return (rb.width * rb.height) - (ra.width * ra.height);
    });
    const canvas = canvases[0];
    const rect = canvas.getBoundingClientRect();
    const before = snapshot(canvas);
    // Some drawing apps only accept pointer input while the canvas/window has focus.
    try { canvas.tabIndex = canvas.tabIndex || 0; canvas.focus({ preventScroll: true }); } catch (e) {}
    window.focus();

    // Draw inside a padded box so nothing clips at the edges.
    const pad = 0.08;
    const x0 = rect.left + rect.width * pad;
    const y0 = rect.top + rect.height * pad;
    const w = rect.width * (1 - pad * 2);
    const h = rect.height * (1 - pad * 2);
    const map = (p) => ({
      x: x0 + Math.max(0, Math.min(1, p[0])) * w,
      y: y0 + Math.max(0, Math.min(1, p[1])) * h
    });

    let pid = 1;
    function fire(type, pt, extra) {
      const common = {
        bubbles: true, cancelable: true, composed: true, view: window,
        clientX: pt.x, clientY: pt.y, screenX: pt.x, screenY: pt.y,
        button: 0, buttons: (extra && extra.buttons != null) ? extra.buttons : 1
      };
      // Pointer event (primary path for modern canvas apps)
      try {
        canvas.dispatchEvent(new PointerEvent('pointer' + type, Object.assign({
          pointerId: pid, pointerType: 'mouse', isPrimary: true, pressure: type === 'up' ? 0 : 0.5,
          width: 1, height: 1
        }, common)));
      } catch (e) {}
      // Mouse event (fallback for apps that still listen on mouse*)
      try { canvas.dispatchEvent(new MouseEvent('mouse' + type, common)); } catch (e) {}
    }

    // Densify a stroke so Gartic's line renderer gets enough intermediate points
    // (big gaps between points can otherwise render as straight jumps).
    function densify(points) {
      const out = [];
      for (let i = 0; i < points.length; i++) {
        const a = map(points[i]);
        out.push(a);
        if (i < points.length - 1) {
          const b = map(points[i + 1]);
          const dist = Math.hypot(b.x - a.x, b.y - a.y);
          const steps = Math.min(24, Math.max(1, Math.floor(dist / 6)));
          for (let s = 1; s < steps; s++) {
            out.push({ x: a.x + (b.x - a.x) * (s / steps), y: a.y + (b.y - a.y) * (s / steps) });
          }
        }
      }
      return out;
    }

    let drawn = 0;
    for (const stroke of strokes) {
      if (!Array.isArray(stroke) || stroke.length === 0) continue;
      const pts = densify(stroke.length === 1 ? [stroke[0], stroke[0]] : stroke);
      canvas.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, clientX: pts[0].x, clientY: pts[0].y }));
      fire('down', pts[0], { buttons: 1 });
      await sleep(8);
      for (let i = 1; i < pts.length; i++) {
        fire('move', pts[i], { buttons: 1 });
        if (i % 3 === 0) await sleep(4); // let the render loop catch up
      }
      fire('up', pts[pts.length - 1], { buttons: 0 });
      drawn++;
      await sleep(40); // pen lift between strokes
    }
    // Give the canvas's own render loop a moment to actually paint the last
    // strokes before we snapshot it — some apps draw a frame or two behind.
    await sleep(120);
    const after = snapshot(canvas);
    const changed = before !== null && after !== null && before !== after;
    if (!changed && drawn > 0) {
      return {
        ok: false,
        strokes: drawn,
        canvas: { w: Math.round(rect.width), h: Math.round(rect.height) },
        error: "Sent " + drawn + " stroke(s) but the canvas pixels never changed — Gartic's drawing surface isn't responding to synthetic input (make sure a pen/color tool is selected and you're on the actual draw screen, not a menu)."
      };
    }
    return { ok: true, strokes: drawn, canvas: { w: Math.round(rect.width), h: Math.round(rect.height) } };
  } catch (e) { return { ok: false, error: e.message }; }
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
        case 'SMART_FILL': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageSmartFill, [msg.data || {}]);
          sendResponse(r || { ok: false, error: 'No result' });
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
        case 'CLICK_RESULT': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageClickResultByDomain, [msg.target || '']);
          sendResponse(r || { ok: false, error: 'No result' });
          break;
        }
        case 'GROUP_TABS': {
          try {
            const tabs = await chrome.tabs.query({ currentWindow: true });
            const ids = tabs.map(t => t.id).filter(id => id != null);
            if (!ids.length) { sendResponse({ ok: false, error: 'No tabs' }); break; }
            const groupId = await chrome.tabs.group({ tabIds: ids });
            try { await chrome.tabGroups.update(groupId, { title: msg.title || 'O-AI', color: 'purple' }); } catch (e) {}
            sendResponse({ ok: true, count: ids.length });
          } catch (e) { sendResponse({ ok: false, error: e.message }); }
          break;
        }
        case 'DEBUG_SCAN': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageDebugScan);
          sendResponse(r ? { ok: true, scan: r } : { ok: false, error: 'Could not scan' });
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
        case 'IG_BIO': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageInstagramBio, [{ text: msg.text || '' }]);
          sendResponse(r || { ok: false, error: 'No result' });
          break;
        }
        case 'SEO_AUDIT': {
          const tab = await getActiveTab();
          const r = await runInTab(tab.id, _pageSeoAudit);
          sendResponse(r ? { ok: true, audit: r } : { ok: false, error: 'Could not audit page' });
          break;
        }
        case 'SET_BADGE': {
          const tab = await getActiveTab();
          if (tab) chrome.tabs.sendMessage(tab.id, { type: 'OAI_BADGE', on: !!msg.on, text: msg.text }).catch(() => {});
          sendResponse({ ok: true });
          break;
        }
        case 'OPEN_INCOGNITO': {
          const url = msg.url || 'https://www.google.com';
          try {
            if (_incogWin) {
              try { await chrome.tabs.create({ windowId: _incogWin, url }); sendResponse({ ok: true }); break; }
              catch (e) { _incogWin = null; } // window was closed — make a new one
            }
            const w = await chrome.windows.create({ incognito: true, url });
            _incogWin = w.id; sendResponse({ ok: true });
          } catch (e) { sendResponse({ ok: false, error: e.message }); }
          break;
        }
        case 'GARTIC_READ_PROMPT': {
          const tab = await getActiveTab();
          if (!tab) { sendResponse({ ok: false, error: 'No active tab' }); break; }
          const r = await runInTab(tab.id, _pageGarticReadPrompt);
          sendResponse(r || { ok: false, error: 'No result' });
          break;
        }
        case 'GARTIC_DRAW': {
          const tab = await getActiveTab();
          if (!tab) { sendResponse({ ok: false, error: 'No active tab' }); break; }
          broadcastControlled(tab);
          const r = await runInTab(tab.id, _pageGarticDraw, [{ strokes: msg.strokes || [] }]);
          sendResponse(r || { ok: false, error: 'No result' });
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
