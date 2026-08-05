// ══════════════════════════════════════════════════════════════════
// O-AI — Early Access — Tunnel edition
// The scroll IS the camera path through an amber-lit corridor. At the end,
// the tunnel dissolves and the real product interface fades in. No decorative
// object dive — the tunnel resolves into the actual thing you're signing up for.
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

/* ── The tunnel ──────────────────────────────────────────────────── */
(function tunnel() {
  if (isReducedMotion) { skipTunnel(true); return; }

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x0A0907, 0.05);
  const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 200);

  // ── The corridor: rings of receding panels + edge-glow strips ──
  // Not a literal metal pipe. Thin ink-black panels arranged as square-ish
  // "chambers" along a winding Z-axis path, with amber edge lights running
  // along the seams — feels like passing through the inside of the O-AI system
  // itself, not a subway tunnel.
  const CORRIDOR_LENGTH = 200;       // world units of tunnel depth
  const CHAMBER_GAP = 4;             // gap between successive chambers
  const N_CHAMBERS = Math.floor(CORRIDOR_LENGTH / CHAMBER_GAP);

  // Camera path: a spline that gently curves left/right/up/down through Z.
  // Deliberately gentle — sharp turns disorient people scroll-wheel-driving.
  const pathPoints = [];
  for (let i = 0; i <= 32; i++) {
    const t = i / 32;
    const z = -t * CORRIDOR_LENGTH;
    const x = Math.sin(t * Math.PI * 2.4) * 3.5;   // gentle S-curve L-R
    const y = Math.sin(t * Math.PI * 1.6 + 0.5) * 2.0; // and up/down
    pathPoints.push(new THREE.Vector3(x, y, z));
  }
  const path = new THREE.CatmullRomCurve3(pathPoints, false, 'catmullrom', 0.3);

  // Chamber walls: a hollow box (4 side panels, open front/back) placed along path
  const panelMat = new THREE.MeshBasicMaterial({ color: 0x1A1612, side: THREE.DoubleSide });
  const chambers = [];
  for (let i = 0; i < N_CHAMBERS; i++) {
    const t = i / (N_CHAMBERS - 1);
    const pt = path.getPointAt(t);
    const tan = path.getTangentAt(t).normalize();

    const group = new THREE.Group();
    group.position.copy(pt);
    // Orient the chamber so its length axis follows the tangent
    const lookAt = pt.clone().add(tan);
    group.lookAt(lookAt);

    const size = 6;   // chamber inner "width/height" — bigger = more open feel
    const depth = CHAMBER_GAP * 0.9;

    // 4 walls (top, bottom, left, right) — no front/back so the camera can pass through
    const wallGeo = new THREE.PlaneGeometry(size, depth);
    const positions = [
      { x: 0, y: size / 2, rx: Math.PI / 2 },    // top
      { x: 0, y: -size / 2, rx: -Math.PI / 2 },  // bottom
      { x: -size / 2, y: 0, ry: Math.PI / 2 },   // left
      { x: size / 2, y: 0, ry: -Math.PI / 2 },   // right
    ];
    for (const p of positions) {
      const m = new THREE.Mesh(wallGeo, panelMat);
      m.position.set(p.x, p.y, 0);
      if (p.rx) m.rotation.x = p.rx;
      if (p.ry) m.rotation.y = p.ry;
      group.add(m);
    }

    // Amber edge lights: 4 thin bright lines at the chamber's front corners.
    // These are what read as "light strips receding into distance" — the tunnel's
    // signature look. Uses the exact agent-border bronze color from the real app.
    const edgeMat = new THREE.MeshBasicMaterial({ color: 0xB8763E });
    const edgeGeo = new THREE.BoxGeometry(size, 0.05, 0.05);
    const edges = [
      { x: 0, y: size / 2, z: -depth / 2 },
      { x: 0, y: -size / 2, z: -depth / 2 },
    ];
    for (const p of edges) {
      const m = new THREE.Mesh(edgeGeo, edgeMat);
      m.position.set(p.x, p.y, p.z);
      group.add(m);
    }
    // Vertical edges
    const edgeGeoV = new THREE.BoxGeometry(0.05, size, 0.05);
    const edgesV = [
      { x: -size / 2, y: 0, z: -depth / 2 },
      { x: size / 2, y: 0, z: -depth / 2 },
    ];
    for (const p of edgesV) {
      const m = new THREE.Mesh(edgeGeoV, edgeMat);
      m.position.set(p.x, p.y, p.z);
      group.add(m);
    }

    scene.add(group);
    chambers.push(group);
  }

  function resize() {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  addEventListener('resize', resize);

  // Scroll drives the camera along the path
  let currentT = 0, targetT = 0;
  function updateFromScroll() {
    const scrollTop = scrollY;
    const spacerH = spacer.offsetHeight;
    // We stop moving the camera slightly before scroll ends so the "arrival" text has
    // a beat to settle before the reveal chapter takes over.
    const usable = Math.max(1, spacerH - innerHeight);
    targetT = Math.max(0, Math.min(1, scrollTop / usable));
  }
  addEventListener('scroll', updateFromScroll, { passive: true });
  updateFromScroll();

  // Text panel state
  const panels = [...textLayer.querySelectorAll('.t-panel')].map((el) => ({
    el, at: parseFloat(el.dataset.at) || 0,
  }));

  function frame() {
    if (tunnelSkipped) return;
    // Ease camera progress toward scroll target — no snap
    currentT += (targetT - currentT) * 0.09;

    const pos = path.getPointAt(currentT);
    // Look a bit further ahead along the path so the camera "aims into" the next curve
    const lookT = Math.min(1, currentT + 0.02);
    const lookPos = path.getPointAt(lookT);
    camera.position.copy(pos);
    camera.lookAt(lookPos);

    // Very subtle roll based on horizontal curvature — reads as banking into turns
    const roll = (lookPos.x - pos.x) * 0.03;
    camera.up.set(Math.sin(roll), Math.cos(roll), 0);

    // Text panels: assign each a smooth opacity based on distance from its scroll anchor,
    // and let the closest one to `currentT` win. This way there's always exactly one panel
    // visible, and it cross-fades cleanly with its neighbors instead of hard-snapping on/off.
    // Original threshold approach caused two real bugs: (1) at scrollTop=0 the first panel
    // (at=0.05) wasn't visible AT ALL until you scrolled a tiny bit, and (2) between panels
    // there'd be a scroll range where nothing was on screen.
    let nearest = 0, minDist = Infinity;
    for (let i = 0; i < panels.length; i++) {
      const d = Math.abs(panels[i].at - currentT);
      if (d < minDist) { minDist = d; nearest = i; }
    }
    for (let i = 0; i < panels.length; i++) panels[i].el.classList.toggle('in', i === nearest);

    // When we've reached the end, hand off to the post-tunnel content
    if (currentT > 0.97 && !tunnelSkipped) skipTunnel(false);

    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();

/* ── Hand off from tunnel to real page ─────────────────────────────── */
function skipTunnel(instant) {
  if (tunnelSkipped) return;
  tunnelSkipped = true;
  canvas.classList.add('gone');
  textLayer.classList.add('gone');
  skipBtn.classList.add('gone');
  nav.classList.add('on');
  post.classList.add('on');
  // Release the scroll-driven tunnel — post-tunnel content flows normally now.
  // Do this BEFORE scrolling so the browser doesn't jump the camera through 500vh
  // of tunnel content on the way to the reveal section.
  spacer.style.height = '0';
  document.getElementById('reveal').scrollIntoView({ behavior: instant ? 'auto' : 'smooth' });
  // Re-observe reveal targets that entered view while the tunnel was covering them
  revealObserver.disconnect();
  document.querySelectorAll('.reveal').forEach((el) => revealObserver.observe(el));
  transcriptObserver.observe(document.getElementById('device-body'));
}
skipBtn.addEventListener('click', () => skipTunnel(false));

/* ── Reveal-on-scroll for post-tunnel content ──────────────────────── */
const revealObserver = new IntersectionObserver((entries) => {
  for (const en of entries) if (en.isIntersecting) { en.target.classList.add('in'); revealObserver.unobserve(en.target); }
}, { threshold: 0.18 });

/* ── Device-body transcript reveal ─────────────────────────────────── */
const transcriptObserver = new IntersectionObserver((entries) => {
  for (const en of entries) if (en.isIntersecting) {
    const lines = [...en.target.querySelectorAll('.d-line')];
    lines.forEach((el, i) => setTimeout(() => el.classList.add('in'), i * 480));
    transcriptObserver.disconnect();
  }
}, { threshold: 0.5 });

/* ── Early access: activate → form → counter, one border pulse ─────── */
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
    // STUB — swap for a real backend (e.g. Firebase) before public launch.
    // Deliberately NOT seeding a fake inflated count — that's a dark pattern.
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

  // Small callback: typing "jarvis" replays the border pulse.
  let buf = '';
  addEventListener('keydown', (e) => {
    if (e.key.length !== 1) return;
    buf = (buf + e.key.toLowerCase()).slice(-6);
    if (buf.endsWith('jarvis')) pulseBorder();
  });
})();
