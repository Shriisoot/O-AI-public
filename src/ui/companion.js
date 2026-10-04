// ═══════════════════════════════════════════════════════════════════════
// O-AI companion ("Bit") — a tiny instrument that sits beside the prompt and
// reacts to what O-AI is doing: a paper device with an OLED face, pixel eyes and
// a signal-orange status LED. Not a cartoon pet (the old cat/dog was removed for
// being off-brand) — closer to Teenage Engineering than to Clippy.
//   state  = persistent base (idle / listening / thinking / speaking / sleeping / offline)
//   mood   = temporary overlay (happy / excited / sad / error / success), reverts after ms
// Plugs into the app's existing window.setPetMood / window.petSay call sites.
// UMD: window.OAICompanion in the renderer; node gets only the pure helpers (tests).
// ═══════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory(typeof document !== 'undefined' ? document : null);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OAICompanion = api;
})(typeof self !== 'undefined' ? self : this, function (doc) {
  'use strict';

  const STATES = ['idle', 'listening', 'thinking', 'speaking', 'sleeping', 'offline'];
  const MOOD_ALIASES = {
    idle: 'idle', neutral: 'idle', calm: 'idle',
    happy: 'happy', love: 'happy', warm: 'happy',
    excited: 'excited', enthusiastic: 'excited',
    sad: 'sad', concerned: 'sad',
    thinking: 'thinking', confused: 'thinking',
    error: 'error', success: 'success',
  };
  function normalizeMood(name) { return MOOD_ALIASES[String(name || '').toLowerCase().trim()] || null; }
  function resolveVisual(state, mood) {
    if (mood && mood !== 'idle') return mood;
    return STATES.includes(state) ? state : 'idle';
  }
  function nextBlinkDelay(rand) { const r = typeof rand === 'number' ? rand : Math.random(); return Math.round(3000 + Math.max(0, Math.min(1, r)) * 4000); }

  const pure = { normalizeMood, resolveVisual, nextBlinkDelay, STATES, current: null };
  if (!doc) return pure;

  const CSS = `
.oai-buddy{position:relative;width:34px;height:34px;flex:0 0 auto;cursor:pointer;-webkit-tap-highlight-color:transparent;outline:none;}
.oai-buddy:focus-visible .ob-svg{filter:drop-shadow(0 0 0 2px rgba(255,90,31,.6));}
.oai-buddy .ob-svg{width:34px;height:34px;display:block;overflow:visible;transform-origin:50% 80%;}
.oai-buddy .ob-body-wrap{transform-origin:15px 26px;}
.oai-buddy[data-v="idle"] .ob-body-wrap,.oai-buddy[data-v="listening"] .ob-body-wrap{animation:ob-breathe 4.2s ease-in-out infinite;}
.oai-buddy[data-v="sleeping"] .ob-body-wrap{animation:ob-breathe 6.5s ease-in-out infinite;}
@keyframes ob-breathe{0%,100%{transform:scale(1)}50%{transform:scale(1.018)}}
.oai-buddy .ob-eyes{transition:transform .18s cubic-bezier(.16,1,.3,1);}
.oai-buddy .ob-eye{transform-box:fill-box;transform-origin:center;transition:transform .16s cubic-bezier(.16,1,.3,1),opacity .16s;}
.oai-buddy.blink .ob-eye{transform:scaleY(.12);}
.oai-buddy .ob-alt,.oai-buddy .ob-dots,.oai-buddy .ob-eq,.oai-buddy .ob-z,.oai-buddy .ob-spark,.oai-buddy .ob-check,.oai-buddy .ob-brow{opacity:0;transition:opacity .18s;}
.oai-buddy[data-v="happy"] .ob-dot,.oai-buddy[data-v="excited"] .ob-dot,.oai-buddy[data-v="success"] .ob-dot,
.oai-buddy[data-v="error"] .ob-dot,.oai-buddy[data-v="sleeping"] .ob-dot,.oai-buddy[data-v="offline"] .ob-dot{opacity:0;}
.oai-buddy[data-v="happy"] .ob-happy,.oai-buddy[data-v="excited"] .ob-happy,.oai-buddy[data-v="success"] .ob-happy{opacity:1;}
.oai-buddy[data-v="error"] .ob-x{opacity:1;}
.oai-buddy[data-v="sleeping"] .ob-closed,.oai-buddy[data-v="offline"] .ob-closed{opacity:1;}
.oai-buddy[data-v="sad"] .ob-brow{opacity:1;}
.oai-buddy[data-v="sad"] .ob-dot{transform:translateY(1px) scaleY(.8);}
.oai-buddy[data-v="listening"] .ob-dot{transform:scaleY(1.25);}
.oai-buddy[data-v="thinking"] .ob-eyes{transform:translate(1.2px,-1px);}
.oai-buddy[data-v="thinking"] .ob-dots{opacity:1;}
.oai-buddy .ob-dots circle{animation:ob-dot 1.1s ease-in-out infinite;}
.oai-buddy .ob-dots circle:nth-child(2){animation-delay:.18s}.oai-buddy .ob-dots circle:nth-child(3){animation-delay:.36s}
@keyframes ob-dot{0%,100%{opacity:.25}45%{opacity:1}}
.oai-buddy[data-v="speaking"] .ob-eq{opacity:1;}
.oai-buddy .ob-eq rect{transform-box:fill-box;transform-origin:center bottom;animation:ob-eq .62s ease-in-out infinite;}
.oai-buddy .ob-eq rect:nth-child(2){animation-delay:.14s}.oai-buddy .ob-eq rect:nth-child(3){animation-delay:.27s}
@keyframes ob-eq{0%,100%{transform:scaleY(.35)}50%{transform:scaleY(1)}}
.oai-buddy[data-v="sleeping"] .ob-z{animation:ob-z 2.6s ease-out infinite;}
@keyframes ob-z{0%{opacity:0;transform:translate(0,0)}25%{opacity:.85}100%{opacity:0;transform:translate(4px,-9px)}}
.oai-buddy[data-v="excited"] .ob-spark{opacity:1;animation:ob-spark .9s ease-out infinite;}
.oai-buddy .ob-spark rect:nth-child(2){animation-delay:.2s}
@keyframes ob-spark{0%{opacity:0}30%{opacity:1}100%{opacity:0}}
.oai-buddy[data-v="success"] .ob-check{opacity:1;}
.oai-buddy .ob-led{transition:opacity .2s,fill .2s;}
.oai-buddy .ob-led-glow{opacity:0;transition:opacity .2s;}
.oai-buddy[data-v="listening"] .ob-led-glow,.oai-buddy[data-v="speaking"] .ob-led-glow{opacity:.55;}
.oai-buddy[data-v="thinking"] .ob-led,.oai-buddy[data-v="thinking"] .ob-led-glow{animation:ob-pulse 1.4s ease-in-out infinite;}
.oai-buddy[data-v="sleeping"] .ob-led,.oai-buddy[data-v="offline"] .ob-led{opacity:.25;}
@keyframes ob-pulse{0%,100%{opacity:.35}50%{opacity:1}}
.oai-buddy[data-v="offline"] .ob-svg{opacity:.55;}
.oai-buddy.hop .ob-svg{animation:ob-hop .42s cubic-bezier(.3,.7,.4,1);}
.oai-buddy.hop2 .ob-svg{animation:ob-hop2 .8s cubic-bezier(.3,.7,.4,1);}
.oai-buddy.shake .ob-svg{animation:ob-shake .36s ease-in-out;}
.oai-buddy[data-v="sad"] .ob-svg{transform:translateY(1px);transition:transform .3s;}
@keyframes ob-hop{0%,100%{transform:translateY(0)}40%{transform:translateY(-4px)}}
@keyframes ob-hop2{0%,100%{transform:translateY(0)}22%{transform:translateY(-4px)}50%{transform:translateY(0)}72%{transform:translateY(-2.5px)}}
@keyframes ob-shake{0%,100%{transform:translateX(0)}25%{transform:translateX(-1.6px)}75%{transform:translateX(1.6px)}}
.oai-buddy .ob-name{position:absolute;left:50%;top:calc(100% + 4px);transform:translateX(-50%) translateY(-2px);font:500 10px/1 'JetBrains Mono',ui-monospace,Consolas,monospace;letter-spacing:.08em;color:rgba(246,244,238,.42);opacity:0;pointer-events:none;white-space:nowrap;transition:opacity .18s,transform .18s cubic-bezier(.16,1,.3,1);}
.oai-buddy:hover .ob-name{opacity:1;transform:translateX(-50%) translateY(0);}
.oai-buddy .ob-bubble{position:absolute;left:-2px;bottom:calc(100% + 10px);max-width:260px;width:max-content;padding:9px 12px;border-radius:10px;
  background:#171715;border:1px solid rgba(246,244,238,.12);color:#f6f4ee;font:400 13px/1.42 'Bricolage Grotesque','Segoe UI','Nirmala UI',system-ui,sans-serif;
  box-shadow:0 12px 32px -8px rgba(0,0,0,.6);opacity:0;transform:translateY(4px) scale(.96);transform-origin:12px 100%;pointer-events:none;z-index:40;
  transition:opacity .22s cubic-bezier(.16,1,.3,1),transform .22s cubic-bezier(.16,1,.3,1);}
.oai-buddy .ob-bubble::after{content:"";position:absolute;left:14px;top:100%;width:9px;height:9px;background:#171715;border-right:1px solid rgba(246,244,238,.12);border-bottom:1px solid rgba(246,244,238,.12);transform:translateY(-4.5px) rotate(45deg);}
.oai-buddy .ob-bubble.show{opacity:1;transform:translateY(0) scale(1);pointer-events:auto;cursor:pointer;}
.oai-buddy.ob-hidden{display:none;}
@media (prefers-reduced-motion:reduce){.oai-buddy *{animation:none !important;}.oai-buddy .ob-eyes{transition:none;}}
body.reduced-motion .oai-buddy *{animation:none !important;}
`;

  const SVG = `
<svg class="ob-svg" viewBox="0 0 30 30" aria-hidden="true">
  <defs>
    <linearGradient id="ob-body-g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbfaf6"/><stop offset="1" stop-color="#e6e3da"/></linearGradient>
    <radialGradient id="ob-led-g"><stop offset="0" stop-color="#ff5a1f" stop-opacity=".9"/><stop offset="1" stop-color="#ff5a1f" stop-opacity="0"/></radialGradient>
  </defs>
  <g class="ob-body-wrap">
    <rect x="1.5" y="2" width="27" height="26.5" rx="8.5" fill="url(#ob-body-g)"/>
    <rect x="1.5" y="2" width="27" height="26.5" rx="8.5" fill="none" stroke="rgba(0,0,0,.10)" stroke-width=".7"/>
    <rect x="5" y="7.6" width="20" height="14" rx="4" fill="#0b0b0a"/>
    <rect x="5" y="7.6" width="20" height="14" rx="4" fill="none" stroke="rgba(0,0,0,.35)" stroke-width=".6"/>
    <g class="ob-eyes">
      <rect class="ob-eye ob-dot" x="10.3" y="11.6" width="2.5" height="4.2" rx="1.2" fill="#f6f4ee"/>
      <rect class="ob-eye ob-dot" x="17.2" y="11.6" width="2.5" height="4.2" rx="1.2" fill="#f6f4ee"/>
      <path class="ob-alt ob-happy" d="M9.9 15.2l1.65-2 1.65 2M16.8 15.2l1.65-2 1.65 2" fill="none" stroke="#f6f4ee" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>
      <path class="ob-alt ob-x" d="M10 12.2l2.8 2.8M12.8 12.2L10 15M16.9 12.2l2.8 2.8M19.7 12.2L16.9 15" fill="none" stroke="#f6f4ee" stroke-width="1.25" stroke-linecap="round"/>
      <path class="ob-alt ob-closed" d="M9.9 14h3.2M16.8 14H20" fill="none" stroke="#f6f4ee" stroke-width="1.25" stroke-linecap="round"/>
      <path class="ob-brow" d="M9.9 10.6l3-.9M20.1 10.6l-3-.9" fill="none" stroke="#f6f4ee" stroke-width="1" stroke-linecap="round" opacity=".85"/>
    </g>
    <g class="ob-dots" fill="#f6f4ee"><circle cx="12.4" cy="18.6" r=".75"/><circle cx="15" cy="18.6" r=".75"/><circle cx="17.6" cy="18.6" r=".75"/></g>
    <g class="ob-eq" fill="#f6f4ee"><rect x="12.6" y="17.2" width="1" height="2.4" rx=".5"/><rect x="14.5" y="16.6" width="1" height="3" rx=".5"/><rect x="16.4" y="17.2" width="1" height="2.4" rx=".5"/></g>
    <path class="ob-check" d="M19.6 18.2l.9.9 1.9-2" fill="none" stroke="#3fae5c" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>
    <circle class="ob-led-glow" cx="24" cy="5" r="3.6" fill="url(#ob-led-g)"/>
    <circle class="ob-led" cx="24" cy="5" r="1.35" fill="#ff5a1f"/>
  </g>
  <text class="ob-z" x="25" y="4" fill="#f6f4ee" font-size="5.5" font-family="JetBrains Mono,monospace" font-weight="700">z</text>
  <g class="ob-spark" fill="#f6f4ee"><rect x="-1.5" y="6" width="1.6" height="1.6"/><rect x="29" y="12" width="1.4" height="1.4"/><rect x="2" y="-1" width="1.2" height="1.2"/></g>
</svg>`;

  let styleInjected = false;
  function injectStyle() {
    if (styleInjected || doc.getElementById('oai-buddy-style')) { styleInjected = true; return; }
    const st = doc.createElement('style'); st.id = 'oai-buddy-style'; st.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(st); styleInjected = true;
  }
  const reduced = () => {
    try { return (doc.body && doc.body.classList.contains('reduced-motion')) || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (_) { return false; }
  };

  function mount(container, opts) {
    const o = opts || {};
    if (!container) throw new TypeError('companion.mount needs a container');
    injectStyle();
    const el = doc.createElement('div');
    el.className = 'oai-buddy';
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.innerHTML = SVG + '<div class="ob-name"></div><div class="ob-bubble" role="status" aria-live="polite"></div>';
    container.appendChild(el);
    const nameEl = el.querySelector('.ob-name'), bubble = el.querySelector('.ob-bubble'), eyes = el.querySelector('.ob-eyes');
    let name = 'Bit', state = 'idle', mood = null, moodTimer = null, bubbleTimer = null, blinkTimer = null, fxTimer = null, raf = 0, destroyed = false;

    function paint() {
      const v = resolveVisual(state, mood);
      el.setAttribute('data-v', v);
      el.setAttribute('aria-label', name + ', O-AI companion — ' + v);
    }
    function fx(cls, ms) {
      if (reduced()) return;
      el.classList.remove('hop', 'hop2', 'shake'); void el.offsetWidth;
      el.classList.add(cls);
      clearTimeout(fxTimer); fxTimer = setTimeout(() => el.classList.remove(cls), ms);
    }
    function scheduleBlink() {
      clearTimeout(blinkTimer);
      blinkTimer = setTimeout(() => {
        if (destroyed) return;
        if (!doc.hidden && !reduced() && ['idle', 'listening', 'speaking', 'thinking', 'sad'].includes(el.getAttribute('data-v'))) {
          el.classList.add('blink'); setTimeout(() => el.classList.remove('blink'), 140);
        }
        scheduleBlink();
      }, nextBlinkDelay());
    }
    function onMove(e) {
      if (raf || reduced()) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (destroyed || doc.hidden || !doc.hasFocus || !doc.hasFocus()) return;
        const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const dx = e.clientX - cx, dy = e.clientY - cy, d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 220);
        if (el.getAttribute('data-v') !== 'thinking') eyes.style.transform = 'translate(' + (dx / d * 1.5 * k).toFixed(2) + 'px,' + (dy / d * 1.1 * k).toFixed(2) + 'px)';
      });
    }
    function onClick() { fx('hop', 420); if (typeof o.onClick === 'function') { try { o.onClick(api); } catch (_) {} } }
    function onKey(e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } }

    const api = {
      el,
      setState(s) { if (STATES.includes(s)) { state = s; if (s !== 'thinking') eyes.style.transform = ''; paint(); } return api; },
      getState() { return state; },
      setMood(m, ms) {
        const n = normalizeMood(m);
        if (!n) return api;
        clearTimeout(moodTimer);
        if (n === 'idle') { mood = null; paint(); return api; }
        mood = n; paint();
        if (n === 'happy' || n === 'success') fx('hop', 420);
        else if (n === 'excited') fx('hop2', 800);
        else if (n === 'error') fx('shake', 360);
        const hold = n === 'thinking' && !ms ? 0 : (Number(ms) > 0 ? Number(ms) : 2600);
        if (hold) moodTimer = setTimeout(() => { mood = null; paint(); }, hold);
        return api;
      },
      say(text, ms) {
        const t = String(text == null ? '' : text).trim();
        clearTimeout(bubbleTimer);
        if (!t) { bubble.classList.remove('show'); return api; }
        bubble.textContent = t.length > 220 ? t.slice(0, 217) + '…' : t;
        bubble.classList.add('show');
        bubbleTimer = setTimeout(() => bubble.classList.remove('show'), Math.max(1200, Number(ms) || 3200));
        return api;
      },
      setName(n) { name = String(n || 'Bit').slice(0, 24) || 'Bit'; nameEl.textContent = name; paint(); return api; },
      setVisible(v) { el.classList.toggle('ob-hidden', !v); return api; },
      destroy() {
        destroyed = true;
        clearTimeout(moodTimer); clearTimeout(bubbleTimer); clearTimeout(blinkTimer); clearTimeout(fxTimer);
        if (raf) cancelAnimationFrame(raf);
        doc.removeEventListener('mousemove', onMove);
        el.removeEventListener('click', onClick); el.removeEventListener('keydown', onKey);
        if (el.parentNode) el.parentNode.removeChild(el);
        if (pure.current === api) pure.current = null;
      },
    };
    bubble.addEventListener('click', (e) => { e.stopPropagation(); bubble.classList.remove('show'); });
    el.addEventListener('click', onClick);
    el.addEventListener('keydown', onKey);
    doc.addEventListener('mousemove', onMove, { passive: true });
    api.setName(o.name);
    paint();
    scheduleBlink();
    pure.current = api;
    return api;
  }

  pure.mount = mount;
  return pure;
});
