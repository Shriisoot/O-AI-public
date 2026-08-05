// ══════════════════════════════════════════════════════════════════
// O-AI — Early Access — Tunnel + chaptered scroll behaviors
// Each section has its own scroll personality:
//   Tunnel      — WebGL camera flies through corridor along scroll
//   Reveal-pin  — device stays fixed, its inner scene morphs through 4 uses
//   H-caps      — page pins, 4 capabilities slide horizontally
//   Honest      — sentence types itself out one char per scroll unit
//   Access      — approach button eases in, gets space as you arrive
// ══════════════════════════════════════════════════════════════════
import * as THREE from 'three';

const isReducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const skipBtn = document.getElementById('skip-tunnel');
const canvas = document.getElementById('tunnel-canvas');
const textLayer = document.getElementById('tunnel-text-layer');
const nav = document.getElementById('nav');
const post = document.getElementById('post-tunnel');
const spacer = document.getElementById('scroll-spacer');

let tunnelSkipped = false;

/* ══════════════════════════════════════════════════════════════════
   1. The tunnel
   ══════════════════════════════════════════════════════════════════ */
(function tunnel() {
  if (isReducedMotion) { skipTunnel(true); return; }

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x0A0907, 0.05);
  const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 200);

  const CORRIDOR_LENGTH = 200;
  const CHAMBER_GAP = 4;
  const N_CHAMBERS = Math.floor(CORRIDOR_LENGTH / CHAMBER_GAP);

  const pathPoints = [];
  for (let i = 0; i <= 32; i++) {
    const t = i / 32;
    const z = -t * CORRIDOR_LENGTH;
    const x = Math.sin(t * Math.PI * 2.4) * 3.5;
    const y = Math.sin(t * Math.PI * 1.6 + 0.5) * 2.0;
    pathPoints.push(new THREE.Vector3(x, y, z));
  }
  const path = new THREE.CatmullRomCurve3(pathPoints, false, 'catmullrom', 0.3);

  const panelMat = new THREE.MeshBasicMaterial({ color: 0x1A1612, side: THREE.DoubleSide });
  for (let i = 0; i < N_CHAMBERS; i++) {
    const t = i / (N_CHAMBERS - 1);
    const pt = path.getPointAt(t);
    const tan = path.getTangentAt(t).normalize();
    const group = new THREE.Group();
    group.position.copy(pt);
    group.lookAt(pt.clone().add(tan));
    const size = 6, depth = CHAMBER_GAP * 0.9;
    const wallGeo = new THREE.PlaneGeometry(size, depth);
    const positions = [
      { x: 0, y: size / 2, rx: Math.PI / 2 },
      { x: 0, y: -size / 2, rx: -Math.PI / 2 },
      { x: -size / 2, y: 0, ry: Math.PI / 2 },
      { x: size / 2, y: 0, ry: -Math.PI / 2 },
    ];
    for (const p of positions) {
      const m = new THREE.Mesh(wallGeo, panelMat);
      m.position.set(p.x, p.y, 0);
      if (p.rx) m.rotation.x = p.rx;
      if (p.ry) m.rotation.y = p.ry;
      group.add(m);
    }
    const edgeMat = new THREE.MeshBasicMaterial({ color: 0xB8763E });
    const edgeGeoH = new THREE.BoxGeometry(size, 0.05, 0.05);
    for (const y of [size / 2, -size / 2]) {
      const m = new THREE.Mesh(edgeGeoH, edgeMat);
      m.position.set(0, y, -depth / 2); group.add(m);
    }
    const edgeGeoV = new THREE.BoxGeometry(0.05, size, 0.05);
    for (const x of [-size / 2, size / 2]) {
      const m = new THREE.Mesh(edgeGeoV, edgeMat);
      m.position.set(x, 0, -depth / 2); group.add(m);
    }
    scene.add(group);
  }

  function resize() {
    renderer.setSize(innerWidth, innerHeight);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  }
  resize(); addEventListener('resize', resize);

  let currentT = 0, targetT = 0;
  function updateFromScroll() {
    const usable = Math.max(1, spacer.offsetHeight - innerHeight);
    targetT = Math.max(0, Math.min(1, scrollY / usable));
  }
  addEventListener('scroll', updateFromScroll, { passive: true });
  updateFromScroll();

  const panels = [...textLayer.querySelectorAll('.t-panel')].map((el) => ({
    el, at: parseFloat(el.dataset.at) || 0,
  }));

  function frame() {
    if (tunnelSkipped) return;
    currentT += (targetT - currentT) * 0.09;
    const pos = path.getPointAt(currentT);
    const lookPos = path.getPointAt(Math.min(1, currentT + 0.02));
    camera.position.copy(pos);
    camera.lookAt(lookPos);
    const roll = (lookPos.x - pos.x) * 0.03;
    camera.up.set(Math.sin(roll), Math.cos(roll), 0);

    // Nearest panel wins — smooth cross-fade, always one on screen
    let nearest = 0, minDist = Infinity;
    for (let i = 0; i < panels.length; i++) {
      const d = Math.abs(panels[i].at - currentT);
      if (d < minDist) { minDist = d; nearest = i; }
    }
    for (let i = 0; i < panels.length; i++) panels[i].el.classList.toggle('in', i === nearest);

    if (currentT > 0.97 && !tunnelSkipped) skipTunnel(false);
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();

/* ══════════════════════════════════════════════════════════════════
   Handoff from tunnel to real page
   ══════════════════════════════════════════════════════════════════ */
function skipTunnel(instant) {
  if (tunnelSkipped) return;
  tunnelSkipped = true;
  canvas.classList.add('gone');
  textLayer.classList.add('gone');
  skipBtn.classList.add('gone');
  nav.classList.add('on');
  post.classList.add('on');
  spacer.style.height = '0';
  document.getElementById('reveal-pin').scrollIntoView({ behavior: instant ? 'auto' : 'smooth' });
  // Kick the chaptered scroll handlers to update state now that content is visible
  requestAnimationFrame(updateChapters);
}
skipBtn.addEventListener('click', () => skipTunnel(false));

/* ══════════════════════════════════════════════════════════════════
   Chaptered scroll — each section has its own progress-driven behavior.
   All hooked into ONE scroll listener that dispatches to each section
   based on where the section sits relative to the viewport.
   ══════════════════════════════════════════════════════════════════ */

// Helper: 0..1 progress of a section's pinned duration.
// Returns 0 before the section starts pinning, 1 after it finishes.
function pinProgress(sectionEl) {
  const r = sectionEl.getBoundingClientRect();
  const total = sectionEl.offsetHeight - innerHeight;
  if (total <= 0) return r.top < 0 ? 1 : 0;
  const passed = Math.max(0, -r.top);
  return Math.max(0, Math.min(1, passed / total));
}

/* ── Section A: pin-and-morph device ─────────────────────────────── */
const revealPin = document.getElementById('reveal-pin');
const scenes = [...document.querySelectorAll('#device-body .scene')];
const sceneDots = [...document.querySelectorAll('.scene-dot')];
const deviceTitle = document.getElementById('device-title');
const SCENE_TITLES = ['O-AI — Agent Mode', 'O-AI — Mail', 'O-AI — Code', 'O-AI — Voice'];
let currentScene = -1;
function setScene(i) {
  if (i === currentScene) return;
  currentScene = i;
  scenes.forEach((s, idx) => s.classList.toggle('on', idx === i));
  sceneDots.forEach((d, idx) => d.classList.toggle('on', idx === i));
  if (deviceTitle && SCENE_TITLES[i]) deviceTitle.textContent = SCENE_TITLES[i];
}
setScene(0);
sceneDots.forEach((d, i) => d.addEventListener('click', () => {
  // Clicking a dot jumps scroll to that scene's slice of the pinned section
  const total = revealPin.offsetHeight - innerHeight;
  const targetProgress = (i + 0.5) / scenes.length;
  const targetY = revealPin.offsetTop + total * targetProgress;
  scrollTo({ top: targetY, behavior: 'smooth' });
}));

function updateReveal() {
  const p = pinProgress(revealPin);
  const idx = Math.min(scenes.length - 1, Math.floor(p * scenes.length));
  setScene(idx);
}

/* ── Section B: horizontal capabilities gallery ───────────────────── */
const hCapsSection = document.getElementById('h-caps');
const hCapsTrack = document.getElementById('h-caps-track');
const hCapsBar = document.getElementById('h-caps-bar');
function updateHCaps() {
  const p = pinProgress(hCapsSection);
  // 4 pages, need to translate (n-1) full viewport widths total
  const track = hCapsTrack;
  const nPages = track.children.length;
  const maxTranslate = (nPages - 1) * innerWidth;
  // Ease progress slightly so mid-page moments feel like they linger
  const eased = 1 - Math.pow(1 - p, 1.2);
  track.style.transform = `translateX(${-eased * maxTranslate}px)`;
  hCapsBar.style.width = (p * 100).toFixed(1) + '%';
}

/* ── Section C: typewriter honest line ──────────────────────────── */
const honestSection = document.getElementById('honest');
const typewriterEl = document.getElementById('typewriter');
// The full sentence. Uses <em> for the emphasized word — we walk char-by-char
// through the RAW text but rebuild the HTML with the <em> preserved around
// the substring at the right position, so scrolling literally reveals both
// content and formatting together.
const TYPED_FULL_TEXT = 'Built by one person who got tired of\nassistants that only ever talk.';
const EM_START = TYPED_FULL_TEXT.indexOf('talk');
const EM_END = EM_START + 4;
function renderTyped(nChars) {
  const shown = TYPED_FULL_TEXT.slice(0, nChars);
  // If we're past the emphasized word's start, wrap the emphasized portion in <em>
  if (nChars <= EM_START) { typewriterEl.textContent = shown; return; }
  const before = TYPED_FULL_TEXT.slice(0, EM_START);
  const emShown = shown.slice(EM_START, EM_END);
  const after = shown.slice(EM_END);
  typewriterEl.innerHTML = escapeHtml(before) + '<em>' + escapeHtml(emShown) + '</em>' + escapeHtml(after);
}
function escapeHtml(s) { return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
function updateHonest() {
  const p = pinProgress(honestSection);
  // Give the sentence a comfortable slice of the section — types out over the middle 60%,
  // pauses at the ends so the reader gets a beat with the finished sentence before scrolling on.
  const t = Math.max(0, Math.min(1, (p - 0.2) / 0.6));
  const chars = Math.round(t * TYPED_FULL_TEXT.length);
  renderTyped(chars);
}

/* ── Section D: slow-approach access ────────────────────────────── */
const accessSection = document.getElementById('access');
const approachInner = document.getElementById('approach-inner');
function updateAccess() {
  const p = pinProgress(accessSection);
  // Two eased phases:
  //  0.00 - 0.55: content rises + scales + fades in (the approach)
  //  0.55 - 1.00: settles fully visible and holds
  const rise = Math.min(1, p / 0.55);
  const eased = 1 - Math.pow(1 - rise, 3);
  const scale = 0.72 + eased * 0.28;
  const ty = (1 - eased) * 30;
  approachInner.style.opacity = String(eased);
  approachInner.style.transform = `scale(${scale}) translateY(${ty}px)`;
}

/* ── Unified scroll dispatcher ──────────────────────────────────── */
function updateChapters() {
  if (!post.classList.contains('on')) return; // don't run while tunnel still active
  updateReveal();
  updateHCaps();
  updateHonest();
  updateAccess();
}
addEventListener('scroll', updateChapters, { passive: true });
addEventListener('resize', updateChapters);
// Also kick once on load in case the browser restored a mid-page scroll
requestAnimationFrame(updateChapters);

/* ══════════════════════════════════════════════════════════════════
   Early access flow — activate → form → counter → border pulse
   ══════════════════════════════════════════════════════════════════ */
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
    // STUB: local-only storage, no backend wired yet. Deliberately not seeded
    // with a fake inflated number (fabricated social proof = dark pattern).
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

  // Type "jarvis" → replay the border pulse
  let buf = '';
  addEventListener('keydown', (e) => {
    if (e.key.length !== 1) return;
    buf = (buf + e.key.toLowerCase()).slice(-6);
    if (buf.endsWith('jarvis')) pulseBorder();
  });
})();
