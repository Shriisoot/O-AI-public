// ════════════════════════════════════════════════════════════════════
// O-AI Browser Agent — Content Script
// Renders a floating "O-AI is controlling this tab" badge while the agent
// is acting, and a subtle highlight pulse on elements it clicks.
// ════════════════════════════════════════════════════════════════════
(function () {
  if (window.__oaiBadgeInstalled) return;
  window.__oaiBadgeInstalled = true;

  let badge = null;

  function ensureBadge() {
    if (badge) return badge;
    badge = document.createElement('div');
    badge.id = '__oai_control_badge';
    badge.style.cssText = [
      'position:fixed', 'top:14px', 'right:14px', 'z-index:2147483647',
      'display:flex', 'align-items:center', 'gap:8px',
      'background:linear-gradient(135deg,#4f1d96,#7c3aed)', 'color:#fff',
      'font:600 12px/1.2 system-ui,Segoe UI,sans-serif', 'padding:8px 13px',
      'border-radius:999px', 'box-shadow:0 6px 24px rgba(124,58,237,.45)',
      'pointer-events:none', 'opacity:0', 'transform:translateY(-8px)',
      'transition:opacity .25s,transform .25s', 'backdrop-filter:blur(4px)'
    ].join(';');
    badge.innerHTML =
      '<span style="width:9px;height:9px;border-radius:50%;background:#c4b5fd;box-shadow:0 0 0 0 rgba(196,181,253,.7);animation:__oaiPulse 1.4s infinite"></span>' +
      '<span id="__oai_badge_text">O-AI is controlling this tab</span>';
    const style = document.createElement('style');
    style.textContent = '@keyframes __oaiPulse{0%{box-shadow:0 0 0 0 rgba(196,181,253,.7)}70%{box-shadow:0 0 0 8px rgba(196,181,253,0)}100%{box-shadow:0 0 0 0 rgba(196,181,253,0)}}';
    document.documentElement.appendChild(style);
    document.documentElement.appendChild(badge);
    return badge;
  }

  function showBadge(text) {
    const b = ensureBadge();
    const t = b.querySelector('#__oai_badge_text');
    if (t && text) t.textContent = text;
    requestAnimationFrame(() => { b.style.opacity = '1'; b.style.transform = 'translateY(0)'; });
  }
  function hideBadge() {
    if (!badge) return;
    badge.style.opacity = '0'; badge.style.transform = 'translateY(-8px)';
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'OAI_BADGE') return;
    if (msg.on) showBadge(msg.text); else hideBadge();
  });

  // ── Claude-style virtual cursor: glides to the element O-AI is about to act on ──
  let cursor = null;
  function ensureCursor() {
    if (cursor) return cursor;
    cursor = document.createElement('div');
    cursor.id = '__oai_cursor';
    cursor.style.cssText = [
      'position:fixed', 'left:0', 'top:0', 'z-index:2147483646', 'width:22px', 'height:22px',
      'pointer-events:none', 'opacity:0', 'transition:transform .45s cubic-bezier(.5,0,.2,1),opacity .2s',
      'will-change:transform'
    ].join(';');
    cursor.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 24 24" style="filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))">' +
      '<path d="M4 2l6 16 2.5-6.5L19 9z" fill="#7c3aed" stroke="#fff" stroke-width="1.4"/></svg>' +
      '<span id="__oai_cursor_lbl" style="position:absolute;left:24px;top:6px;white-space:nowrap;' +
      'background:#7c3aed;color:#fff;font:600 10px/1 system-ui;padding:3px 6px;border-radius:5px;opacity:.95">O-AI</span>';
    document.documentElement.appendChild(cursor);
    return cursor;
  }
  function moveCursor(d) {
    const c = ensureCursor();
    c.style.opacity = '1';
    c.style.transform = 'translate(' + Math.round(d.x) + 'px,' + Math.round(d.y) + 'px)';
    if (d.click) {
      setTimeout(() => {
        const ring = document.createElement('div');
        ring.style.cssText = 'position:fixed;left:' + (d.x - 14) + 'px;top:' + (d.y - 14) + 'px;width:28px;height:28px;border:2.5px solid #7c3aed;border-radius:50%;z-index:2147483645;pointer-events:none;animation:__oaiRing .5s ease-out forwards';
        document.documentElement.appendChild(ring);
        setTimeout(() => ring.remove(), 520);
      }, 430);
    }
  }
  const cs = document.createElement('style');
  cs.textContent = '@keyframes __oaiRing{from{transform:scale(.4);opacity:.9}to{transform:scale(1.6);opacity:0}}';
  document.documentElement.appendChild(cs);
  // Injected action functions dispatch this event right before they click/type
  document.addEventListener('oai-cursor', (e) => { try { moveCursor(e.detail || {}); } catch (x) {} });
})();
