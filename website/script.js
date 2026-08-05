// ══════════════════════════════════════════════════════════════════
// O-AI — Early Access — minimal-effects build.
// Three effects total: (1) fade+drift reveal on scroll, (2) scroll-linked
// zoom/fade on the product mockup, (3) one agent-border pulse on Activate.
// Nothing else. Restraint is the point.
// ══════════════════════════════════════════════════════════════════

/* ── 1. Reveal on scroll (fade + tiny upward drift) ────────────────── */
const revealObserver = new IntersectionObserver((entries) => {
  for (const en of entries) if (en.isIntersecting) { en.target.classList.add('in'); revealObserver.unobserve(en.target); }
}, { threshold: 0.18 });
document.querySelectorAll('.reveal').forEach((el) => revealObserver.observe(el));

/* ── 2. Scroll-linked zoom/fade on the product mockup ──────────────── */
// As the demo stage crosses the middle of the viewport, the device frame
// scales up slightly and its opacity rises — a slow, deliberate push-in,
// not a bounce or spin. This is the page's one piece of "camera movement."
(function demoZoom() {
  const stage = document.getElementById('demo-stage');
  const frame = document.getElementById('device-frame');
  if (!stage || !frame) return;

  function update() {
    const r = stage.getBoundingClientRect();
    const vh = innerHeight;
    // progress: 0 when the stage's center is at the bottom of the viewport,
    // 1 when it reaches the vertical center — clamps outside that range.
    const center = r.top + r.height / 2;
    let p = 1 - Math.min(1, Math.max(0, center / (vh * 0.9)));
    p = Math.min(1, Math.max(0, p));
    const scale = 0.9 + p * 0.1;
    frame.style.transform = `scale(${scale})`;
    frame.style.opacity = String(0.55 + p * 0.45);
  }
  addEventListener('scroll', update, { passive: true });
  addEventListener('resize', update);
  update();
})();

/* ── 3. Device-body transcript: reveal lines one at a time once in view ── */
(function deviceTranscript() {
  const body = document.getElementById('device-body');
  if (!body) return;
  const lines = [...body.querySelectorAll('.d-line')];
  let started = false;

  function playOnce() {
    if (started) return;
    started = true;
    lines.forEach((el, i) => setTimeout(() => el.classList.add('in'), i * 480));
  }
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) if (en.isIntersecting) { playOnce(); io.disconnect(); }
  }, { threshold: 0.5 });
  io.observe(body);
})();

/* ── 4. Early access: activate -> form -> submit -> counter ─────────── */
(function access() {
  const btn = document.getElementById('activate-btn');
  const form = document.getElementById('access-form');
  const success = document.getElementById('access-success');
  const overlay = document.getElementById('agent-border-overlay');
  const counterEl = document.getElementById('access-counter');
  if (!btn) return;

  function pulseBorder() {
    overlay.classList.add('on');
    setTimeout(() => overlay.classList.remove('on'), 3000);
  }

  btn.addEventListener('click', () => {
    pulseBorder();
    btn.style.transition = 'opacity .3s, transform .3s';
    btn.style.opacity = '0'; btn.style.transform = 'scale(.94)';
    setTimeout(() => {
      btn.hidden = true; form.hidden = false;
      requestAnimationFrame(() => form.querySelector('input').focus());
    }, 500);
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = form.querySelector('input').value.trim();
    if (!email) return;
    // STUB: no backend wired yet — swap for a real write (e.g. Firebase) before this
    // ships publicly. Count is real-but-local, deliberately not seeded with a fake
    // inflated number (fabricated social proof is a dark pattern, not "premium").
    let list = [];
    try { list = JSON.parse(localStorage.getItem('oai_waitlist') || '[]'); } catch (_) {}
    if (!list.includes(email)) list.push(email);
    try { localStorage.setItem('oai_waitlist', JSON.stringify(list)); } catch (_) {}

    form.hidden = true; success.hidden = false;
    const target = list.length;
    let n = 0; const dur = 700, t0 = performance.now();
    function tick(t) {
      const p = Math.min(1, (t - t0) / dur);
      n = Math.round(target * (1 - Math.pow(1 - p, 3)));
      counterEl.textContent = n;
      if (p < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });

  /* Tiny hidden detail for anyone paying attention: typing "jarvis" replays
     the same border pulse — no new effect, just a quiet callback. */
  let buf = '';
  addEventListener('keydown', (e) => {
    if (e.key.length !== 1) return;
    buf = (buf + e.key.toLowerCase()).slice(-6);
    if (buf.endsWith('jarvis')) pulseBorder();
  });
})();
