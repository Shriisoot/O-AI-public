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
    field = document.querySelector('input[type="text"],input[type="search"],input:not([type]),textarea,[contenteditable="true"]');
  }
  if (!field) return { ok: false, error: 'No input field found' };
  field.focus();
  if (field.isContentEditable) { field.textContent = text; }
  else { field.value = text; }
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, typed: text.slice(0, 60) };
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
