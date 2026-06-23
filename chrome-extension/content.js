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
})();
