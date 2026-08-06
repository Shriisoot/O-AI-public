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
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';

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
  // Half-res transmission buffer — the emerald re-renders the scene into a
  // transmission target every frame; this is the single biggest perf lever and
  // keeps the gem+electricity+bloom at ~60fps with no visible loss on an organic gem.
  if ('transmissionResolutionScale' in renderer) renderer.transmissionResolutionScale = 0.5;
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

// ══════════════════════════════════════════════════════════════════
// THE EMERALD — a real translucent glassy gemstone (replaces the marble).
// Built from the emerald-core-design workflow synthesis: an irregular
// crystalline hull (ConvexGeometry over seeded points) with a glass
// transmission material whose GREEN comes from Beer-Lambert volumetric
// absorption (attenuationColor/Distance), not surface tint — so it reads
// as a deep gem, not green plastic. Bright opaque details INSIDE the shell
// (inner crystal + glow core) refract through the glass and bloom.
// ══════════════════════════════════════════════════════════════════

// Deterministic RNG so the crystal shape is stable between renders (not jittering).
function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}

// Irregular crystalline hull: ~64 seeded points on a sphere, elongated vertically
// + per-point radial jitter, then hulled by ConvexGeometry. ConvexGeometry gives
// NON-indexed flat per-face normals for free → crisp hard facets (the raw-crystal
// look). Do NOT computeVertexNormals — that would smooth it into a potato.
function makeEmeraldGeo(seed, { ry = 1.6, rxz = 1.05, base = 1.3, N = 64 } = {}) {
  const rng = mulberry32(seed);
  const pts = [];
  for (let i = 0; i < N; i++) {
    const u = rng(), v = rng();
    const theta = Math.acos(2 * u - 1), phi = 2 * Math.PI * v;
    let x = Math.sin(theta) * Math.cos(phi), y = Math.cos(theta), z = Math.sin(theta) * Math.sin(phi);
    const j = 0.78 + rng() * 0.32;               // radial jitter → irregular facets
    x *= rxz * j * base; y *= ry * j * base; z *= rxz * j * base;
    if (rng() > 0.9) y *= 1.2;                    // occasional sharp crystal tip
    pts.push(new THREE.Vector3(x, y, z));
  }
  return new ConvexGeometry(pts);
}

// OUTER glassy shell. transparent MUST stay false (transmission handles see-through;
// transparent:true would double-blend and move it to the sorted queue, breaking the
// opaque-inner-detail-refracts-through-glass trick and depth occlusion of the arcs).
const emeraldGeo = makeEmeraldGeo(7);
const emeraldMat = new THREE.MeshPhysicalMaterial({
  color: 0xeafff2, transmission: 1.0, ior: 1.57, thickness: 2.2,
  attenuationColor: new THREE.Color(0x12a852), attenuationDistance: 0.7,
  roughness: 0.05, metalness: 0.0, clearcoat: 1.0, clearcoatRoughness: 0.04,
  reflectivity: 0.5, specularIntensity: 1.0, envMapIntensity: 1.35, dispersion: 0.4,
  iridescence: 0.12, iridescenceIOR: 1.3,
  emissive: new THREE.Color(0x0b6b32), emissiveIntensity: 0.32,
  transparent: false, depthWrite: true, flatShading: false,
});
const coreMesh = new THREE.Mesh(emeraldGeo, emeraldMat);
coreGroup.add(coreMesh);

// INNER crystal — OPAQUE (transmission:0). A transmissive mesh nested inside another
// transmissive mesh is NOT reliably captured in the outer shell's transmission buffer;
// opaque guarantees it lands there and refracts through the glass as internal planes.
const innerCrystal = new THREE.Mesh(
  makeEmeraldGeo(23, { base: 1.3 * 0.6 }),
  new THREE.MeshPhysicalMaterial({
    color: 0xdfffe9, roughness: 0.12, metalness: 0.0, clearcoat: 0.6,
    emissive: new THREE.Color(0x0a5a2a), emissiveIntensity: 0.35,
  })
);
innerCrystal.rotation.set(0.5, 0.8, 0.2);
coreGroup.add(innerCrystal);

// BRIGHT internal highlight — opaque HDR (RGB>1), so it refracts through the shell
// AND crosses the bloom threshold. Small, so it's a floating highlight not a flood.
const glowCore = new THREE.Mesh(
  new THREE.IcosahedronGeometry(0.35, 1),
  new THREE.MeshBasicMaterial({ color: new THREE.Color(0x5FD69E).multiplyScalar(2.6) })
);
coreGroup.add(glowCore);

// Kept from the old ribbon system per the design plan (electricity reuses the
// HDR linear-color convention); harmless if unused elsewhere.
function hdrLine(mult = 2.4) { return new THREE.Color(V_LINE).multiplyScalar(mult); }

// ══════════════════════════════════════════════════════════════════
// GREEN ELECTRICITY — arcs (ONE LineSegments) + spark stream (ONE Points),
// both children of coreGroup so they follow the gem's left/right slide.
// Midpoint-displacement fractal bolts, rewritten in place each frame into
// preallocated typed arrays (zero per-frame allocation). HDR-green colors
// so they bloom into real glow; depthTest:true so arcs behind the gem are
// occluded by it.
// ══════════════════════════════════════════════════════════════════
const boltGroup = new THREE.Group(); coreGroup.add(boltGroup);
const N_BOLTS = 8, SEGS = 32, PTS = SEGS + 1, MAX_V = N_BOLTS * SEGS * 2;
const arcPos = new Float32Array(MAX_V * 3), arcCol = new Float32Array(MAX_V * 3);
const arcGeo = new THREE.BufferGeometry();
arcGeo.setAttribute('position', new THREE.BufferAttribute(arcPos, 3));
arcGeo.setAttribute('color', new THREE.BufferAttribute(arcCol, 3));
const arcMat = new THREE.LineBasicMaterial({
  vertexColors: true, transparent: true, blending: THREE.AdditiveBlending,
  depthWrite: false, depthTest: true, toneMapped: true,
});
boltGroup.add(new THREE.LineSegments(arcGeo, arcMat));

const CORE_C = new THREE.Color(0.45, 3.1, 1.15);   // LINEAR HDR (green >> 1 blooms hardest)
const _m = new THREE.Vector3(), _d = new THREE.Vector3(), _n = new THREE.Vector3();
function anchor(o) {
  const u = Math.random() * 6.283, v = Math.acos(2 * Math.random() - 1), r = 1.55 + Math.random() * 0.5;
  o.set(Math.sin(v) * Math.cos(u) * r, Math.cos(v) * r * 1.35, Math.sin(v) * Math.sin(u) * r);
}
const bolts = Array.from({ length: N_BOLTS }, () => ({
  p: Array.from({ length: PTS }, () => new THREE.Vector3()),
  a: new THREE.Vector3(), b: new THREE.Vector3(),
  next: 0, on: true, phase: 0, head: Math.random(), strike: 0,
}));
function rebuildBolt(bl) {
  anchor(bl.a); anchor(bl.b);
  if (bl.a.distanceToSquared(bl.b) < 1e-4) bl.b.x += 0.5;   // guard coincident anchors (NaN)
  const p = bl.p, rough = 0.55 * bl.a.distanceTo(bl.b);
  p[0].copy(bl.a); p[SEGS].copy(bl.b);
  for (let st = SEGS; st > 1; st >>= 1) {
    const amp = rough * (st / SEGS);
    for (let i = 0; i < SEGS; i += st) {
      const mid = i + (st >> 1);
      _m.addVectors(p[i], p[i + st]).multiplyScalar(0.5);
      _n.copy(_m).normalize();
      _d.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(amp)
        .addScaledVector(_n, amp * 0.4);        // bias outward → bolt bows OVER the gem
      p[mid].copy(_m).add(_d);
    }
  }
}
bolts.forEach(rebuildBolt);

// Round additive spark sprite (Points render as SQUARES without a texture).
function makeSparkSprite() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(180,255,210,1)');
  g.addColorStop(0.4, 'rgba(90,240,150,0.7)');
  g.addColorStop(1, 'rgba(40,180,90,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const NS = 420, sPos = new Float32Array(NS * 3), sparks = [];
for (let i = 0; i < NS; i++) sparks.push({ b: i % N_BOLTS, t: Math.random(), s: 0.6 + Math.random() * 0.8 });
const sGeo = new THREE.BufferGeometry(); sGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
const sMat = new THREE.PointsMaterial({
  size: 0.14, map: makeSparkSprite(), color: new THREE.Color(0.4, 2.6, 1.0),
  transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true, sizeAttenuation: true,
});
boltGroup.add(new THREE.Points(sGeo, sMat));

// Called at end of stepCore(): electricity charges up with scroll intensity.
function stepElectric(now, intensity) {
  let v = 0;
  for (const bl of bolts) {
    if (now > bl.phase) { bl.on = !bl.on; bl.phase = now + (bl.on ? 200 + Math.random() * 300 : 100 + Math.random() * 300); }
    if (now > bl.next) { rebuildBolt(bl); bl.next = now + 50 + Math.random() * 80; }   // staggered flicker
    if (Math.random() < 0.006) bl.strike = now + 90;                                    // intermittent bright strike
    const amp = (now < bl.strike ? 2.8 : 0.6 + Math.random() * 0.7) * (bl.on ? 1 : 0) * (0.5 + 0.5 * intensity);
    bl.head = (bl.head + 0.02) % 1;
    for (let s = 0; s < SEGS; s++) {
      const tt = (s + 0.5) / SEGS;
      const k = amp * (0.35 + 0.65 * Math.exp(-((tt - bl.head) ** 2) / 0.01));           // traveling ionization head
      const pA = bl.p[s], pB = bl.p[s + 1];
      arcPos[v * 3] = pA.x; arcPos[v * 3 + 1] = pA.y; arcPos[v * 3 + 2] = pA.z;
      arcCol[v * 3] = CORE_C.r * k; arcCol[v * 3 + 1] = CORE_C.g * k; arcCol[v * 3 + 2] = CORE_C.b * k; v++;
      arcPos[v * 3] = pB.x; arcPos[v * 3 + 1] = pB.y; arcPos[v * 3 + 2] = pB.z;
      arcCol[v * 3] = CORE_C.r * k; arcCol[v * 3 + 1] = CORE_C.g * k; arcCol[v * 3 + 2] = CORE_C.b * k; v++;
    }
  }
  arcGeo.attributes.position.needsUpdate = arcGeo.attributes.color.needsUpdate = true;
  for (let i = 0; i < NS; i++) {
    const sp = sparks[i];
    sp.t += sp.s * 0.016;
    if (sp.t > 1) { sp.t = 0; sp.b = (sp.b + 1) % N_BOLTS; }
    const P = bolts[sp.b].p[Math.min(sp.t * SEGS | 0, SEGS)];
    sPos[i * 3] = P.x; sPos[i * 3 + 1] = P.y; sPos[i * 3 + 2] = P.z;
  }
  sGeo.attributes.position.needsUpdate = true;
}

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
  // Emerald bloom (design-synthesis negotiated values): threshold 0.78 lets the
  // glow core + specular hotspots + HDR electricity halo, while the gem BODY
  // (emissiveIntensity 0.32) stays under threshold and reads as glass — NOT a
  // uniform green flood. Strength/radius kept modest so the additive electricity
  // doesn't re-flood the viewport. Tune HDR magnitudes (CORE_C, glowCore mult),
  // not these, if the arcs need more pop.
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.5, 0.32, 0.78);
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

// smoothstep + lerp for the scroll timeline
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
// Which facet panel reveals when, and on which side the TEXT emerges. To reveal
// text on side S, the gem must sit on side -S (so the text comes out from behind
// its trailing edge). Matches the existing data-side on the .c-panel markup.
const REVEALS = [
  { i: 1, start: 0.10, side: 'right' },
  { i: 2, start: 0.36, side: 'left' },
  { i: 3, start: 0.64, side: 'right' },
];

function stepCore() {
  const p = coreProgress();

  // FIXED camera — the "not normal scrolling" is now the gem sliding + text
  // emerging from behind it, not an orbit.
  coreCamera.position.set(0, 0.3, 8.5);
  coreCamera.lookAt(0, 0, 0);

  // Gem slide -1..1 derived PURELY from scroll progress (no eased state var) so a
  // Skip/jump lands on a correct static pose instantly instead of visibly catching up.
  let slide;
  if (p < 0.10) slide = 0;
  else if (p < 0.36) slide = lerp(0, -1, ss(0.10, 0.26, p));
  else if (p < 0.64) slide = lerp(-1, 1, ss(0.36, 0.54, p));
  else if (p < 0.90) slide = lerp(1, -1, ss(0.64, 0.82, p));
  else slide = lerp(-1, 0, ss(0.90, 1, p));
  const worldHalfW = Math.tan(THREE.MathUtils.degToRad(45 / 2)) * 8.5 * coreCamera.aspect;
  coreGroup.position.x = slide * worldHalfW * 0.42;
  coreGroup.position.y = Math.sin(performance.now() * 0.00025) * 0.05;   // breathe
  coreGroup.rotation.y += 0.0022;                                        // spin
  innerCrystal.rotation.y -= 0.0016;                                     // internal-facet parallax
  glowCore.rotation.y += 0.004;

  // Project the gem centre + its left/right silhouette edges to screen px, so the
  // CSS mask edge tracks the gem's REAL projected outline (wobbles as it breathes).
  const c = new THREE.Vector3().copy(coreGroup.position).project(coreCamera);
  const cx = (c.x * 0.5 + 0.5) * innerWidth, halfW = innerWidth / 2, F = 26, R = 1.9;
  const camR = new THREE.Vector3(1, 0, 0).applyQuaternion(coreCamera.quaternion);
  const pr = new THREE.Vector3().copy(coreGroup.position).addScaledVector(camR, R).project(coreCamera);
  const pl = new THREE.Vector3().copy(coreGroup.position).addScaledVector(camR, -R).project(coreCamera);
  const rightEdge = (pr.x * 0.5 + 0.5) * innerWidth, leftEdge = (pl.x * 0.5 + 0.5) * innerWidth;

  REVEALS.forEach((r, k) => {
    const el = corePanels[r.i]; if (!el) return;
    const sign = r.side === 'right' ? 1 : -1;
    const nextStart = (REVEALS[k + 1] || { start: 0.90 }).start;
    // emergence e: 0 = centred on & fully masked by the gem, 1 = fully out to its side
    const e = Math.max(0, ss(r.start, r.start + 0.16, p) - ss(nextStart, nextStart + 0.16, p));
    // Emerged offset 0.22 (was 0.30): with a centered inner column this keeps the
    // readable text fully on-screen on BOTH sides — 0.30 pushed the left-side column
    // partly off the left viewport edge.
    const x = lerp(cx - halfW, sign * innerWidth * 0.22, e);
    el.style.opacity = e > 0.001 ? '1' : '0';
    el.style.transform = `translate(-50%,-50%) translateX(${x}px)`;
    // CRITICAL: mask px are relative to the panel's OWN border-box, but the panel is
    // shifted by translateX(x). So a viewport-space edge (rightEdge/leftEdge from the gem's
    // projection) must be converted into panel space by removing that translate — otherwise
    // the mask edge lands ~x px away from the gem and clips text nowhere near it.
    el.style.webkitMaskImage = el.style.maskImage = r.side === 'right'
      ? `linear-gradient(90deg,transparent ${rightEdge - x}px,#000 ${rightEdge - x + F}px)`
      : `linear-gradient(270deg,transparent ${innerWidth - leftEdge + x}px,#000 ${innerWidth - leftEdge + x + F}px)`;
  });

  // Intro (centred, unmasked) fades out as you enter; outro fades in at the end.
  corePanels[0].style.opacity = String(1 - ss(0.06, 0.12, p));
  corePanels[4].style.opacity = String(ss(0.90, 0.97, p));
  corePanels[0].style.maskImage = corePanels[0].style.webkitMaskImage = 'none';
  corePanels[4].style.maskImage = corePanels[4].style.webkitMaskImage = 'none';

  stepElectric(performance.now(), p);   // electricity intensifies with scroll, follows the slide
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
