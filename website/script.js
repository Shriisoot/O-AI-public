// ══════════════════════════════════════════════════════════════════
// O-AI — Early Access — Tunnel + Core + chaptered scroll
//
// Two WebGL scenes share ONE renderer/canvas (Three.js allows swapping the
// active scene+camera per render call cheaply, and this avoids the pain of
// two WebGL contexts fighting over the same DOM):
//
//   Phase "tunnel"  — WebGL corridor, camera flies along scroll (0..600vh)
//   Phase "core"    — WebGL faceted core, camera ORBITS around it on scroll
//                     (this is the "not normal scrolling" moment: scroll
//                     rotates a camera around an object instead of moving
//                     the page)
//   Phase "post"    — canvas fades out, normal DOM sections take over:
//                       - reveal-pin: device pinned, inner scene morphs
//                       - h-caps:     horizontal capabilities slide
//                       - honest:     typewriter reveal
//                       - access:     slow-approach CTA
//
// Phase is derived FROM SCROLL POSITION each frame (not latched), so
// scrolling BACK up correctly returns to earlier phases — a real bug in
// the previous latch-based handoff that made the tunnel unreachable once
// you'd scrolled past it.
// ══════════════════════════════════════════════════════════════════
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const isReducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const skipBtn = document.getElementById('skip-tunnel');
const canvas = document.getElementById('tunnel-canvas');
const textLayer = document.getElementById('tunnel-text-layer');
const nav = document.getElementById('nav');
const post = document.getElementById('post-tunnel');
const spacer = document.getElementById('scroll-spacer');
const coreSection = document.getElementById('core');
const corePanels = coreSection ? [...coreSection.querySelectorAll('.c-panel')] : [];
const coreLayer = document.querySelector('.core-text-layer');

/* ══════════════════════════════════════════════════════════════════
   Shared renderer + phase machine
   ══════════════════════════════════════════════════════════════════ */
let renderer = null;
let coreForceEnter = false; // true while user is jumping between phases via Skip

function ensureRenderer() {
  if (renderer) return renderer;
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  addEventListener('resize', () => renderer.setSize(innerWidth, innerHeight));
  return renderer;
}

/* Absolute-page top of an element (offsetTop chains up through offsetParents;
   plain .offsetTop returns position relative to the nearest offsetParent, which
   is the trap that made reveal-pin.offsetTop==0 — its parent .post-tunnel is
   position:relative, so it becomes its offsetParent). */
function pageTop(el) {
  let y = 0;
  while (el) { y += el.offsetTop; el = el.offsetParent; }
  return y;
}

/* Phase from scroll position: which sub-experience owns the viewport right now.
   Returns 'tunnel' | 'core' | 'post'. */
function currentPhase() {
  if (isReducedMotion) return 'post';
  const spacerH = spacer.offsetHeight;
  const coreEnd = pageTop(coreSection) + coreSection.offsetHeight - innerHeight;
  if (scrollY < spacerH) return 'tunnel';
  if (scrollY < coreEnd) return 'core';
  return 'post';
}

/* Progress 0..1 within each phase's own scroll range. */
function tunnelProgress() {
  const usable = Math.max(1, spacer.offsetHeight - innerHeight);
  return Math.max(0, Math.min(1, scrollY / usable));
}
function coreProgress() {
  const secTop = pageTop(coreSection);
  const usable = Math.max(1, coreSection.offsetHeight - innerHeight);
  return Math.max(0, Math.min(1, (scrollY - secTop) / usable));
}

/* ══════════════════════════════════════════════════════════════════
   TUNNEL SCENE
   ══════════════════════════════════════════════════════════════════ */
const tunnelScene = new THREE.Scene();
tunnelScene.fog = new THREE.FogExp2(0x0A0907, 0.05);
const tunnelCamera = new THREE.PerspectiveCamera(58, 1, 0.1, 200);
let tunnelPath = null;
const tunnelPanels = [...textLayer.querySelectorAll('.t-panel')].map((el) => ({
  el, at: parseFloat(el.dataset.at) || 0,
}));

(function buildTunnel() {
  const CORRIDOR_LENGTH = 200;
  const CHAMBER_GAP = 4;
  const N_CHAMBERS = Math.floor(CORRIDOR_LENGTH / CHAMBER_GAP);

  const pts = [];
  for (let i = 0; i <= 32; i++) {
    const t = i / 32;
    const z = -t * CORRIDOR_LENGTH;
    const x = Math.sin(t * Math.PI * 2.4) * 3.5;
    const y = Math.sin(t * Math.PI * 1.6 + 0.5) * 2.0;
    pts.push(new THREE.Vector3(x, y, z));
  }
  tunnelPath = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.3);

  const panelMat = new THREE.MeshBasicMaterial({ color: 0x1A1612, side: THREE.DoubleSide });
  const edgeMat = new THREE.MeshBasicMaterial({ color: 0xB8763E });
  for (let i = 0; i < N_CHAMBERS; i++) {
    const t = i / (N_CHAMBERS - 1);
    const pt = tunnelPath.getPointAt(t);
    const tan = tunnelPath.getTangentAt(t).normalize();
    const g = new THREE.Group();
    g.position.copy(pt);
    g.lookAt(pt.clone().add(tan));
    const size = 6, depth = CHAMBER_GAP * 0.9;
    const wallGeo = new THREE.PlaneGeometry(size, depth);
    const walls = [
      { x: 0, y: size / 2, rx: Math.PI / 2 },
      { x: 0, y: -size / 2, rx: -Math.PI / 2 },
      { x: -size / 2, y: 0, ry: Math.PI / 2 },
      { x: size / 2, y: 0, ry: -Math.PI / 2 },
    ];
    for (const w of walls) {
      const m = new THREE.Mesh(wallGeo, panelMat);
      m.position.set(w.x, w.y, 0);
      if (w.rx) m.rotation.x = w.rx;
      if (w.ry) m.rotation.y = w.ry;
      g.add(m);
    }
    const edgeGeoH = new THREE.BoxGeometry(size, 0.05, 0.05);
    for (const y of [size / 2, -size / 2]) {
      const m = new THREE.Mesh(edgeGeoH, edgeMat);
      m.position.set(0, y, -depth / 2); g.add(m);
    }
    const edgeGeoV = new THREE.BoxGeometry(0.05, size, 0.05);
    for (const x of [-size / 2, size / 2]) {
      const m = new THREE.Mesh(edgeGeoV, edgeMat);
      m.position.set(x, 0, -depth / 2); g.add(m);
    }
    tunnelScene.add(g);
  }
})();

let tunnelT = 0;
function stepTunnel() {
  const target = tunnelProgress();
  tunnelT += (target - tunnelT) * 0.12;
  const pos = tunnelPath.getPointAt(Math.max(0, Math.min(1, tunnelT)));
  const lookPos = tunnelPath.getPointAt(Math.min(1, tunnelT + 0.02));
  tunnelCamera.position.copy(pos);
  tunnelCamera.lookAt(lookPos);
  const roll = (lookPos.x - pos.x) * 0.03;
  tunnelCamera.up.set(Math.sin(roll), Math.cos(roll), 0);

  let nearest = 0, minDist = Infinity;
  for (let i = 0; i < tunnelPanels.length; i++) {
    const d = Math.abs(tunnelPanels[i].at - tunnelT);
    if (d < minDist) { minDist = d; nearest = i; }
  }
  for (let i = 0; i < tunnelPanels.length; i++) tunnelPanels[i].el.classList.toggle('in', i === nearest);
}

/* ══════════════════════════════════════════════════════════════════
   THE CORE — a polished obsidian dodecahedron (the O-AI logo geometry
   as an actual carved stone) with verdigris-green inner light, orbited
   by three glowing rings and a spark. Rendered with real physical
   materials + PMREM environment for genuine reflections, and post-
   processed through UnrealBloomPass so the green light ACTUALLY glows
   with halos + bleed instead of just being colored pixels.

   Color story: the site's warm bronze accents recede here — the Core is
   the technical heart of the machine, so it gets its own color language
   (verdigris jade, like oxidized copper), then bronze returns after.
   ══════════════════════════════════════════════════════════════════ */

// Verdigris palette — aged-copper green, glowing when bloomed.
const V_STONE = 0x0d0d11;      // near-black obsidian, slight cool tint
const V_GLOW  = 0x4FA37B;      // jade — emissive baseline (in-stone light)
const V_LINE  = 0x5FD69E;      // bright jade — for the rings/spark (bloom triggers here)

const coreScene = new THREE.Scene();
coreScene.background = null;
const coreCamera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
const coreGroup = new THREE.Group();
coreScene.add(coreGroup);

// Lighting: green from front for the section's color mood, warm rim from behind
// so the stone's specular reflections don't ALL go green — the two-tone contrast
// keeps the object reading as real polished stone, not a green-lit plastic prop.
coreScene.add(new THREE.AmbientLight(0x0a1f14, 0.7));
const rimGreen = new THREE.PointLight(V_LINE, 4.2, 40);
rimGreen.position.set(5, 3, 6); coreScene.add(rimGreen);
const rimWarm = new THREE.PointLight(0xf3d9a8, 1.2, 30);
rimWarm.position.set(-6, -2, -3); coreScene.add(rimWarm);

// The stone itself: polished obsidian dodecahedron. MeshPhysicalMaterial with
// low roughness + high clearcoat is what makes it read as actually reflective.
// The environment map (set below, once the renderer exists) is what supplies the
// scene reflections the material actually shows.
const coreGeo = new THREE.DodecahedronGeometry(1.4, 0);
const coreMat = new THREE.MeshPhysicalMaterial({
  color: V_STONE,
  metalness: 0.35,
  roughness: 0.12,
  clearcoat: 1.0,
  clearcoatRoughness: 0.08,
  emissive: V_GLOW,
  emissiveIntensity: 0.55,     // subtle glow from within — bloom amplifies this
  envMapIntensity: 1.4,
  flatShading: true,           // keeps facet planes reading crisp, not smooth-shaded
});
const coreMesh = new THREE.Mesh(coreGeo, coreMat);
coreGroup.add(coreMesh);

// Inner "heart" — a smaller sphere inside the dodecahedron acting as the light
// source at its center. With the outer stone's emissive + specular reflections,
// this suggests something is glowing WITHIN the stone rather than on its surface.
const heartMat = new THREE.MeshBasicMaterial({ color: V_LINE });
const heart = new THREE.Mesh(new THREE.SphereGeometry(0.32, 24, 24), heartMat);
coreGroup.add(heart);

// Three orbital rings on unaligned axes — gyroscopic feel, not flat halo.
// Thin torus geometry so they read as LINES not disks; MeshBasicMaterial at
// a bright color so the bloom pass picks them up and gives them real halos.
function makeRing(radius, tube, opacity) {
  const geo = new THREE.TorusGeometry(radius, tube, 12, 128);
  const mat = new THREE.MeshBasicMaterial({ color: V_LINE, transparent: true, opacity });
  return new THREE.Mesh(geo, mat);
}
const ring1 = makeRing(2.4, 0.018, 0.9);   ring1.rotation.set(Math.PI / 2, 0, 0);
const ring2 = makeRing(2.55, 0.014, 0.75); ring2.rotation.set(Math.PI / 2.4, 0.4, 0);
const ring3 = makeRing(2.7, 0.012, 0.6);   ring3.rotation.set(0.7, 1.1, 0.3);
coreGroup.add(ring1, ring2, ring3);

// Spark: a small bright orbiting point, guaranteed to bloom into a strong halo
const spark = new THREE.Mesh(
  new THREE.SphereGeometry(0.055, 16, 16),
  new THREE.MeshBasicMaterial({ color: V_LINE })
);
coreScene.add(spark);

// PMREM environment for the reflections. Deferred to first render because it
// needs the renderer to exist first. Uses RoomEnvironment (built-in) rather
// than an external HDRI so there's no extra network fetch.
let coreEnvInstalled = false;
function installCoreEnv() {
  if (coreEnvInstalled || !renderer) return;
  const pmrem = new THREE.PMREMGenerator(renderer);
  coreScene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  coreEnvInstalled = true;
}

// EffectComposer for bloom. Built lazily so it uses the shared renderer once
// it's created. Rebuilt on resize (composer's internal targets need matching size).
let coreComposer = null;
function buildCoreComposer() {
  if (!renderer) return null;
  const c = new EffectComposer(renderer);
  c.setSize(innerWidth, innerHeight);
  c.setPixelRatio(Math.min(devicePixelRatio, 2));
  c.addPass(new RenderPass(coreScene, coreCamera));
  // strength/radius/threshold tuned: strong enough for the rings to feel truly
  // luminous (real halos, real light-spread), threshold high enough that the
  // dark obsidian stone doesn't itself bloom — only the emissive/basic bright
  // pixels (rings, spark, emissive glow within the stone) get the treatment.
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.9, 0.55, 0.38);
  c.addPass(bloom);
  c.addPass(new OutputPass());
  return c;
}
function ensureCoreComposer() {
  if (coreComposer) return coreComposer;
  coreComposer = buildCoreComposer();
  return coreComposer;
}
// Rebuild composer + resize on window resize so bloom targets stay correct
addEventListener('resize', () => {
  if (coreComposer) coreComposer.setSize(innerWidth, innerHeight);
});

let sparkAngle = 0;
function stepCore() {
  const p = coreProgress();
  // Camera orbits the core once around over the section's scroll range,
  // easing above→level→above and dolly-in slightly at mid-orbit.
  const angle = -Math.PI * 0.25 + p * Math.PI * 2;
  const radius = 8.5 - Math.sin(p * Math.PI) * 0.8;
  const height = 2.4 * Math.cos(p * Math.PI);
  coreCamera.position.set(Math.sin(angle) * radius, height, Math.cos(angle) * radius);
  coreCamera.lookAt(0, 0, 0);

  // Stone itself: slow rotation on Y with subtle X-tilt breathing.
  // Rings spin on their OWN axes independently of the stone's group rotation
  // so the three-ring gyroscope reads as three separate systems, not a rigid halo.
  coreMesh.rotation.y += 0.005;
  coreMesh.rotation.x = Math.sin(performance.now() * 0.00025) * 0.08;
  heart.rotation.y -= 0.008;

  ring1.rotation.z += 0.006;
  ring2.rotation.x += 0.004;
  ring2.rotation.y -= 0.005;
  ring3.rotation.z -= 0.007;
  ring3.rotation.x += 0.002;

  // Spark orbits on a Lissajous curve for organic-looking motion
  sparkAngle += 0.03;
  spark.position.set(
    Math.cos(sparkAngle) * 2.5,
    Math.sin(sparkAngle * 1.3) * 0.7,
    Math.sin(sparkAngle) * 2.5,
  );

  // Toggle core-side text panels by nearest scroll waypoint
  let nearest = 0, minDist = Infinity;
  for (let i = 0; i < corePanels.length; i++) {
    const at = parseFloat(corePanels[i].dataset.at) || 0;
    const d = Math.abs(at - p);
    if (d < minDist) { minDist = d; nearest = i; }
  }
  for (let i = 0; i < corePanels.length; i++) corePanels[i].classList.toggle('in', i === nearest);
}

/* ══════════════════════════════════════════════════════════════════
   Main render loop — dispatches by current phase
   ══════════════════════════════════════════════════════════════════ */
function resizeCameras() {
  const aspect = innerWidth / Math.max(1, innerHeight);
  tunnelCamera.aspect = aspect; tunnelCamera.updateProjectionMatrix();
  coreCamera.aspect = aspect; coreCamera.updateProjectionMatrix();
}
resizeCameras();
addEventListener('resize', resizeCameras);

function frame() {
  const phase = currentPhase();
  // Sync DOM state (tunnel text vs core text vs post content) with the phase
  const inTunnel = phase === 'tunnel';
  const inCore = phase === 'core';
  const inPost = phase === 'post';

  canvas.classList.toggle('gone', inPost);
  textLayer.classList.toggle('gone', !inTunnel);
  coreLayer.classList.toggle('gone', !inCore);
  skipBtn.classList.toggle('gone', !inTunnel);
  nav.classList.toggle('on', !inTunnel); // nav visible from Core onward
  post.classList.toggle('on', inPost || inCore); // core sits on the ink background too

  if (isReducedMotion) { ensureRenderer(); requestAnimationFrame(frame); return; }
  ensureRenderer();

  if (inTunnel) {
    stepTunnel();
    renderer.render(tunnelScene, tunnelCamera);
  } else if (inCore) {
    installCoreEnv();               // one-time, requires renderer to exist
    const composer = ensureCoreComposer();
    stepCore();
    if (composer) composer.render();
    else renderer.render(coreScene, coreCamera);   // fallback if composer failed
  }
  // In 'post' the canvas is faded out via CSS — we don't render anything
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

/* Skip intro — jumps past both tunnel AND core, straight to the real content. */
skipBtn.addEventListener('click', () => {
  const target = document.getElementById('reveal-pin');
  target.scrollIntoView({ behavior: 'smooth' });
});

/* ══════════════════════════════════════════════════════════════════
   Chaptered scroll for post-tunnel sections
   ══════════════════════════════════════════════════════════════════ */
function pinProgress(sectionEl) {
  const r = sectionEl.getBoundingClientRect();
  const total = sectionEl.offsetHeight - innerHeight;
  if (total <= 0) return r.top < 0 ? 1 : 0;
  const passed = Math.max(0, -r.top);
  return Math.max(0, Math.min(1, passed / total));
}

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
  const total = revealPin.offsetHeight - innerHeight;
  const targetProgress = (i + 0.5) / scenes.length;
  scrollTo({ top: pageTop(revealPin) + total * targetProgress, behavior: 'smooth' });
}));
function updateReveal() {
  const p = pinProgress(revealPin);
  setScene(Math.min(scenes.length - 1, Math.floor(p * scenes.length)));
}

const hCapsSection = document.getElementById('h-caps');
const hCapsTrack = document.getElementById('h-caps-track');
const hCapsBar = document.getElementById('h-caps-bar');
function updateHCaps() {
  const p = pinProgress(hCapsSection);
  const nPages = hCapsTrack.children.length;
  const maxTranslate = (nPages - 1) * innerWidth;
  const eased = 1 - Math.pow(1 - p, 1.2);
  hCapsTrack.style.transform = `translateX(${-eased * maxTranslate}px)`;
  hCapsBar.style.width = (p * 100).toFixed(1) + '%';
}

const honestSection = document.getElementById('honest');
const typewriterEl = document.getElementById('typewriter');
const TYPED_FULL_TEXT = 'Built by one person who got tired of\nassistants that only ever talk.';
const EM_START = TYPED_FULL_TEXT.indexOf('talk');
const EM_END = EM_START + 4;
function escapeHtml(s) { return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
function renderTyped(nChars) {
  const shown = TYPED_FULL_TEXT.slice(0, nChars);
  if (nChars <= EM_START) { typewriterEl.textContent = shown; return; }
  const before = TYPED_FULL_TEXT.slice(0, EM_START);
  const emShown = shown.slice(EM_START, EM_END);
  const after = shown.slice(EM_END);
  typewriterEl.innerHTML = escapeHtml(before) + '<em>' + escapeHtml(emShown) + '</em>' + escapeHtml(after);
}
function updateHonest() {
  const p = pinProgress(honestSection);
  const t = Math.max(0, Math.min(1, (p - 0.2) / 0.6));
  renderTyped(Math.round(t * TYPED_FULL_TEXT.length));
}

const accessSection = document.getElementById('access');
const approachInner = document.getElementById('approach-inner');
function updateAccess() {
  const p = pinProgress(accessSection);
  const rise = Math.min(1, p / 0.55);
  const eased = 1 - Math.pow(1 - rise, 3);
  approachInner.style.opacity = String(eased);
  approachInner.style.transform = `scale(${0.72 + eased * 0.28}) translateY(${(1 - eased) * 30}px)`;
}

function updateChapters() {
  if (!post.classList.contains('on')) return;
  updateReveal();
  updateHCaps();
  updateHonest();
  updateAccess();
}
addEventListener('scroll', updateChapters, { passive: true });
addEventListener('resize', updateChapters);
requestAnimationFrame(updateChapters);

/* ══════════════════════════════════════════════════════════════════
   Early-access flow: activate → form → counter, one border pulse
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
    // with a fake inflated number — fabricated social proof is a dark pattern.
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

  let buf = '';
  addEventListener('keydown', (e) => {
    if (e.key.length !== 1) return;
    buf = (buf + e.key.toLowerCase()).slice(-6);
    if (buf.endsWith('jarvis')) pulseBorder();
  });
})();
