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
  // ACES filmic tone mapping is needed so the HDR (>1.0) ribbon/particle colors
  // roll off smoothly into brights instead of getting hard-clipped to white.
  // Exposure kept at 1.0 so the marble reads at its natural brightness.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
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
const V_LINE  = 0x5FD69E;      // bright jade — for the ribbons/particles (bloom triggers here)
const V_VEIN  = 0x1E3B2A;      // dark green — the veining running through the marble

const coreScene = new THREE.Scene();
coreScene.background = null;
const coreCamera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
const coreGroup = new THREE.Group();
coreScene.add(coreGroup);

// Lighting for a cream marble stone (not obsidian anymore). Marble reads best
// with a warm key + a green rim — the warm side keeps the stone from turning
// entirely green (which would read as "green plastic prop"), the green rim
// carries the section's mood into the highlights.
// Lighting intensities kept LOW because the marble is pale — point lights at
// even moderate intensity blow out one facet into pure white. Ambient carries
// most of the illumination; the point lights are pushed further from the stone
// so the falloff smooths their contribution into subtle rim highlights rather
// than hot spots on the facet closest to each light.
coreScene.add(new THREE.AmbientLight(0x2a2a28, 0.55));
const rimGreen = new THREE.PointLight(V_LINE, 0.4, 40);
rimGreen.position.set(8, 5, 8); coreScene.add(rimGreen);
const rimWarm = new THREE.PointLight(0xffe4b8, 0.28, 40);
rimWarm.position.set(-7, -3, -5); coreScene.add(rimWarm);

// ── Procedural marble texture ────────────────────────────────────
// Generates a canvas image of cream marble with dark-green veining, then uses
// it as the diffuse map on the stone. Doing this procedurally (rather than
// shipping a texture asset) means no extra network fetch AND every visitor
// gets a slightly different seed of marble — but the seed is deterministic
// per session so it doesn't jitter between renders.
function makeMarbleTexture(size = 1024) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');

  // Base warm cream. Deliberately DARKER than natural cream marble (#d6cebe would
  // be closer to real polished marble) because at high-intensity lighting the
  // stone was blowing out completely; this base gives the point/rim lights room
  // to add highlight without exceeding the bloom threshold and losing the veining.
  ctx.fillStyle = '#a89f8f';
  ctx.fillRect(0, 0, size, size);

  // Cloudy base variation — soft radial gradients of slightly warmer/cooler cream
  const clouds = [['#c9c0af', 0.28], ['#e0d8c7', 0.22], ['#b8b0a0', 0.18]];
  for (let i = 0; i < 40; i++) {
    const [col, alpha] = clouds[i % clouds.length];
    const x = Math.random() * size, y = Math.random() * size;
    const r = 100 + Math.random() * 300;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const [rr, gg, bb] = [parseInt(col.slice(1,3),16), parseInt(col.slice(3,5),16), parseInt(col.slice(5,7),16)];
    g.addColorStop(0, `rgba(${rr},${gg},${bb},${alpha})`);
    g.addColorStop(1, `rgba(${rr},${gg},${bb},0)`);
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }

  // Green veins — drawn as flowing quadratic curves with varying alpha and
  // width. Real marble veins branch and taper, so we occasionally split a
  // vein midway through into a fainter secondary vein.
  function drawVein(x0, y0, primaryWidth, primaryAlpha) {
    ctx.strokeStyle = '#1E3B2A';
    ctx.lineCap = 'round';
    ctx.lineWidth = primaryWidth;
    ctx.globalAlpha = primaryAlpha;
    ctx.beginPath();
    let x = x0, y = y0;
    ctx.moveTo(x, y);
    let branchX = null, branchY = null;
    const steps = 24 + Math.floor(Math.random() * 12);
    for (let i = 0; i < steps; i++) {
      const nx = x + (Math.random() - 0.5) * 220;
      const ny = y + (Math.random() - 0.5) * 220;
      const cx = (x + nx) / 2 + (Math.random() - 0.5) * 80;
      const cy = (y + ny) / 2 + (Math.random() - 0.5) * 80;
      ctx.quadraticCurveTo(cx, cy, nx, ny);
      if (i === Math.floor(steps / 2)) { branchX = nx; branchY = ny; }
      x = nx; y = ny;
    }
    ctx.stroke();
    if (branchX !== null && Math.random() > 0.4) {
      drawVein(branchX, branchY, primaryWidth * 0.5, primaryAlpha * 0.6);
    }
  }
  // Bolder + more numerous veins than the first pass — the reference marble
  // has a strong dark-vein signature that reads at any camera angle, so we
  // want thicker primary veins with higher opacity (was too subtle before).
  for (let i = 0; i < 10; i++) drawVein(Math.random() * size, Math.random() * size, 3 + Math.random() * 4, 0.75 + Math.random() * 0.2);
  for (let i = 0; i < 18; i++) { ctx.globalAlpha = 1; drawVein(Math.random() * size, Math.random() * size, 1.2, 0.4 + Math.random() * 0.2); }
  ctx.globalAlpha = 1;

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// The stone itself: cream marble dodecahedron. Reduced envMapIntensity vs the
// obsidian version — polished marble reflects less than obsidian and the
// prominent veining is a stronger visual signature than reflections would be.
const marbleTex = makeMarbleTexture();
const coreGeo = new THREE.DodecahedronGeometry(1.4, 0);
const coreMat = new THREE.MeshPhysicalMaterial({
  map: marbleTex,
  color: 0xffffff,
  metalness: 0.05,
  roughness: 0.42,
  clearcoat: 0.7,
  clearcoatRoughness: 0.18,
  envMapIntensity: 0.55,
  flatShading: true,           // preserves crisp faceted planes — matches the reference
});
const coreMesh = new THREE.Mesh(coreGeo, coreMat);
coreGroup.add(coreMesh);

// "O-AI" engraved on the front face. Rendered as a canvas texture with a real
// brand-font glyph, applied to a plane just outside the front facet of the
// stone; because the plane is a CHILD of the stone group, it rotates with the
// stone — so the engraving stays on the same face as the stone spins, and
// becomes hidden on the far side (occluded by the stone) when it rotates past.
// That's the real "engraved into stone" effect: only visible when that face
// is toward the camera.
function makeOAITextTexture(size = 512) {
  const c = document.createElement('canvas');
  c.width = size; c.height = size / 2;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  // Slightly darker than the vein color, with a hint of shadow — reads as recessed
  const grad = ctx.createLinearGradient(0, 0, 0, c.height);
  grad.addColorStop(0, '#0f1f16');
  grad.addColorStop(1, '#1a3b28');
  ctx.fillStyle = grad;
  ctx.font = `800 ${Math.floor(size * 0.24)}px "Cabinet Grotesk", -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('O-AI', c.width / 2, c.height / 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}
const textMat = new THREE.MeshBasicMaterial({
  map: makeOAITextTexture(),
  transparent: true, depthWrite: false, opacity: 0.85,
});
const textPlane = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.75), textMat);
textPlane.position.set(0, 0, 1.42);   // just outside the front face of the r=1.4 stone
coreGroup.add(textPlane);
// If our custom font finishes loading AFTER the first draw, redraw the texture
// once fonts are ready so the "O-AI" mark uses Cabinet Grotesk not the fallback.
try {
  document.fonts.ready.then(() => {
    textMat.map = makeOAITextTexture();
    textMat.needsUpdate = true;
  });
} catch (_) {}

// ── Flowing ribbons of green light around the stone ────────────────
// TubeGeometry along non-axis-aligned CatmullRomCurve3 curves — real 3D
// paths that weave around the stone at varying radii and heights, NOT
// flat rings. Each ribbon has particles traveling along it (a small
// bright sphere moving with time along the curve's arc-length param),
// which is what reads as "liquid light flowing along the line" instead
// of a static torus.
const ribbonGroup = new THREE.Group();
coreGroup.add(ribbonGroup);

function makeOrbitCurve(a, b, c, tilt, phase, wave, waveFreq) {
  const pts = [];
  const N = 28;
  for (let i = 0; i <= N; i++) {
    const t = (i / N) * Math.PI * 2;
    const r = 2.4 + Math.sin(t * waveFreq + phase) * wave;
    let x = Math.cos(t + phase) * r * a;
    let y = Math.sin(t * 1.5 + phase * 1.4) * c;
    const z = Math.sin(t + phase) * r * b;
    const xt = x * Math.cos(tilt) - y * Math.sin(tilt);
    const yt = x * Math.sin(tilt) + y * Math.cos(tilt);
    pts.push(new THREE.Vector3(xt, yt, z));
  }
  return new THREE.CatmullRomCurve3(pts, true, 'catmullrom', 0.5);
}

const ribbonCurves = [
  makeOrbitCurve(1.00, 1.00, 0.55, 0.0, 0.0, 0.4, 3),
  makeOrbitCurve(1.15, 0.90, 0.85, 0.7, 1.3, 0.3, 4),
  makeOrbitCurve(0.92, 1.12, 1.10, -0.5, 2.6, 0.45, 2),
  makeOrbitCurve(1.05, 1.05, 0.35, 1.2, 4.0, 0.25, 5),
];
// Push ribbon colors into HDR range (RGB > 1.0) so they clearly exceed the raised
// bloom threshold (0.85, tuned to keep the pale marble from blooming). MeshBasicMaterial
// pipes RGB straight through — with tone mapping in the composer, values above 1.0
// give the bloom pass something bright to work with. Real "glowing line" result.
function hdrLine(mult = 2.4) {
  const c = new THREE.Color(V_LINE);
  c.multiplyScalar(mult);
  return c;
}
const ribbonTubes = ribbonCurves.map((curve, i) => {
  const geo = new THREE.TubeGeometry(curve, 220, 0.018 + i * 0.003, 8, true);
  const mat = new THREE.MeshBasicMaterial({ color: hdrLine(1.6), transparent: true, opacity: 0.9 });
  const m = new THREE.Mesh(geo, mat);
  ribbonGroup.add(m);
  return m;
});

// Particles: bright green spheres traveling along each curve's arc-length,
// each with its own speed + starting offset — reads as flowing liquid light.
const particleGeo = new THREE.SphereGeometry(1, 10, 10);
const particles = [];
ribbonCurves.forEach((curve) => {
  const count = 5 + Math.floor(Math.random() * 3);
  for (let i = 0; i < count; i++) {
    const size = 0.03 + Math.random() * 0.035;
    // Particles even brighter than ribbons — they're the "bright dots" of light
    // flowing along the path, must be the strongest bloom sources on screen.
    const m = new THREE.Mesh(particleGeo, new THREE.MeshBasicMaterial({ color: hdrLine(2.5) }));
    m.scale.setScalar(size);
    ribbonGroup.add(m);
    particles.push({ mesh: m, curve, t: Math.random(), speed: 0.0015 + Math.random() * 0.0025 });
  }
});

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
  // strength / radius / threshold — tuned live, in order:
  //   1. threshold RAISED to 0.85 so pale marble stays crisp (was blowing out)
  //   2. ribbon/particle colors pushed to HDR (>1.0) so they pass the threshold
  //   3. strength/radius pulled BACK from 1.1/0.6 to 0.55/0.35 because the HDR
  //      colors combined with the old bloom settings turned the whole viewport
  //      into a green flood, drowning the marble stone entirely.
  //   Final result: ribbons glow like actual light, marble stays readable.
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.4, 0.28, 0.85);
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

function stepCore() {
  const p = coreProgress();
  // Camera orbits the core once around over the section's scroll range,
  // easing above→level→above and dolly-in slightly at mid-orbit.
  const angle = -Math.PI * 0.25 + p * Math.PI * 2;
  const radius = 8.5 - Math.sin(p * Math.PI) * 0.8;
  const height = 2.4 * Math.cos(p * Math.PI);
  coreCamera.position.set(Math.sin(angle) * radius, height, Math.cos(angle) * radius);
  coreCamera.lookAt(0, 0, 0);

  // Stone itself: slow spin + subtle breathing tilt. Text plane and marble
  // share this rotation because they're both children of coreGroup — so the
  // engraved "O-AI" stays on the same face of the stone as it turns and gets
  // occluded on the far side.
  coreGroup.rotation.y += 0.0025;
  coreGroup.rotation.x = Math.sin(performance.now() * 0.00025) * 0.06;

  // Text plane always faces roughly outward — a subtle billboard hint so the
  // text stays legible over a wider range of orbit angles without becoming
  // a full sprite (which would break the "engraved into stone" illusion).
  textPlane.lookAt(coreCamera.position);

  // Ribbons themselves drift on independent axes so the flowing paths shift
  // over time — never a static shape.
  ribbonGroup.rotation.y -= 0.001;
  ribbonGroup.rotation.z = Math.sin(performance.now() * 0.00018) * 0.15;

  // Particles flow along their curves — this is what reads as "liquid light"
  // (bright points traveling the ribbon paths, rather than the ribbon itself
  // being animated). NOTE: rename the loop variable — 'p' is already the
  // section-progress value above; shadowing it would break the panel loop.
  for (const part of particles) {
    part.t = (part.t + part.speed) % 1;
    part.mesh.position.copy(part.curve.getPointAt(part.t));
  }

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
