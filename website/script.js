const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
if (RM) document.documentElement.classList.add('rm');
const MOBILE = innerWidth < 768 || (navigator.maxTouchPoints || 0) > 0;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/* ---------------- momentum scroll (Lenis) ---------------- */
let lenis = null;
if (!RM && typeof Lenis !== 'undefined') {
  lenis = new Lenis({ lerp: 0.085, wheelMultiplier: 1, smoothWheel: true });
}

/* ---------------- scan-reveals (robust) ---------------- */
const reveals = [...document.querySelectorAll('.reveal')];
const io = new IntersectionObserver((es) => {
  es.forEach(e => { if (e.isIntersecting) { showReveal(e.target); io.unobserve(e.target); } });
}, { threshold: 0, rootMargin: '0px 0px -12% 0px' });
reveals.forEach(el => io.observe(el));
function showReveal(el) {
  el.classList.add('in');
  if (el.hasAttribute('data-count')) countUp(el);
  el.querySelectorAll('[data-count]').forEach(countUp);
}
let sweepT = null;
addEventListener('scroll', () => {
  if (sweepT) return;
  sweepT = setTimeout(() => {
    const vh = innerHeight;
    reveals.forEach(el => { if (!el.classList.contains('in')) { const r = el.getBoundingClientRect(); if (r.top < vh && r.bottom > 0) showReveal(el); } });
    sweepT = null;
  }, 60);
}, { passive: true });

function countUp(el) {
  if (el.dataset.done) return; el.dataset.done = '1';
  const target = parseFloat(el.dataset.count), dec = parseInt(el.dataset.dec || '0', 10), suf = el.dataset.suffix || '';
  if (RM) { el.textContent = target.toFixed(dec) + suf; return; }
  const dur = 1100, t0 = performance.now();
  (function step(t) {
    const p = clamp((t - t0) / dur, 0, 1), e = 1 - Math.pow(1 - p, 3);
    el.textContent = (target * e).toFixed(dec) + suf;
    if (p < 1) requestAnimationFrame(step);
  })(t0);
}

/* ---------------- hero intro ---------------- */
const heroRule = document.getElementById('heroRule');
const heroType = document.getElementById('heroType');
const heroCaret = document.getElementById('heroCaret');
const HERO_STATUS = 'SYSTEM ONLINE · RUNNING LOCALLY';
let heroDone = false;
function heroIntro() {
  if (heroDone) return; heroDone = true;
  if (RM) { heroRule.classList.add('drawn'); heroType.textContent = HERO_STATUS; heroCaret.style.opacity = '0'; return; }
  setTimeout(() => heroRule.classList.add('drawn'), 200);
  let i = 0;
  setTimeout(function tick() {
    heroType.textContent = HERO_STATUS.slice(0, i++);
    if (i <= HERO_STATUS.length) setTimeout(tick, 45);
    else heroCaret.style.opacity = '0';
  }, 700);
}

/* ---------------- cinematic fly-in intro ----------------
   The camera fly-in itself lives in machine.js; here we hold the hero content
   hidden while the camera arrives, then reveal it and hand off to scroll/beats. */
let introDone = false;
const heroPanel = document.querySelector('.hero-panel');
function runIntro() {
  if (RM) { heroPanel.classList.add('hero-in'); introDone = true; heroIntro(); return; }
  document.body.classList.add('intro');
  setTimeout(() => heroPanel.classList.add('hero-in'), 1900);  // wordmark arrives with the camera
  setTimeout(heroIntro, 2300);                                  // underline draws + status types
  setTimeout(() => { introDone = true; document.body.classList.remove('intro'); heroPanel.style.transition = 'none'; }, 2700);
}

/* ---------------- timed terminal ---------------- */
const termOut = document.getElementById('termOut');
const termCaret = document.getElementById('termCaret');
const TERM = [
  { t: '> oai listen\n', c: 'i' },
  { t: '● heard  "open figma and start a new file"\n', c: 'led' },
  { t: '> plan\n', c: 'i' },
  { t: '  1  locate figma        ok\n', c: 'd' },
  { t: '  2  launch application   ok\n', c: 'd' },
  { t: '  3  create new file      ok\n', c: 'd' },
  { t: '> execute\n', c: 'i' },
  { t: '✓ done · 1.24s', c: 'sig' },
];
const TERM_FULL = TERM.map(l => l.t).join('');
function colorTerm(txt) {
  let out = '', idx = 0;
  for (const l of TERM) {
    if (idx >= txt.length) break;
    const slice = txt.slice(idx, idx + l.t.length);
    const color = l.c === 'sig' ? 'var(--signal)' : l.c === 'led' ? 'var(--led)' : l.c === 'd' ? 'var(--ink-dim)' : 'var(--ink)';
    out += `<span style="color:${color}">${esc(slice)}</span>`;
    idx += l.t.length;
  }
  return out;
}
let termPlayed = false;
function playTerm() {
  if (termPlayed) return; termPlayed = true;
  if (RM) { termOut.innerHTML = colorTerm(TERM_FULL); termCaret.style.opacity = '0'; return; }
  const dur = 2000, t0 = performance.now();
  (function step(t) {
    const p = clamp((t - t0) / dur, 0, 1);
    termOut.innerHTML = colorTerm(TERM_FULL.slice(0, Math.round(p * TERM_FULL.length)));
    termCaret.style.opacity = p >= 1 ? '0' : '1';
    if (p < 1) requestAnimationFrame(step);
  })(t0);
}

/* ---------------- timed diff ---------------- */
const diffOut = document.getElementById('diffOut');
const diffMeta = document.getElementById('diffMeta');
const DIFF = [
  ['ctx', '  async function loadModel(path) {'],
  ['rem', '  const gpu = await detect();'],
  ['rem', '  return run(path, gpu);'],
  ['add', '  const gpu = await detectGPU();'],
  ['add', '  return hybridCompute(path, gpu, {'],
  ['add', '    threads: allCores,'],
  ['add', "    offload: 'max'"],
  ['add', '  });'],
  ['ctx', '  }'],
];
diffOut.innerHTML = DIFF.map(([k, t]) => `<span class="dl dl-${k}">${esc(t)}</span>`).join('');
const diffLines = [...diffOut.querySelectorAll('.dl')];
let diffPlayed = false;
function playDiff() {
  if (diffPlayed) return; diffPlayed = true;
  if (RM) { diffLines.forEach(l => l.classList.add('on')); diffMeta.textContent = '+5 −2'; return; }
  const per = 190;
  diffLines.forEach((el, i) => setTimeout(() => {
    el.classList.add('on');
    let add = 0, rem = 0;
    diffLines.forEach(l => { if (l.classList.contains('on')) { if (l.classList.contains('dl-add')) add++; if (l.classList.contains('dl-rem')) rem++; } });
    diffMeta.textContent = `+${add} −${rem}`;
  }, 300 + i * per));
}

const playIO = new IntersectionObserver((es) => {
  es.forEach(e => {
    if (!e.isIntersecting) return;
    if (e.target.id === 'acts') playTerm();
    if (e.target.id === 'code') playDiff();
  });
}, { threshold: 0.25 });
['acts', 'code'].forEach(id => playIO.observe(document.getElementById(id)));

/* ---------------- product UI: view cycling + tilt ---------------- */
const views = [...document.querySelectorAll('.view')];
const tabs = [...document.querySelectorAll('.app-tab')];
const railDots = [...document.querySelectorAll('.dr-dot:not(.dr-dim)')];
let curView = 0, cycleTimer = null;
function setView(i) {
  curView = i;
  views.forEach(v => v.classList.toggle('is-on', +v.dataset.view === i));
  tabs.forEach(t => t.classList.toggle('is-on', +t.dataset.view === i));
  railDots.forEach((d, k) => d.classList.toggle('is-on', k === i));
}
function startCycle() { if (RM) return; stopCycle(); cycleTimer = setInterval(() => setView((curView + 1) % views.length), 3000); }
function stopCycle() { if (cycleTimer) clearInterval(cycleTimer); cycleTimer = null; }
tabs.forEach(t => t.addEventListener('click', () => { setView(+t.dataset.view); stopCycle(); setTimeout(startCycle, 6000); }));
const appIO = new IntersectionObserver((es) => {
  es.forEach(e => e.isIntersecting ? startCycle() : stopCycle());
}, { threshold: 0.3 });
const appSect = document.getElementById('app');
if (appSect) appIO.observe(appSect);

const device = document.getElementById('device');
let dmx = 0, dmy = 0;

/* ---------------- custom cursor + magnetic ---------------- */
const cursor = document.getElementById('cursor');
let curX = innerWidth / 2, curY = innerHeight / 2, tCurX = curX, tCurY = curY;
if (!MOBILE && !RM) {
  addEventListener('mousemove', (e) => {
    tCurX = e.clientX; tCurY = e.clientY;
    dmx = (e.clientX / innerWidth - 0.5) * 2;
    dmy = (e.clientY / innerHeight - 0.5) * 2;
  }, { passive: true });
  document.querySelectorAll('a, button, .app-tab').forEach(el => {
    el.addEventListener('mouseenter', () => cursor.classList.add('grow'));
    el.addEventListener('mouseleave', () => cursor.classList.remove('grow'));
  });
  document.querySelectorAll('.magnetic, .btn-signal').forEach(btn => {
    btn.addEventListener('mousemove', (e) => {
      const r = btn.getBoundingClientRect();
      btn.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.25}px, ${(e.clientY - r.top - r.height / 2) * 0.35}px)`;
    });
    btn.addEventListener('mouseleave', () => { btn.style.transform = ''; });
  });
}

/* ---------------- kinetic type + beats + master loop ---------------- */
const kineticEls = [...document.querySelectorAll('.kinetic')];
const panels = [...document.querySelectorAll('.panel')];
let vel = 0;
function master(t) {
  if (lenis) lenis.raf(t);
  const v = lenis ? lenis.velocity : 0;
  vel += (v - vel) * 0.2;

  if (!RM) {
    const sk = clamp(vel * 0.32, -9, 9);
    const bl = Math.min(Math.abs(vel) * 0.11, 3);
    for (const el of kineticEls) {
      el.style.transform = `skewY(${sk}deg) scaleY(${1 + Math.min(Math.abs(vel) * 0.004, 0.06)})`;
      el.style.filter = bl > 0.25 ? `blur(${bl}px)` : '';
    }
    if (introDone) {
      const vh = innerHeight;
      for (const p of panels) {
        const r = p.getBoundingClientRect();
        const d = clamp(Math.abs(r.top + r.height / 2 - vh / 2) / vh, 0, 1);
        p.style.opacity = String(1 - d * 0.5);
      }
    }
    if (device) {
      device.style.transform = `perspective(1400px) rotateX(${-dmy * 5}deg) rotateY(${dmx * 6}deg)`;
    }
    curX += (tCurX - curX) * 0.2; curY += (tCurY - curY) * 0.2;
    if (cursor) cursor.style.transform = `translate(${curX}px, ${curY}px) translate(-50%, -50%)`;
  }
  requestAnimationFrame(master);
}
requestAnimationFrame(master);

/* ---------------- rail + progress ---------------- */
const railLinks = [...document.querySelectorAll('[data-rail]')];
const targets = railLinks.map(a => document.querySelector(a.getAttribute('href')));
function updRail() {
  const mid = innerHeight * 0.4; let active = 0;
  targets.forEach((t, i) => { if (t && t.getBoundingClientRect().top <= mid) active = i; });
  railLinks.forEach((a, i) => a.classList.toggle('on', i === active));
}
const pb = document.getElementById('progBar');
function progBar() {
  const max = document.documentElement.scrollHeight - innerHeight;
  if (pb) pb.style.width = clamp(max > 0 ? scrollY / max : 0, 0, 1) * 100 + '%';
}
let ticking = false;
addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(() => { updRail(); progBar(); ticking = false; }); } }, { passive: true });

/* ---------------- anchors (via Lenis when available) ---------------- */
document.querySelectorAll('a[href^="#"]').forEach(a => {
  a.addEventListener('click', e => {
    const id = a.getAttribute('href'); if (id.length < 2) return;
    const t = document.querySelector(id);
    if (t) { e.preventDefault(); lenis ? lenis.scrollTo(t, { offset: 0 }) : t.scrollIntoView({ behavior: 'smooth' }); }
  });
});

/* init */
runIntro();
updRail();
progBar();
