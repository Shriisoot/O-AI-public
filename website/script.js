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
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
// Firebase (waitlist backend) — full-URL CDN imports so no importmap entry is needed.
// Version pinned deliberately (Firebase's CDN serves exact versions only, no "latest"
// alias) — bump both URLs together if you want a newer SDK; check
// https://firebase.google.com/docs/web/setup for the current release.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js';
import { getFirestore, doc, setDoc, serverTimestamp } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js';
import { FIREBASE_CONFIG } from './firebase-config.js';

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
  // FULL-resolution transmission buffer — the emerald re-renders the scene into a
  // transmission target every frame. Half-res read muddy/opaque; full-res makes the gem
  // genuinely SEE-THROUGH (crisp refraction of the environment + water behind it). Costlier,
  // but the user has okayed the FPS trade for realism; the adaptive tier can still drop it.
  if ('transmissionResolutionScale' in renderer) renderer.transmissionResolutionScale = 1.0;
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
tunnelScene.background = new THREE.Color(0x020806);
tunnelScene.fog = new THREE.FogExp2(0x03130c, 0.026);
const tunnelCamera = new THREE.PerspectiveCamera(62, 1, 0.1, 260);
let tunnelPath = null;
// T3+T1 tunnel pieces (assigned in buildTunnel, animated in stepTunnel)
let tuTubeMat = null, tuMotes = null, tuMotePos = null, tuMoteBase = null;
let tuPts = null, tuNorm = null, tuBinorm = null, tuEndGlow = null, tuEndHot = null;
let tuSpark = null, tuRingMat = null, tuMoteMat = null, tuPhase = 0, tuMotePhase = 0, tuLast = 0, tuLastFlash = 0;
const TU_SEG = 240;
const tunnelCine = document.getElementById('tunnel-cine');
const cineFlash = document.getElementById('cine-flash');
const cineBarTop = document.querySelector('.cine-bar-top');
const cineBarBot = document.querySelector('.cine-bar-bottom');
const tunnelPanels = [...textLayer.querySelectorAll('.t-panel')].map((el) => ({
  el, at: parseFloat(el.dataset.at) || 0,
}));

// soft radial sprite textures (built on a canvas, reused for motes + the end beacon)
function makeDotTex() {
  const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d');
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.4, 'rgba(185,255,220,0.8)'); g.addColorStop(1, 'rgba(185,255,220,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c);
}
function makeGlowTex(coreStop) {
  const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d');
  const g = x.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(coreStop * 0.5, 'rgba(150,255,210,0.9)');
  g.addColorStop(coreStop, 'rgba(80,220,150,0.4)'); g.addColorStop(1, 'rgba(40,120,80,0)');
  x.fillStyle = g; x.fillRect(0, 0, 256, 256); return new THREE.CanvasTexture(c);
}

(function buildTunnel() {
  const CORRIDOR_LENGTH = 200, TUBE_R = 5.2;

  const pts = [];
  for (let i = 0; i <= 32; i++) {
    const t = i / 32, z = -t * CORRIDOR_LENGTH;
    pts.push(new THREE.Vector3(Math.sin(t * Math.PI * 2.2) * 1.8, Math.sin(t * Math.PI * 1.5 + 0.5) * 1.25, z));
  }
  tunnelPath = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.4);

  // ── the tube itself: a shader wall of emerald rings streaming toward you + faint seams ──
  const tubeGeo = new THREE.TubeGeometry(tunnelPath, 220, TUBE_R, 24, false);
  tuTubeMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uIgnite: { value: 0 } }, side: THREE.BackSide, fog: false,
    vertexShader: `varying vec2 vUv; varying float vZ;
      void main(){ vUv=uv; vec4 mv=modelViewMatrix*vec4(position,1.0); vZ=-mv.z; gl_Position=projectionMatrix*mv; }`,
    fragmentShader: `precision highp float; varying vec2 vUv; varying float vZ; uniform float uTime; uniform float uIgnite;
      void main(){
        float along=vUv.x;
        float r=fract(along*46.0 + uTime*0.6);
        float ring=smoothstep(0.0,0.04,r)*(1.0-smoothstep(0.06,0.13,r));
        float seam=1.0-smoothstep(0.0,0.02,abs(fract(vUv.y*12.0)-0.5));
        vec3 emerald=vec3(0.20,0.95,0.62);
        // dark before ignition; the wavefront (uIgnite) brings the tube to life
        vec3 col=(vec3(0.006,0.03,0.02) + emerald*ring*1.5 + emerald*seam*0.10)*uIgnite + emerald*0.006;
        col*=clamp(exp(-0.012*vZ)+0.05,0.0,1.0);     // depth read: bright mid, dark near+far
        gl_FragColor=vec4(col,1.0);
      }`,
  });
  tunnelScene.add(new THREE.Mesh(tubeGeo, tuTubeMat));

  // ── accent rings you fly through (additive, fogged for depth) ──
  tuRingMat = new THREE.MeshBasicMaterial({ color: 0x4be0a0, transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false });
  const ringGeo = new THREE.TorusGeometry(TUBE_R * 0.82, 0.03, 8, 40);
  const RN = 26;
  for (let i = 1; i < RN; i++) {
    const t = i / RN, p = tunnelPath.getPointAt(t), tan = tunnelPath.getTangentAt(t);
    const m = new THREE.Mesh(ringGeo, tuRingMat); m.position.copy(p); m.lookAt(p.clone().add(tan)); tunnelScene.add(m);
  }

  // ── rushing motes (T1): points threaded through the tube via Frenet frames ──
  tuPts = tunnelPath.getPoints(TU_SEG);
  const fr = tunnelPath.computeFrenetFrames(TU_SEG, false);
  tuNorm = fr.normals; tuBinorm = fr.binormals;
  const MN = 1400;
  tuMotePos = new Float32Array(MN * 3); const col = new Float32Array(MN * 3);
  tuMoteBase = new Array(MN);
  for (let i = 0; i < MN; i++) {
    const a = Math.random() * Math.PI * 2, rad = (0.22 + Math.random() * 0.78) * (TUBE_R - 0.6);
    tuMoteBase[i] = { s: Math.random() * TU_SEG, spd: 5 + Math.random() * 13, nx: Math.cos(a) * rad, ny: Math.sin(a) * rad };
    const bright = Math.random() < 0.2;
    col[i * 3] = bright ? 0.7 : 0.18; col[i * 3 + 1] = bright ? 1.0 : 0.9; col[i * 3 + 2] = bright ? 0.85 : 0.55;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(tuMotePos, 3));
  moteGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  tuMoteMat = new THREE.PointsMaterial({ size: 0.42, map: makeDotTex(), vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true, opacity: 0 });
  tuMotes = new THREE.Points(moteGeo, tuMoteMat); tuMotes.frustumCulled = false; tunnelScene.add(tuMotes);

  // ── the beacon at the throat: grows + brightens as you approach, becomes the Core ──
  const endP = tunnelPath.getPointAt(1);
  tuEndGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: makeGlowTex(0.55), color: 0x5fe0a0, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, opacity: 0.6 }));
  tuEndGlow.position.copy(endP); tuEndGlow.scale.set(10, 10, 1); tunnelScene.add(tuEndGlow);
  tuEndHot = new THREE.Sprite(new THREE.SpriteMaterial({ map: makeGlowTex(0.9), color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, opacity: 0 }));
  tuEndHot.position.copy(endP); tuEndHot.scale.set(3, 3, 1); tunnelScene.add(tuEndHot);

  // the igniting spark — rushes from ahead into the camera during the first beat
  tuSpark = new THREE.Sprite(new THREE.SpriteMaterial({ map: makeGlowTex(0.7), color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, opacity: 0 }));
  tuSpark.scale.set(1.2, 1.2, 1); tunnelScene.add(tuSpark);
})();

let tunnelT = 0;
function stepTunnel() {
  const target = tunnelProgress();
  tunnelT += (target - tunnelT) * 0.12;
  const tt = Math.max(0, Math.min(1, tunnelT));

  const time = performance.now() * 0.001;
  const dt = tuLast ? Math.min(0.05, time - tuLast) : 0.016; tuLast = time;

  // IGNITION wavefront — the spark's passing (≈0.02→0.12) brings the tube to life
  const ignite = Math.max(0, Math.min(1, (tt - 0.02) / 0.10));
  if (tuTubeMat) tuTubeMat.uniforms.uIgnite.value = ignite;
  if (tuMoteMat) tuMoteMat.opacity = 0.08 + 0.92 * ignite;
  if (tuRingMat) tuRingMat.opacity = 0.55 * ignite;

  // reactor spool-up — ring + mote flow accelerate as you descend (phase accumulators
  // so the speed can change without the pattern jumping)
  tuPhase += dt * (0.5 + tt * 2.6);
  tuMotePhase += dt * (0.6 + tt * 2.2);
  if (tuTubeMat) tuTubeMat.uniforms.uTime.value = tuPhase;

  // camera fly + building shake (only after ignition)
  const pos = tunnelPath.getPointAt(tt);
  const lookPos = tunnelPath.getPointAt(Math.min(1, tt + 0.02));
  const shake = (0.03 + tt * 0.16) * Math.min(1, ignite * 1.2);
  pos.x += (Math.sin(time * 23.3) + Math.sin(time * 41.7)) * 0.5 * shake;
  pos.y += (Math.cos(time * 19.1) + Math.sin(time * 37.3)) * 0.5 * shake;
  tunnelCamera.position.copy(pos);
  tunnelCamera.lookAt(lookPos);
  const roll = (lookPos.x - pos.x) * 0.02 + Math.sin(time * 3.1) * 0.02 * tt;
  tunnelCamera.up.set(Math.sin(roll), Math.cos(roll), 0);

  // the spark rushes from ahead into the camera during the first beat, then dies
  if (tuSpark) {
    if (tt < 0.12) {
      const u = tt / 0.12;
      tuSpark.position.copy(tunnelPath.getPointAt(Math.min(1, tt + 0.20 * (1 - u) + 0.01)));
      const grow = 1.2 + u * 5.0; tuSpark.scale.set(grow, grow, 1);
      tuSpark.material.opacity = Math.sin(u * Math.PI) + (1 - u) * 0.2;
    } else if (tuSpark.material.opacity !== 0) { tuSpark.material.opacity = 0; }
  }

  // rushing motes stream toward the camera (s decreases over time; wraps)
  if (tuMotes) {
    const N = tuMoteBase.length, last = tuPts.length - 1;
    for (let i = 0; i < N; i++) {
      const b = tuMoteBase[i];
      let s = (b.s - tuMotePhase * b.spd) % TU_SEG; if (s < 0) s += TU_SEG;
      const i0 = s | 0, i1 = Math.min(i0 + 1, last), f = s - i0;
      const p0 = tuPts[i0], p1 = tuPts[i1], nrm = tuNorm[i0], bin = tuBinorm[i0], o = i * 3;
      tuMotePos[o]     = p0.x + (p1.x - p0.x) * f + nrm.x * b.nx + bin.x * b.ny;
      tuMotePos[o + 1] = p0.y + (p1.y - p0.y) * f + nrm.y * b.nx + bin.y * b.ny;
      tuMotePos[o + 2] = p0.z + (p1.z - p0.z) * f + nrm.z * b.nx + bin.z * b.ny;
    }
    tuMotes.geometry.attributes.position.needsUpdate = true;
  }

  // the throat beacon blooms as you approach — held back further so it doesn't wash
  // out "This is O-AI." (which is on-screen roughly tt 0.84→1); the hot white core
  // only really flares in the last beat, right as the punch-through flash covers it.
  if (tuEndGlow) {
    tuEndGlow.scale.setScalar(9 + tt * 40);
    tuEndGlow.material.opacity = (0.4 + 0.4 * tt) * Math.max(0.12, ignite);
    tuEndHot.scale.setScalar(2 + tt * tt * 26);
    tuEndHot.material.opacity = Math.max(0, (tt - 0.86) / 0.14) * 0.85;
  }

  // cinematic overlay: letterbox slides in then out, whiteout at the spark + the final punch-through
  if (tunnelCine) {
    const barH = Math.max(0, Math.min(1, tt / 0.06) - Math.max(0, (tt - 0.9) / 0.1)) * 7;
    if (cineBarTop) cineBarTop.style.height = barH.toFixed(2) + 'vh';
    if (cineBarBot) cineBarBot.style.height = barH.toFixed(2) + 'vh';
    const sparkFlash = tt < 0.12 ? Math.max(0, 1 - Math.abs(tt - 0.09) / 0.03) * 0.7 : 0;
    // held off until 0.95 so "This is O-AI." has a clean, dark-enough window to read,
    // then a fast punch to full white right at the very end — that whiteout is what
    // BRIDGES the hard cut into the Core (see frame(), core-phase fade-out below).
    const endFlash = Math.max(0, (tt - 0.95) / 0.05);
    tuLastFlash = Math.min(1, Math.max(sparkFlash, endFlash * endFlash));
    if (cineFlash) cineFlash.style.opacity = tuLastFlash.toFixed(3);
  }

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

// CINEMATIC LIGHT RIG — soft white KEY, emerald RIM, dim FILL, strong BACK. The BACK light
// (+ the lit backlight card below) is what makes the gem GLOW: light physically transmits
// THROUGH the stone. No emissive glow anymore (see S3). Shadow maps off — a transmissive
// body casts a wrong/opaque shadow.
coreScene.add(new THREE.AmbientLight(0x0c1712, 0.25));
const keyL = new THREE.DirectionalLight(0xfff3e6, 2.2); keyL.position.set(4.5, 6, 5);
const rimL = new THREE.DirectionalLight(0x2bff8f, 3.2); rimL.position.set(-6.5, 2.2, 3.5);
const fillL = new THREE.DirectionalLight(0x2a4a55, 0.45); fillL.position.set(-3, -2.5, 4);
const backL = new THREE.DirectionalLight(0x5fe0a0, 3.2); backL.position.set(0, 1.6, -7); // drives the through-glow (green, not white, so no hot white blobs)
coreScene.add(keyL, rimL, fillL, backL);

// BACKLIGHT SOFTBOX — the glow SOURCE the gem transmits (exactly like a studio softbox
// behind a gemstone). A radial gradient (bright emerald core → transparent rim) so that,
// seen THROUGH the transmissive gem, it reads as a soft organic glow orb — not the hard
// bright square a flat lit plane produced. The EMERALD stays emissive-0; the glow is
// purely transmitted light, honouring the brief. Lives in coreScene (NOT coreGroup) so the
// gem's spin/wobble never swings it out from behind; per-frame it tracks only the slide.x.
function makeBacklightTexture() {
  const s = 256, cv = document.createElement('canvas'); cv.width = cv.height = s;
  const g = cv.getContext('2d');
  const grd = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  // Dim, soft backlight — the studio HDR env now carries the through-glow, so this only needs
  // to lift the gem's back a touch. Kept low so it never blazes through as a hot square.
  grd.addColorStop(0.00, 'rgba(60, 120, 88, 0.34)');
  grd.addColorStop(0.34, 'rgba(34, 100, 64, 0.24)');
  grd.addColorStop(0.66, 'rgba(12, 58, 36, 0.12)');
  grd.addColorStop(1.00, 'rgba(0, 0, 0, 0.0)');          // transparent rim kills the square silhouette
  g.fillStyle = grd; g.fillRect(0, 0, s, s);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
const backCard = new THREE.Mesh(
  new THREE.PlaneGeometry(6.5, 6.5),
  new THREE.MeshBasicMaterial({ map: makeBacklightTexture(), transparent: true,
    depthWrite: false, blending: THREE.NormalBlending, toneMapped: true })
);
backCard.position.set(0, 0, -3.2);
coreScene.add(backCard);

// ══════════════════════════════════════════════════════════════════
// THE RAW EMERALD — a real mined-emerald crystal (emerald-photoreal design).
// A jittered HEXAGONAL PRISM (real beryl habit) with a DARK, strongly
// absorptive semi-glass body, GLOWING INTERNAL FRACTURE VEINS (thin bright
// tubes living inside the shell, blurred by the rough transmission into
// light-trapped-in-cracks), thin GOLD seam filigree, and an engraved "O-AI".
// Orbited by liquid-glass ribbons that dissolve + reappear along their length.
// ══════════════════════════════════════════════════════════════════

// Deterministic RNG so the crystal is stable between renders.
function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}

// Raw emerald geometry = jittered hexagonal prism (CylinderGeometry radialSegments:6).
// Ships real UVs + hard prism facets; per-vertex low-freq noise + a leaning shear + a
// chipped top give the uneven raw-crystal habit (not a machined gem, not a round blob).
function makeRawEmeraldGeo(seed, { ry = 1.15, r = 1.05, taperTop = 0.82 } = {}) {
  const rng = mulberry32(seed);
  const g = new THREE.CylinderGeometry(r * taperTop, r, ry * 2, 6, 5, false);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const n = 0.14 * Math.sin(y * 1.7 + seed) + 0.10 * (rng() - 0.5);   // irregular facets
    const s = 1 + n, lean = Math.max(0, y) * 0.12;                       // top leans → chipped crystal
    p.setXYZ(i, x * s + lean, y, z * s);
  }
  for (let i = 0; i < p.count; i++) { if (p.getY(i) > ry * 0.9 && rng() > 0.5) p.setY(i, p.getY(i) - 0.35 * rng()); }
  g.computeVertexNormals();
  return g;
}

// DARK deep-green body: LESS transmission (0.6, stays dark) + SHORT attenuation (0.30,
// light dies fast → deep bottle-green core) + higher roughness (raw, not polished; also
// diffuses the internal veins into soft glow). Body emissive ~off — the glow comes from
// the veins, not the body. transparent:false keeps it opaque-queue so inner detail
// refracts through + it depth-occludes the ribbons behind it.
const emeraldGeo = makeRawEmeraldGeo(7);
// MUSEUM-GRADE BACKLIT EMERALD. The green is 100% volumetric ABSORPTION (neutral white
// surface color; attenuation supplies all the hue). The glow is 100% TRANSMITTED light —
// emissive is OFF, so the body stays under the bloom threshold and reads SHARP. The single
// most important number is attenuationDistance 1.15 (was 0.15): short = opaque-black, this
// lets the backlight survive the journey through the stone and glow out the thin edges.
// onBeforeCompile injects (all LINEAR — OutputPass is the only tonemap): frosted triplanar
// roughness = pseudo-SSS scattering of the transmitted backlight; a micro-imperfection
// normal on top of the flat facets; and a white facet-EDGE highlight that bloom picks up.
const emeraldMat = new THREE.MeshPhysicalMaterial({
  color: 0xffffff, transmission: 0.96, ior: 1.57, thickness: 2.6,
  // attenuationDistance is the master glow-through knob; the shader now multiplies it
  // 0.5..1.8x per zone (and ~2.4x along fractures), so 0.5 gives dark zones ~0.25 (deep
  // teal-black) and glow zones ~0.9 (light survives + glows out the thin edges).
  attenuationColor: new THREE.Color(0x2fb56e), attenuationDistance: 1.15,
  roughness: 0.05, metalness: 0.0, clearcoat: 0.8, clearcoatRoughness: 0.04,
  specularIntensity: 1.0, specularColor: 0xffffff, envMapIntensity: 2.0,
  iridescence: 0.08, iridescenceIOR: 1.3, iridescenceThicknessRange: [120, 400],
  dispersion: 2.5,
  emissive: 0x000000, emissiveIntensity: 0.0,
  transparent: false, depthWrite: true, flatShading: true,
});
emeraldMat.onBeforeCompile = (sh) => {
  sh.uniforms.uTime = { value: 0 };
  emeraldMat.userData.sh = sh;

  // VERTEX — object-space position varying (welds the internal pattern to the crystal)
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vObjPos;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjPos = position;');

  // (A) FRAGMENT <common> — noise helpers (LINEAR). fbm/ridge = veins, plane-distance =
  // cleavage fractures, sphere blobs = jardín inclusions.
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>
      varying vec3 vObjPos; uniform float uTime;
      float hashE(vec3 p){return fract(sin(dot(p,vec3(27.1,57.7,113.5)))*43758.5453);}
      float vnoiseE(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
        return mix(mix(mix(hashE(i),hashE(i+vec3(1,0,0)),f.x),mix(hashE(i+vec3(0,1,0)),hashE(i+vec3(1,1,0)),f.x),f.y),
                   mix(mix(hashE(i+vec3(0,0,1)),hashE(i+vec3(1,0,1)),f.x),mix(hashE(i+vec3(0,1,1)),hashE(i+vec3(1,1,1)),f.x),f.y),f.z);}
      float fbmE(vec3 p){float a=0.5,s=0.0;for(int i=0;i<6;i++){s+=a*vnoiseE(p);p*=2.03;a*=0.5;}return s;}
      float ridgeE(vec3 p){float n=fbmE(p);n=1.0-abs(n*2.0-1.0);return n*n;}
      // Many cleavage planes + a fine secondary crack layer → rich internal fracture detail.
      float fracturePlanesE(vec3 p){
        float d=1e3;
        d=min(d,abs(dot(p,normalize(vec3( 0.70,0.20,0.68)))-0.15));
        d=min(d,abs(dot(p,normalize(vec3(-0.30,0.90,0.25)))+0.35));
        d=min(d,abs(dot(p,normalize(vec3( 0.15,-0.50,0.85)))-0.55));
        d=min(d,abs(dot(p,normalize(vec3( 0.85,-0.20,-0.48)))+0.10));
        d=min(d,abs(dot(p,normalize(vec3(-0.55,0.35,0.75)))-0.72));
        d=min(d,abs(dot(p,normalize(vec3( 0.42,0.66,-0.62)))+0.48));
        float warp=(fbmE(p*2.3)-0.5)*0.25 + (fbmE(p*7.5)-0.5)*0.08;   // coarse + fine crack wander
        return smoothstep(0.05,0.0,d+warp);}
      float inclusionsE(vec3 p){
        float m=0.0;
        for(int i=0;i<9;i++){float fi=float(i);
          vec3 c=(vec3(hashE(vec3(fi,1.0,2.0)),hashE(vec3(fi,5.0,9.0)),hashE(vec3(fi,3.0,7.0)))*2.0-1.0)*1.2;
          float rad=0.10+0.16*hashE(vec3(fi,8.0,4.0));            // varied inclusion sizes
          m=max(m,smoothstep(rad,0.0,length(p-c)));}
        return m;}
      vec3 triNoiseNormalE(vec3 p){
        float nx=vnoiseE(p*9.0+vec3(uTime*0.02,0.0,0.0));
        float ny=vnoiseE(p*9.0+37.0);
        float nz=vnoiseE(p*9.0+91.0);
        return normalize(vec3(nx-0.5,ny-0.5,nz-0.5));}`)

  // (B) ROUGHNESS — compute ALL internal fields ONCE (reused in normal + transmission),
  // per-face reflection variance, fracture/inclusion roughening, gentle surface zoning.
    .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      vec3  eP     = vObjPos;
      vec3  eG1    = dFdx(eP), eG2 = dFdy(eP);
      vec3  eFaceN = normalize(cross(eG1, eG2) + 1e-6);      // stable object-space per-face key
      float eFaceId= hashE(floor(eFaceN*7.0)+0.5);
      float eZone  = fbmE(eP*1.25 + 11.0);
      float eVeins = ridgeE(eP*3.1);
      float eFrac  = fracturePlanesE(eP);
      float eIncl  = inclusionsE(eP);
      float eFrost = fbmE(eP*4.0);
      float eFine  = fbmE(eP*9.0 + 5.0);                     // fine internal mottling (4k detail)
      float eRgh   = mix(0.05, 0.20, smoothstep(0.35,0.75,eFrost));
      eRgh = mix(eRgh, eRgh+0.14, eFaceId);                  // per-face reflection variance
      eRgh += 0.30*eFrac + 0.35*eIncl + 0.05*eFine;          // cleavage + inclusions + fine grain
      roughnessFactor = clamp(eRgh, 0.03, 0.6);
      diffuseColor.rgb *= mix(vec3(0.80,0.90,0.85), vec3(1.06,1.08,1.03), smoothstep(0.2,0.8,eZone));
      diffuseColor.rgb *= 0.90 + 0.20*eFine;                 // fine mottled variation`)

  // (C) NORMAL — micro imperfection + per-face tilt (env varies facet-to-facet) + WHITE,
  // sharper, top-weighted edge highlight (bloom-bait for the wet top speculars).
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      normal = normalize(normal
        + 0.045*triNoiseNormalE(eP)
        + 0.020*(vec3(eFaceId, hashE(eFaceN+3.1), hashE(eFaceN+7.7))-0.5)
        + 0.016*triNoiseNormalE(eP*3.6+13.0));               // fine micro-scratches / surface grain
      float edgeE = clamp(length(fwidth(nonPerturbedNormal))*12.0, 0.0, 1.0);
      float rimE  = pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 4.0);
      vec3  upV   = normalize((viewMatrix*vec4(0.0,1.0,0.0,0.0)).xyz);
      float topW  = 0.5 + 0.5*clamp(dot(normalize(normal), upV), 0.0, 1.0);
      diffuseColor.rgb += edgeE*rimE*topW*vec3(1.0)*0.9;`);

  // (D) TRANSMISSION — the internal COLOR VARIATION lives here: modulate the per-fragment
  // attenuation of the TRANSMITTED backlight (glow stays transmitted, emissive stays 0).
  // Patch the live r0.180 chunk then splice it in (a string mismatch degrades to a no-op).
  const TF = THREE.ShaderChunk.transmission_fragment.replace(
    'material.attenuationColor = attenuationColor;',
    `material.attenuationColor = attenuationColor;
     {
       float atten = attenuationDistance;
       atten *= mix(0.72, 1.35, smoothstep(0.22,0.82,eZone)); // brighter, more see-through emerald
       atten *= mix(1.0, 0.5, eVeins);                        // warm mineral veins are denser
       atten *= mix(1.0, 0.42, eIncl);                        // inclusions block light
       atten  = mix(atten, atten*1.5, eFrac);                 // cleavage lets light shoot through
       material.attenuationDistance = max(atten, 0.05);
       vec3 ac = attenuationColor;
       ac = mix(ac, vec3(0.55,0.36,0.14), eVeins*0.75);       // golden-brown matrix (LINEAR)
       ac = mix(ac, vec3(0.05,0.24,0.22), (1.0-smoothstep(0.18,0.6,eZone))*0.38); // teal shadows (lighter)
       material.attenuationColor = ac;
     }`
  );
  sh.fragmentShader = sh.fragmentShader.replace('#include <transmission_fragment>', TF);
};
const coreMesh = new THREE.Mesh(emeraldGeo, emeraldMat);
coreGroup.add(coreMesh);
// HERO IS NOW THE LIQUID-METAL CORE (raymarched, below) — the emerald gem is retired but kept
// in the graph (hidden) so it can be flipped back on. coreGroup still slides for the reveal.
coreMesh.visible = false;

// Centers + uniformly scales a geometry in place so its X/Z half-width matches
// targetHalfWidth. Used below to bring the real gem model to the same scale the
// procedural gem was tuned at (R=1.9 in the reveal-mask math further down), so
// swapping geometry needs no other code changes.
function centerAndScaleGeometry(geo, targetHalfWidth) {
  geo.computeBoundingBox();
  const box = geo.boundingBox, center = new THREE.Vector3(); box.getCenter(center);
  geo.translate(-center.x, -center.y, -center.z);
  const size = new THREE.Vector3(); box.getSize(size);
  const scale = targetHalfWidth / (Math.max(size.x, size.z) / 2);
  geo.scale(scale, scale, scale);
  geo.computeBoundingBox();
  return { scale, size: geo.boundingBox.getSize(new THREE.Vector3()) };
}

// ── MINERAL INCLUSION FLECKS ───────────────────────────────────────
// Replaces the old emissive glowHeart + HDR veins (which faked the glow with light-EMITTING
// geometry — against the brief). These are OPAQUE and only CATCH the rim/back light (never
// emit), reading as tiny mineral sparkles / jardín through the transmissive shell. Opaque
// MeshStandard → no extra transmission pass. They ride inside the shell and slide/wobble
// with the gem (children of coreGroup).
const FLECK_N = 10;
const fleckMesh = new THREE.InstancedMesh(
  new THREE.IcosahedronGeometry(0.035, 0),
  new THREE.MeshStandardMaterial({ color: 0xdfeee4, metalness: 0.6, roughness: 0.25 }),
  FLECK_N
);
{
  const rng = mulberry32(31);
  const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();
  for (let i = 0; i < FLECK_N; i++) {
    _p.set((rng() * 2 - 1) * 0.6, (rng() * 2 - 1) * 0.9, (rng() * 2 - 1) * 0.6);
    _q.setFromEuler(new THREE.Euler(rng() * 6.28, rng() * 6.28, rng() * 6.28));
    _s.setScalar(0.6 + rng() * 1.4);
    _m.compose(_p, _q, _s); fleckMesh.setMatrixAt(i, _m);
  }
}
coreGroup.add(fleckMesh); fleckMesh.visible = false;   // gem retired (liquid-metal core)

// Slowly rotate the (dark) environment so its reflections sweep across the gem's facets as
// it turns — dynamic reflections without the cost of Screen-Space Reflections.
coreScene.environmentRotation = new THREE.Euler();

// ── GOLD seam filigree ─────────────────────────────────────────────
// Thin metallic gold on ~1/3 of the real facet seams. NON-emissive — its pop is
// reflection of the PMREM env, NOT glow (any emissive would bloom into neon and
// re-create the lightning the user rejected). Sits just proud of the surface.
const goldMat = new THREE.MeshStandardMaterial({ color: 0xc4922c, metalness: 1.0, roughness: 0.33, envMapIntensity: 1.7 });
const goldGrp = new THREE.Group();
coreGroup.add(goldGrp);
// The reference is a RAW crystal with NO applied gold jewelry — the warm accents there are
// golden-brown MINERAL MATRIX seen through the stone, which the emerald's (D) transmission
// splice now reproduces (eVeins). The metallic filigree read as an artificial cage, so it's
// hidden (survives rebuildGoldFiligree, which only clears/adds children). Flip to re-enable.
goldGrp.visible = false;
// Rebuildable (not just an init-time IIFE) so swapping in the real gem model can
// regenerate the seam filigree from its ACTUAL facet edges instead of the procedural
// stone's. angleThreshold lower (14) for the real gem — it has many small facets, so
// the 22° threshold tuned for the chunky hex prism would miss real seams there.
function rebuildGoldFiligree(geo, angleThreshold = 22, hug = 1.008) {
  goldGrp.clear();
  const edges = new THREE.EdgesGeometry(geo, angleThreshold);
  const ep = edges.attributes.position, rng = mulberry32(4);
  for (let i = 0; i < ep.count; i += 2) {
    if (rng() > 0.34) continue;
    const a = new THREE.Vector3().fromBufferAttribute(ep, i).multiplyScalar(hug);
    const b = new THREE.Vector3().fromBufferAttribute(ep, i + 1).multiplyScalar(hug);
    if (a.distanceToSquared(b) < 1e-6) continue;
    goldGrp.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.LineCurve3(a, b), 1, 0.009 + rng() * 0.006, 4, false), goldMat));
  }
}
rebuildGoldFiligree(emeraldGeo);

// ── Engraved "O-AI" on the front facet ─────────────────────────────
// A bump/alpha plane sharing the stone's material: only the letter strokes show, cut
// INWARD (negative bumpScale) so it reads as carved, not a floating label. Rotates and
// lights with the stone; disappears as the facet turns away.
function makeTextBump(txt) {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 512;
  const x = c.getContext('2d');
  x.fillStyle = '#000'; x.fillRect(0, 0, 1024, 512);
  x.font = '800 200px "Cabinet Grotesk", Georgia, serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillStyle = '#fff'; x.fillText(txt, 512, 256);
  const t = new THREE.CanvasTexture(c); t.anisotropy = 4; return t;
}
const embBump = makeTextBump('O-AI');
const emb = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.75), new THREE.MeshPhysicalMaterial({
  color: 0x2c6b45, roughness: 0.24, metalness: 0.0, clearcoat: 1.0, clearcoatRoughness: 0.14,
  bumpMap: embBump, bumpScale: -0.06, alphaMap: embBump, transparent: true,
  polygonOffset: true, polygonOffsetFactor: -2,
}));
emb.position.set(0, 0.15, 1.02);
coreGroup.add(emb); emb.visible = false;               // gem retired (liquid-metal core)
try { document.fonts.ready.then(() => { emb.material.bumpMap = emb.material.alphaMap = makeTextBump('O-AI'); emb.material.needsUpdate = true; }); } catch (_) {}

// ── Floating emerald shards (ONE InstancedMesh, opaque, 1 draw call) ─
const SHARD_N = 16;
const shardGeo = makeRawEmeraldGeo(51, { ry: 0.16, r: 0.16 });
const shardMat = new THREE.MeshPhysicalMaterial({
  color: 0x1f7a4a, roughness: 0.15, metalness: 0.0, clearcoat: 0.6,
  emissive: new THREE.Color(0x0c5a2c), emissiveIntensity: 0.1, envMapIntensity: 1.2, flatShading: true,
});
const shards = new THREE.InstancedMesh(shardGeo, shardMat, SHARD_N);
shards.frustumCulled = false;
const _shardData = [];
{
  const rng = mulberry32(88), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _mtx = new THREE.Matrix4();
  for (let i = 0; i < SHARD_N; i++) {
    const dir = new THREE.Vector3(rng() * 2 - 1, (rng() * 2 - 1) + 0.4, rng() * 2 - 1).normalize();
    const rad = 2.4 + rng() * 1.5;
    _p.copy(dir).multiplyScalar(rad);
    const sc = 0.5 + rng() * 0.9;
    _shardData.push({ base: _p.clone(), rad, ang: Math.atan2(_p.z, _p.x), y: _p.y, bob: rng() * 6.28,
      spin: new THREE.Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).multiplyScalar(0.01),
      rot: new THREE.Euler(rng() * 6.28, rng() * 6.28, rng() * 6.28), sc });
    _e.copy(_shardData[i].rot); _q.setFromEuler(_e); _s.setScalar(sc);
    _mtx.compose(_p, _q, _s); shards.setMatrixAt(i, _mtx);
  }
}
coreGroup.add(shards);
const _shardQ = new THREE.Quaternion(), _shardE = new THREE.Euler(), _shardS = new THREE.Vector3(), _shardP = new THREE.Vector3(), _shardM = new THREE.Matrix4();
function stepShards(now) {
  for (let i = 0; i < SHARD_N; i++) {
    const d = _shardData[i];
    d.ang += 0.0013;
    _shardP.set(Math.cos(d.ang) * d.rad, d.y + Math.sin(now * 0.0004 + d.bob) * 0.18, Math.sin(d.ang) * d.rad);
    d.rot.x += d.spin.x; d.rot.y += d.spin.y; d.rot.z += d.spin.z;
    _shardE.copy(d.rot); _shardQ.setFromEuler(_shardE); _shardS.setScalar(d.sc);
    _shardM.compose(_shardP, _shardQ, _shardS); shards.setMatrixAt(i, _shardM);
  }
  shards.instanceMatrix.needsUpdate = true;
}

// ── Real gem model: swap the procedural hex-prism for the actual "Princess" cut
// from the user's supplied glTF (assets/gems/gems.gltf) once it loads. Picked over
// the file's other 8 cuts (Round/Oval/Cushion/Pear/Marquise/Heart/Trillion/Baguette)
// because its underside X-facet pattern scatters the internal glow into a real
// starburst, and its sharp right-angle symmetry matches the site's geometric brand
// language better than the more "bridal" cuts. The model ships NO UVs (same as our
// procedural geometry) so it drops straight into the existing transmission material,
// vein, gold-seam and emboss techniques with no shader changes. Scaled to the same
// R=1.9 half-width the reveal-mask math already assumes, so that code needs no changes.
new GLTFLoader().load(
  'assets/gems/gems.gltf',
  (gltf) => {
    const node = gltf.scene.getObjectByName('Princess');
    if (!node || !node.geometry) { console.warn('[core] Princess node not found in gems.gltf — keeping procedural gem'); return; }
    const geo = node.geometry.clone();
    // The node carries its own rotation (the file lays every cut on its side, -90° around X,
    // so they line up in a horizontal row for the export) — apply THAT orientation to the
    // geometry itself before centering/scaling, or the gem shows in the wrong, unintended
    // pose (this was visibly wrong on the first load: flat oversized panels, not a standing
    // faceted stone). node.updateMatrix() bakes position+rotation+scale into one matrix;
    // we only want the rotation, so re-derive a rotation-only matrix from the node's quaternion.
    node.updateMatrix();
    const rotOnly = new THREE.Matrix4().makeRotationFromQuaternion(node.quaternion);
    geo.applyMatrix4(rotOnly);
    const { size } = centerAndScaleGeometry(geo, 1.9);
    coreMesh.geometry.dispose();
    coreMesh.geometry = geo;
    rebuildGoldFiligree(geo, 14, 1.012);   // lower angle threshold — real gem has many small facets

    // Emboss sits just proud of the real front-most facet, wherever that ends up.
    emb.position.set(0, 0, geo.boundingBox.max.z + 0.02);

    // Shards reuse a small clone of the SAME real gem, so debris matches the hero stone.
    // Same rotation fix as the hero geometry above (node's baked -90° X orientation).
    const shardGeo2 = node.geometry.clone();
    shardGeo2.applyMatrix4(rotOnly);
    centerAndScaleGeometry(shardGeo2, 0.16);
    shards.geometry.dispose();
    shards.geometry = shardGeo2;
  },
  undefined,
  (err) => console.warn('[core] gems.gltf failed to load — keeping procedural gem', err)
);

// ══════════════════════════════════════════════════════════════════
// LIVING-LIQUID ORBIT — three ROUND glass tubes (real circular cross-section, so the
// Fresnel/specular wrap AROUND a body, never a flat strip) whose radius is a 1D-metaball
// bead field travelling along the arc: it BULGES where beads pile, NECKS to a thread in the
// troughs, and an erosion alpha-mask BREAKS the stream into blobs that later RECONNECT —
// mercury / water-in-zero-g, not a ribbon. A curl-noise field ripples the whole spine. One
// InstancedMesh of refractive glass DROPLETS sheds outward from the beads and re-merges.
// Refraction is procedural env (LINEAR, no extra pass, gem stays the only transmissive mesh);
// the volumetric green is grafted from the SDF candidate — thin necks glow bright emerald,
// fat bulges go deep teal. Lives on coreScene (NOT coreGroup) → slides for the reveal but is
// mathematically INDEPENDENT of the crystal's spin. Outputs LINEAR (OutputPass tonemaps).
// ══════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════
// LIVING-LIQUID ORBIT — RAYMARCHED METABALL FLUID (real green water, NOT tubes)
// A single bounding-box mesh sphere-traces a smooth-union SDF of 3 elliptical fluid streams
// + shed droplet-spheres. The polynomial smooth-min fillets ARE surface tension: the streams
// bulge, neck, pinch, MERGE and split like real liquid — impossible with swept-tube geometry
// (which is why the old version read as ribbons). Screen-space refraction (uScene) makes it
// genuinely SEE-THROUGH green water; gl_FragDepth lets the opaque gem occlude it correctly.
// GLSL3, LINEAR out, tier-capped march steps. Lives on coreScene → free of the gem's spin.
// ══════════════════════════════════════════════════════════════════
const LIQUID_VS = `
out vec3 vWorld;
void main(){ vec4 wp = modelMatrix * vec4(position, 1.0); vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp; }`;
const LIQUID_FS = `
precision highp float;
uniform float uTime, uIntensity;
uniform int   uSteps;
uniform float uCoreR, uTouchStr, uCalm, uBreath, uRippleT;   // uCalm dims under captions; uBreath = idle pulse
uniform vec3  uCamPos, uCenter, uBoxHalf, uKeyDir, uTouch, uRipple;  // uTouch/uRipple = cursor/click point (local)
uniform mat4  uViewProj;                 // projectionMatrix is NOT injected into the fragment shader
uniform samplerCube uEnvCube;            // real rendered studio env (chrome reflects THIS)
in  vec3 vWorld;
out vec4 fragColor;
float smin(float a,float b,float k){ float h=clamp(0.5+0.5*(b-a)/k,0.0,1.0); return mix(b,a,h)-k*h*(1.0-h); }
// CENTRAL CHURNING LIQUID-METAL CORE: a sphere whose surface lumps rise, merge and shed,
// plus a few satellites that separate and return. smin() are the surface-tension welds — so
// it flows and morphs like mercury and never obviously loops.
float map(vec3 p){
  float R = uCoreR * (1.0 + 0.045*uBreath);             // C10 breathing: gentle expand/contract
  float d = length(p) - R;                              // base core
  for(int i=0;i<5;i++){ float fi=float(i);
    float a=uTime*(0.18+0.07*fi)+fi*1.7;                // B7 slower, heavier churn (viscous)
    float b=uTime*(0.15+0.06*fi)+fi*2.3;
    vec3 c=vec3(cos(a)*sin(b), cos(b)*0.85, sin(a)*sin(b))*(R*0.92);
    float r=0.46+0.20*sin(uTime*0.6+fi*2.0);            // bigger, slower lumps
    d=smin(d, length(p-c)-r, 0.55); }
  for(int i=0;i<3;i++){ float fi=float(i);
    float orb=uTime*(0.30+0.13*fi)+fi*2.4;              // slower orbits → heavier drips
    float rad=R+0.7+0.55*sin(uTime*0.45+fi*1.9);
    vec3 c=vec3(cos(orb)*rad, sin(orb*1.3+fi)*0.7, sin(orb)*rad);
    d=smin(d, length(p-c)-(0.17+0.07*sin(uTime*0.7+fi)), 0.5); }
  // CURSOR-REACTIVE: the metal reaches toward the cursor (a soft bulge that welds to the core)
  d = smin(d, length(p-uTouch) - uTouchStr*0.55, 0.6);
  // C11 CLICK-RIPPLE: an expanding ring shockwave from the click point, decays with age
  float rr=length(p-uRipple);
  float wave=sin(rr*7.0 - uRippleT*9.0)*exp(-max(rr-uRippleT*1.6,0.0)*3.0)*exp(-uRippleT*2.2);
  d += wave*0.13;
  return d; }
vec3 calcNormal(vec3 p){ const vec2 e=vec2(1.0,-1.0)*0.0015;
  return normalize(e.xyy*map(p+e.xyy)+e.yyx*map(p+e.yyx)+e.yxy*map(p+e.yxy)+e.xxx*map(p+e.xxx)); }
// B5: reflect the REAL rendered studio env (a cube-map of makeStudioEnvScene). Structured
// reflections that move as the surface churns = genuine chrome, not a painted gradient.
vec3 envSample(vec3 d){
  vec3 c = texture(uEnvCube, d).rgb;
  c += exp(-pow(d.y*9.0,2.0))*vec3(0.08,0.16,0.12);     // subtle horizon lift (chrome signature)
  return c; }
void main(){
  vec3 ro=uCamPos-uCenter;
  vec3 rd=normalize(vWorld-uCamPos);
  vec3 invd=1.0/rd;
  vec3 tA=(-uBoxHalf-ro)*invd, tB=(uBoxHalf-ro)*invd;
  vec3 tsm=min(tA,tB), tbg=max(tA,tB);
  float tN=max(max(tsm.x,tsm.y),tsm.z), tF=min(min(tbg.x,tbg.y),tbg.z);
  if(tF<max(tN,0.0)) discard;
  float t=max(tN,0.0); bool hit=false; vec3 hp=ro;
  for(int i=0;i<48;i++){ if(i>=uSteps) break;
    hp=ro+rd*t; float d=map(hp);
    if(d<0.0015){ hit=true; break; }
    t+=d*0.85; if(t>tF) break; }
  if(!hit) discard;
  vec3 N=calcNormal(hp);
  // flowing surface ripple (2 octaves) → churning liquid metal, not a static ball
  float rp = sin(dot(hp,vec3(9.0,7.0,11.0))+uTime*2.0)*0.5 + sin(dot(hp,vec3(-6.0,13.0,5.0))-uTime*1.5)*0.5
           + sin(dot(hp,vec3(19.0,23.0,17.0))+uTime*3.1)*0.22;
  N = normalize(N + rp*0.08*vec3(1.0,0.9,1.0));
  // cheap SDF ambient occlusion → darkens the crevices where lumps meet (real depth)
  float ao=0.0, sca=1.0;
  for(int i=0;i<5;i++){ float h=0.03+0.13*float(i); ao+=(h-map(hp+N*h))*sca; sca*=0.6; }
  ao=clamp(1.0-1.7*ao, 0.0, 1.0);
  vec3 V=-rd;
  float ndv=clamp(dot(N,V),0.0,1.0);
  float fres=mix(0.06,1.0,pow(1.0-ndv,4.5));          // metal: low base, hot mirror at the rim
  // LIQUID METAL: reflect the cube-map env = chrome; emerald tint modulates, whitens at rim.
  vec3 refl=envSample(reflect(-V,N));
  vec3 tint=mix(vec3(0.28,0.85,0.5), vec3(0.85,1.0,0.92), fres);
  vec3 col=refl*tint*1.2*mix(0.5,1.0,ao);             // AO darkens crevices
  vec3 L=normalize(uKeyDir); vec3 H=normalize(L+V);
  float calmK=1.0-0.55*uCalm;                         // A4: calm the bloom-y bits under captions
  col += pow(max(dot(N,H),0.0),210.0)*vec3(1.5)*calmK;// A2: dimmer sharp glint (less bloom flood)
  col += fres*vec3(0.10,0.70,0.36)*0.4*calmK;         // green Fresnel edge glow
  // MOLTEN CORE: hot emerald plasma from the crevices, pulsing with the idle breath + a flare
  // that follows the cursor. Calmed under the centred captions so text stays readable.
  float molten = 0.20 + 0.32*uBreath;
  col += vec3(0.22,1.0,0.5) * (1.0-ao) * molten * 0.5 * (1.0-0.75*uCalm);
  col += vec3(0.4,1.5,0.8) * uTouchStr * exp(-length(hp-uTouch)*1.4) * 0.7 * calmK;  // touch flare
  // IRIDESCENT SHEEN: thin-film oil-slick rainbow, only at the grazing rim (subtle, premium)
  vec3 sheen = 0.5 + 0.5*cos(6.2831*fres*vec3(1.0,0.9,0.8) + vec3(0.0,2.1,4.2));
  col += sheen * pow(fres,2.5) * 0.14;
  col *= (1.0 - 0.42*uCalm);                          // A4: overall dim under the centred captions
  float alpha=clamp(0.90+0.10*fres, 0.0, 1.0);        // opaque metal
  if(alpha<0.004) discard;
  // write true hit depth so it occludes the background + particles correctly
  vec4 clip=uViewProj*vec4(hp+uCenter, 1.0);
  gl_FragDepth=clamp((clip.z/clip.w)*0.5+0.5-5e-5, 0.0, 1.0);
  fragColor=vec4(col, alpha); }`;                     // LINEAR — OutputPass tonemaps
const DROP_VS = `
attribute float aSeed;
varying vec3 vWN,vWP; varying float vSeed;
void main(){
  vSeed=aSeed;
  vec4 world=modelMatrix*instanceMatrix*vec4(position,1.0);          // instanceMatrix: auto USE_INSTANCING
  vWP=world.xyz;
  vWN=normalize(mat3(modelMatrix)*mat3(instanceMatrix)*normal);
  gl_Position=projectionMatrix*viewMatrix*world; }`;
const DROP_FS = `
precision highp float;
uniform float uTime,uIntensity,uQuality;
uniform vec3 uLightDir;
varying vec3 vWN,vWP; varying float vSeed;
vec3 envSample(vec3 d){ float up=clamp(d.y*0.5+0.5,0.0,1.0);
  vec3 c=mix(vec3(0.015,0.04,0.03), vec3(0.06,0.16,0.11), up);
  c+=pow(max(d.y,0.0),3.0)*vec3(0.5,0.8,0.65);
  c+=pow(max(dot(d,normalize(vec3(-0.5,0.35,0.6))),0.0),24.0)*vec3(1.4,1.7,1.55); return c; }
void main(){
  vec3 N=normalize(vWN), V=normalize(cameraPosition-vWP);
  float F=pow(1.0-max(dot(N,V),0.0),4.0);
  // chrome droplets — reflect the same studio env as the core
  vec3 refl=envSample(reflect(-V,N));
  vec3 tint=mix(vec3(0.24,0.74,0.44), vec3(0.8,1.0,0.9), F);
  vec3 col=refl*tint*1.1;
  vec3 H=normalize(V+uLightDir);
  col += pow(max(dot(N,H),0.0),150.0)*vec3(1.8)*uQuality;            // sharp catch-light
  col += F*vec3(0.12,0.8,0.4)*0.4;                                   // green rim
  gl_FragColor=vec4(col, 0.95); }`;

// LIQUID lives on coreScene (NOT coreGroup) → slides for the reveal, never inherits gem spin.
const liquidGroup = new THREE.Group(); coreScene.add(liquidGroup);
const _uLightDir = new THREE.Vector3().copy(keyL.position).normalize();  // static spec direction
const LIQ_TINT = new THREE.Color(0.30, 1.0, 0.55);    // droplet green glass absorption (LINEAR)
const LIQ_EDGE = new THREE.Color(0.10, 0.60, 0.28);   // jade Fresnel edge (LINEAR)
// 3 orbital streams (a, b = ellipse radii; tilt/yaw = plane; sp = orbit speed). The raymarch
// SDF and the droplet emitter both read these, so beads shed from the same streams.
function streamRot(tilt, yaw) {
  return new THREE.Matrix3().setFromMatrix4(
    new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(tilt, yaw, 0)).invert());
}
const STREAM_PARAMS = [
  { a: 3.0, b: 2.5, tilt: 0.5, yaw: 0.2, sp: 0.35, euler: new THREE.Euler(0.5, 0.2, 0) },
  { a: 2.6, b: 3.1, tilt: -0.7, yaw: 1.1, sp: -0.28, euler: new THREE.Euler(-0.7, 1.1, 0) },
  { a: 2.8, b: 2.8, tilt: 0.25, yaw: -0.9, sp: 0.42, euler: new THREE.Euler(0.25, -0.9, 0) },
];
const liquidMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: LIQUID_VS, fragmentShader: LIQUID_FS,
  transparent: true, depthTest: true, depthWrite: false,
  side: THREE.BackSide, blending: THREE.NormalBlending,
  uniforms: {
    uTime: { value: 0 }, uIntensity: { value: 0.85 }, uRefract: { value: 0.09 },
    uInvRes: { value: new THREE.Vector2(1 / innerWidth, 1 / innerHeight) },
    uSteps: { value: 44 },
    uCamPos: { value: new THREE.Vector3() },
    uCenter: { value: new THREE.Vector3() },
    uBoxHalf: { value: new THREE.Vector3(3.5, 3.5, 3.5) },
    uCoreR: { value: 1.6 },
    uKeyDir: { value: _uLightDir.clone() },
    uViewProj: { value: new THREE.Matrix4() },
    uTouch: { value: new THREE.Vector3(0, 0, 1.6) },   // cursor point on the core (local space)
    uTouchStr: { value: 0 },                           // 0 = no touch, eases to 1 while hovering
    uEnvCube: { value: null },                         // real studio env cube-map (set in installCoreEnv)
    uCalm: { value: 0 },                               // 1 = calmed/dimmed under a centred caption
    uBreath: { value: 0 },                             // idle "breathing" pulse 0..1
    uRipple: { value: new THREE.Vector3(0, 0, 1.6) },  // last click point (local)
    uRippleT: { value: 99 },                           // age of the last click ripple (s); big = none
  },
});
// Cursor-reactive plumbing: project the pointer onto the core's surface (local space) and
// ease a bulge toward it. Disabled on coarse pointers / reduced-motion.
const CORE_R = 1.6;
const _touchTarget = new THREE.Vector3(0, 0, CORE_R);
const _touchCur = new THREE.Vector3(0, 0, CORE_R);
let _touchStrTarget = 0;
const _tRay = new THREE.Ray(), _tToC = new THREE.Vector3(), _tPt = new THREE.Vector3();
if (!matchMedia('(pointer:coarse)').matches && !isReducedMotion) {
  addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    // ray from the core camera through the pointer
    _tRay.origin.setFromMatrixPosition(coreCamera.matrixWorld);
    _tPt.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1, 0.5).unproject(coreCamera);
    _tRay.direction.copy(_tPt).sub(_tRay.origin).normalize();
    // closest point on the ray to the core centre, then place the touch on the surface facing it
    _tToC.copy(coreGroup.position).sub(_tRay.origin);
    const tt = Math.max(0, _tToC.dot(_tRay.direction));
    _tPt.copy(_tRay.origin).addScaledVector(_tRay.direction, tt).sub(coreGroup.position);
    if (_tPt.lengthSq() < 1e-4) _tPt.set(0, 0, 1);
    _touchTarget.copy(_tPt).normalize().multiplyScalar(CORE_R * 1.02);
    _touchStrTarget = 1;
  });
  addEventListener('pointerout', () => { _touchStrTarget = 0; });
  addEventListener('blur', () => { _touchStrTarget = 0; });
  // C11 CLICK-RIPPLE: a shockwave radiates from the click point across the metal (drop in mercury)
  addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') return;
    liquidMat.uniforms.uRipple.value.copy(_touchTarget);   // last projected surface point
    liquidMat.uniforms.uRippleT.value = 0;                 // restart the ripple age
    triggerSplash(_touchTarget);                           // premium water-droplet burst
  });
}
const liquidMesh = new THREE.Mesh(new THREE.BoxGeometry(7.0, 7.0, 7.0), liquidMat);
liquidMesh.frustumCulled = false; liquidMesh.renderOrder = 2; liquidGroup.add(liquidMesh);
const _liqCamW = new THREE.Matrix4();   // preallocated (zero per-frame alloc)

// Refractive droplet fleet — 1 draw call, sheds from + re-merges into the same streams.
const LIQ_DROP_N = 30;
const dropGeo = new THREE.IcosahedronGeometry(1, 2);
{ const seeds = new Float32Array(LIQ_DROP_N); for (let i = 0; i < LIQ_DROP_N; i++) seeds[i] = mulberry32(900 + i)();
  dropGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1)); }
const dropUniforms = {
  uTime: { value: 0 }, uIntensity: { value: 0.7 }, uQuality: { value: 1.0 },
  uTint: { value: LIQ_TINT.clone() }, uEdge: { value: LIQ_EDGE.clone() }, uLightDir: { value: _uLightDir.clone() },
  uScene: { value: null }, uInvRes: { value: new THREE.Vector2(1 / innerWidth, 1 / innerHeight) }, uRefract: { value: 0.05 },
};
const dropMat = new THREE.ShaderMaterial({
  uniforms: dropUniforms, vertexShader: DROP_VS, fragmentShader: DROP_FS,
  transparent: true, depthWrite: false, depthTest: true, blending: THREE.NormalBlending,
});
const liquidDroplets = new THREE.InstancedMesh(dropGeo, dropMat, LIQ_DROP_N);
liquidDroplets.frustumCulled = false; liquidDroplets.renderOrder = 3; liquidGroup.add(liquidDroplets);
const _dropData = []; { const rng = mulberry32(555);
  for (let i = 0; i < LIQ_DROP_N; i++) _dropData.push({ s: i % 3, phase: rng(), speed: 0.02 + rng() * 0.03,
    shedPh: rng(), shedSpeed: 0.15 + rng() * 0.25, size: 0.03 + rng() * 0.055, dir: rng() < 0.5 ? -1 : 1 }); }
// alloc-free temps (the proven stepShards pattern)
const _dp = new THREE.Vector3(), _dn = new THREE.Vector3(), _db = new THREE.Vector3(), _da = new THREE.Vector3(),
      _dbp = new THREE.Vector3(), _dq = new THREE.Quaternion(), _dsz = new THREE.Vector3(), _dm = new THREE.Matrix4();
// Sample an analytic ellipse orbit (matches the raymarch stream) → position P, outward normal N.
function _sampleStream(sIdx, u, P, N) {
  const s = STREAM_PARAMS[sIdx];
  const ang = u * 6.2831853;
  const yw = Math.sin(ang * 2 + sIdx) * 0.5;
  _dp.set(Math.cos(ang) * s.a, yw, Math.sin(ang) * s.b).applyEuler(s.euler);
  P.copy(_dp);
  N.set(Math.cos(ang), 0.25, Math.sin(ang)).applyEuler(s.euler).normalize();
}
function stepLiquidDroplets(t) {
  for (let i = 0; i < liquidDroplets.count; i++) {
    const d = _dropData[i];
    _sampleStream(d.s, d.phase + t * d.speed, _dp, _dn);            // orbit along the stream
    const cyc = (d.shedPh + t * d.shedSpeed) % 1.0;
    const out = cyc < 0.2 ? 0.0 : cyc < 0.8 ? (cyc - 0.2) / 0.6 : (1.0 - cyc) / 0.2; // attach → shed → re-merge
    _da.copy(_dn).multiplyScalar(d.dir).normalize();
    _dbp.copy(_dp).addScaledVector(_da, out * 0.6).addScaledVector(_dn, Math.sin(t * 1.3 + i) * 0.03);
    _dq.setFromAxisAngle(_da, t * 0.6 + i); _dsz.setScalar(d.size * (1.0 - 0.4 * out));
    _dm.compose(_dbp, _dq, _dsz); liquidDroplets.setMatrixAt(i, _dm);
  }
  liquidDroplets.instanceMatrix.needsUpdate = true;
}

// ── PREMIUM CLICK SPLASH: a burst of transparent WATER droplets blows outward from the click
//    point, arcs under gravity and settles — the "drop in mercury" made physical. Dormant
//    (scaled to 0) until triggerSplash() fires on pointerdown. GPU-instanced, alloc-free. ──
const SPLASH_VS = `
attribute float aSeed;
varying vec3 vWN, vWP;
void main(){
  vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vWP = world.xyz;
  vWN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * world; }`;
const SPLASH_FS = `
precision highp float;
uniform vec3 uLightDir;
uniform samplerCube uEnvCube;
varying vec3 vWN, vWP;
void main(){
  vec3 N = normalize(vWN), V = normalize(cameraPosition - vWP);
  float F = pow(1.0 - max(dot(N,V),0.0), 3.0);
  // transparent green WATER droplet: env reflection + emerald tint, bright Fresnel rim + glint
  vec3 refl = textureCube(uEnvCube, reflect(-V,N)).rgb;
  vec3 col = refl * mix(vec3(0.20,0.62,0.40), vec3(0.85,1.0,0.92), F);
  vec3 H = normalize(V + uLightDir);
  col += pow(max(dot(N,H),0.0),110.0) * vec3(1.6);              // sharp wet glint
  col += F * vec3(0.14,0.9,0.45) * 0.6;                         // bright green rim
  gl_FragColor = vec4(col, clamp(0.22 + 0.7*F, 0.0, 1.0));      // transparent centre, visible rim = water
}`;
const SPLASH_N = 30;
const splashGeo = new THREE.IcosahedronGeometry(1, 1);
{ const seeds = new Float32Array(SPLASH_N); for (let i = 0; i < SPLASH_N; i++) seeds[i] = mulberry32(1200 + i)();
  splashGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1)); }
const splashUniforms = { uLightDir: { value: _uLightDir.clone() }, uEnvCube: { value: null } };
const splashMat = new THREE.ShaderMaterial({
  uniforms: splashUniforms, vertexShader: SPLASH_VS, fragmentShader: SPLASH_FS,
  transparent: true, depthWrite: false, depthTest: true, blending: THREE.NormalBlending,
});
const splashMesh = new THREE.InstancedMesh(splashGeo, splashMat, SPLASH_N);
splashMesh.frustumCulled = false; splashMesh.renderOrder = 5; liquidGroup.add(splashMesh);
const _splash = []; for (let i = 0; i < SPLASH_N; i++) _splash.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), life: 0, size: 0.05 });
const _spm = new THREE.Matrix4(), _spq = new THREE.Quaternion(), _sps = new THREE.Vector3(), _spDir = new THREE.Vector3();
let _splashActive = false;
{ for (let i = 0; i < SPLASH_N; i++) { _spm.makeScale(1e-4, 1e-4, 1e-4); splashMesh.setMatrixAt(i, _spm); } splashMesh.instanceMatrix.needsUpdate = true; }
function triggerSplash(originLocal) {
  _spDir.copy(originLocal); if (_spDir.lengthSq() < 1e-4) _spDir.set(0, 0, 1); _spDir.normalize();
  for (let i = 0; i < SPLASH_N; i++) {
    const s = _splash[i];
    s.p.copy(originLocal);
    // blow outward along the surface normal + upward, with spread
    s.v.set(_spDir.x + (Math.random() - 0.5) * 1.3,
            Math.abs(_spDir.y) * 0.4 + 0.7 + Math.random() * 0.9,
            _spDir.z + (Math.random() - 0.5) * 1.3).multiplyScalar(1.1 + Math.random() * 1.7);
    s.life = 1.0; s.size = 0.04 + Math.random() * 0.075;
  }
  _splashActive = true;
}
function stepSplash(dt) {
  if (!_splashActive) return;
  let any = false;
  for (let i = 0; i < SPLASH_N; i++) {
    const s = _splash[i];
    if (s.life > 0) {
      any = true;
      s.life -= dt / 1.25;
      s.v.y -= 3.4 * dt;                                     // gravity
      s.p.addScaledVector(s.v, dt);
      const sc = s.size * Math.max(0.0, s.life) * Math.min(1.0, s.life * 4.0);  // pop then shrink
      _sps.setScalar(Math.max(1e-4, sc)); _spm.compose(s.p, _spq, _sps);
    } else { _spm.makeScale(1e-4, 1e-4, 1e-4); }
    splashMesh.setMatrixAt(i, _spm);
  }
  splashMesh.instanceMatrix.needsUpdate = true;
  _splashActive = any;                                        // stop updating once all settled
}

// ── Floating water droplets (Points, additive, sub-threshold so no bloom) ─
function makeDropSprite() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(220,240,255,1)'); g.addColorStop(0.45, 'rgba(150,200,230,0.55)'); g.addColorStop(1, 'rgba(120,180,210,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const DROP_N = 42, dPos = new Float32Array(DROP_N * 3), drops = [];
{
  const rng = mulberry32(303);
  for (let i = 0; i < DROP_N; i++) {
    const x = (rng() * 2 - 1) * 4.2, y = (rng() * 2 - 1) * 3.0, z = (rng() * 2 - 1) * 3.0;
    dPos[i * 3] = x; dPos[i * 3 + 1] = y; dPos[i * 3 + 2] = z;
    drops.push({ x, y, z, vy: 0.15 + rng() * 0.25, sway: rng() * 6.28 });
  }
}
const dGeo = new THREE.BufferGeometry(); dGeo.setAttribute('position', new THREE.BufferAttribute(dPos, 3));
const dMat = new THREE.PointsMaterial({ size: 0.06, map: makeDropSprite(), color: new THREE.Color(0.5, 0.6, 0.7),
  transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true, sizeAttenuation: true });
const dropletsMesh = new THREE.Points(dGeo, dMat); dropletsMesh.frustumCulled = false;
coreGroup.add(dropletsMesh);

// ── Ambient emerald DUST — a deep field of tiny sub-threshold motes that gives the
// scene atmospheric depth (never blooms; LINEAR luma well under 0.78). Static positions
// (no CPU per frame) drifting only via a cheap sine in the vertex... kept as a static
// cloud that rotates slowly with a tiny group spin for parallax. ONE draw call.
const DUST_N = 640, duPos = new Float32Array(DUST_N * 3);
{
  const rng = mulberry32(717);
  for (let i = 0; i < DUST_N; i++) {
    // shell-biased scatter so dust surrounds the gem in depth, denser near it
    const rad = 1.6 + Math.pow(rng(), 0.6) * 4.6, u = rng() * 6.283, v = Math.acos(2 * rng() - 1);
    duPos[i * 3] = Math.sin(v) * Math.cos(u) * rad;
    duPos[i * 3 + 1] = Math.cos(v) * rad * 0.8;
    duPos[i * 3 + 2] = Math.sin(v) * Math.sin(u) * rad;
  }
}
const duGeo = new THREE.BufferGeometry(); duGeo.setAttribute('position', new THREE.BufferAttribute(duPos, 3));
const dustMesh = new THREE.Points(duGeo, new THREE.PointsMaterial({
  size: 0.03, map: makeDropSprite(), color: new THREE.Color(0.06, 0.22, 0.12),   // dim emerald, never blooms
  transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true, sizeAttenuation: true,
}));
dustMesh.frustumCulled = false;
coreGroup.add(dustMesh);
function stepDroplets(now) {
  for (let i = 0; i < DROP_N; i++) {
    const d = drops[i];
    d.y += d.vy * 0.008; if (d.y > 3.2) d.y = -3.2;
    dPos[i * 3] = d.x + Math.sin(now * 0.0003 + d.sway) * 0.25;
    dPos[i * 3 + 1] = d.y;
    dPos[i * 3 + 2] = d.z;
  }
  dGeo.attributes.position.needsUpdate = true;
}

// ── Faint wet-floor pool (additive gradient disc — NOT a Reflector) ─
function makeFloorTex() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const x = c.getContext('2d'), g = x.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, 'rgba(70,206,126,0.5)'); g.addColorStop(0.5, 'rgba(30,120,72,0.17)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g; x.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 14),
  new THREE.MeshBasicMaterial({ map: makeFloorTex(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.42 }));
floor.rotation.x = -Math.PI / 2; floor.position.y = -2.7;
coreScene.add(floor);

// One combined per-frame FX step, called from stepCore(). intensity 0..1 = scroll charge.
// t = seconds, dt = frame delta (clamped) — both computed once per core frame in stepCore.
function stepCoreFX(now, dt, t, intensity) {
  stepShards(now);
  stepDroplets(now);
  const inten = 0.30 + 0.35 * intensity;                 // scroll charge → liquid volume
  liquidGroup.position.x = coreGroup.position.x;         // slide for the reveal (scroll-pure)
  liquidGroup.position.y = coreGroup.position.y * 0.5;   // subtle shared bob
  { const lu = liquidMat.uniforms;                       // drive the raymarched fluid
    lu.uTime.value = t; lu.uIntensity.value = 0.55 + 0.45 * intensity;
    lu.uCamPos.value.copy(coreCamera.position);
    lu.uCenter.value.copy(liquidGroup.position);         // SDF is centred at the group's world pos
    coreCamera.updateMatrixWorld();
    _liqCamW.copy(coreCamera.matrixWorld).invert();      // = viewMatrix
    lu.uViewProj.value.multiplyMatrices(coreCamera.projectionMatrix, _liqCamW);
    // cursor-reactive: ease the bulge point + strength (mercury-smooth follow)
    _touchCur.lerp(_touchTarget, 1 - Math.exp(-dt / 0.09));
    lu.uTouch.value.copy(_touchCur);
    lu.uTouchStr.value += (_touchStrTarget - lu.uTouchStr.value) * (1 - Math.exp(-dt / 0.18));
    // A4: calm/dim the core while a CENTRED caption is showing (intro ~p<0.14, outro ~p>0.86)
    const calmTarget = Math.max(1 - ss(0.06, 0.14, intensity), ss(0.86, 0.95, intensity));
    lu.uCalm.value += (calmTarget - lu.uCalm.value) * (1 - Math.exp(-dt / 0.15));
    // C10: idle "breathing" pulse — suppressed while the user is touching the core
    lu.uBreath.value = (0.5 + 0.5 * Math.sin(t * 0.9)) * (1 - lu.uTouchStr.value);
    // C11: age the click ripple (big age = no active ripple)
    lu.uRippleT.value = Math.min(lu.uRippleT.value + dt, 99); }
  dropUniforms.uTime.value = t; dropUniforms.uIntensity.value = 0.35 + 0.5 * intensity;
  stepLiquidDroplets(t);
  stepSplash(dt);                                          // premium click-splash droplets
  // dynamic reflections: sweep the env slowly across the facets
  coreScene.environmentRotation.y += dt * 0.05;
  const esh = emeraldMat.userData.sh; if (esh) esh.uniforms.uTime.value = t;
  backCard.position.x = coreGroup.position.x;   // backlight tracks the slide (not the spin)
  // B8: molten light spill on the floor — the pool tracks the slide + pulses with the molten beat
  floor.position.x = coreGroup.position.x;
  floor.material.opacity = 0.34 * (0.75 + 0.35 * (0.5 + 0.5 * Math.sin(t * 2.0)));
  if (finishPass) finishPass.uniforms.uTime.value = t;   // animate film grain
}

// PMREM environment for the reflections. Deferred to first render because it
// needs the renderer to exist first. Uses RoomEnvironment (built-in) rather
// than an external HDRI so there's no extra network fetch.
let coreEnvInstalled = false;
// Custom DARK environment (not RoomEnvironment). RoomEnvironment is a brightly-lit studio
// whose light panels washed the emerald pale and reflected as a hard white blob. This builds
// a near-black equirectangular gradient with only a dim cool-green glow near the top — so the
// gem's reflections/IBL are dark and green-tinted, letting the absorptive body read deep and
// the internal heart/veins provide the glow. Still gives a subtle glassy sheen, no white wash.
// Real HDR studio environment: a dark room with EMISSIVE light panels (MeshBasicMaterial
// colors > 1 → true HDR when PMREM-rendered to a half-float target). This is what gives the
// gem + water photoreal reflections/refractions: a big soft top key for crisp top-facet
// highlights, green side accents, a cool back rim, and two small SHARP glints for the wet
// pin-highlights on the crystal edges. Reflections sweep as coreScene.environmentRotation.y
// animates. This replaces the old flat green gradient (the #1 reason it read unreal).
function makeStudioEnvScene() {
  const s = new THREE.Scene();
  const shell = new THREE.Mesh(
    new THREE.SphereGeometry(30, 24, 16),
    new THREE.MeshBasicMaterial({ color: 0x060f0b, side: THREE.BackSide })
  );
  s.add(shell);
  const panel = (w, h, color, intensity, pos) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide })
    );
    m.position.set(pos[0], pos[1], pos[2]); m.lookAt(0, 0, 0); s.add(m);
  };
  panel(18, 11, 0xffffff, 3.4, [0, 16, 7]);      // big soft top key → crisp top-facet highlights
  panel(13, 20, 0x37ff9c, 1.5, [-17, 2, -5]);    // green accent, left-back
  panel(11, 15, 0x27cf85, 1.0, [16, 1, 5]);      // dimmer green accent, right
  panel(15, 9, 0x8effce, 1.2, [0, 4, -17]);      // cool green rim from behind
  panel(2.6, 2.6, 0xffffff, 7.0, [-6, 9, 9]);    // sharp glint 1 (wet pin-highlight)
  panel(1.8, 1.8, 0xdafff1, 5.5, [7.5, 6, 8]);   // sharp glint 2
  return s;
}
function installCoreEnv() {
  if (coreEnvInstalled || !renderer) return;
  const envScene = makeStudioEnvScene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  coreScene.environment = pmrem.fromScene(envScene, 0.035).texture;   // slight blur, keeps glints sharp
  // B5: render the studio scene to a CUBE map so the liquid-metal core reflects a real,
  // structured environment (mirror-quality). Rendered once; the reflection direction changes
  // as the surface churns, so the highlights read as moving mirror reflections.
  const cubeRT = new THREE.WebGLCubeRenderTarget(256, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const cubeCam = new THREE.CubeCamera(0.1, 100, cubeRT);
  cubeCam.position.set(0, 0, 0);
  cubeCam.update(renderer, envScene);
  liquidMat.uniforms.uEnvCube.value = cubeRT.texture;
  splashUniforms.uEnvCube.value = cubeRT.texture;         // splash droplets reflect the same env
  envScene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  pmrem.dispose();
  coreEnvInstalled = true;
}

// POST CHAIN (S7): RenderPass → UnrealBloom(LINEAR HDR) → OutputPass(the ONE ACES+sRGB)
// → FinishPass (display-space, subtle DoF + chromatic aberration + vignette + film grain).
// EffectComposer auto-renders the LAST enabled pass to screen, so OutputPass stops rendering
// to screen once FinishPass is appended. FinishPass applies NO tonemap (would double it).
const FinishShader = {
  uniforms: {
    tDiffuse: { value: null }, tDepth: { value: null },
    uTexel: { value: new THREE.Vector2(1 / innerWidth, 1 / innerHeight) },
    uTime: { value: 0 }, uFocus: { value: 8.5 }, uAperture: { value: 0.05 },
    uCA: { value: 1.1 }, uVignette: { value: 0.24 }, uGrain: { value: 0.025 },
    uNearFar: { value: new THREE.Vector2(0.1, 100) },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse, tDepth; uniform vec2 uTexel, uNearFar;
    uniform float uTime, uFocus, uAperture, uCA, uVignette, uGrain; varying vec2 vUv;
    float lin(float d){ float z=d*2.0-1.0; return (2.0*uNearFar.x*uNearFar.y)/(uNearFar.y+uNearFar.x - z*(uNearFar.y-uNearFar.x)); }
    float luma(vec3 c){ return dot(c, vec3(0.299,0.587,0.114)); }
    void main(){
      vec2 uv=vUv; vec2 c=uv-0.5; float r=length(c);
      float coc=clamp(abs(lin(texture2D(tDepth,uv).x)-uFocus)*uAperture, 0.0, 1.0);
      float br=coc*3.0;
      vec2 ca=c*uCA*(0.5+r);
      vec3 sum=vec3(0.0);
      for(int i=0;i<6;i++){ float a=float(i)*1.0472; vec2 o=vec2(cos(a),sin(a))*uTexel*br;
        sum.r+=texture2D(tDiffuse,uv+o+ca*uTexel).r;
        sum.g+=texture2D(tDiffuse,uv+o).g;
        sum.b+=texture2D(tDiffuse,uv+o-ca*uTexel).b; }
      vec3 blur=sum/6.0;
      vec3 sharp=vec3(texture2D(tDiffuse,uv+ca*uTexel).r, texture2D(tDiffuse,uv).g, texture2D(tDiffuse,uv-ca*uTexel).b);
      vec3 col=mix(sharp, blur, coc);
      // ── WATERY FLOOR REFLECTION: mirror the rendered scene (gem + water + orbit) across a
      //    horizon onto the bottom. Because it mirrors ACTUAL pixels it tracks the orbit's
      //    left/right slide automatically (never stuck in the centre), with a wet ripple that
      //    breaks it up, a green absorptive tint, and a fade toward the bottom. ──
      float horizon = 0.28;
      if (uv.y < horizon) {
        float depth = (horizon - uv.y) / horizon;               // 0 at waterline → 1 at bottom
        // WATER SURFACE WAVES: multi-octave, growing toward the foreground (bottom) so it
        // reads as a real rippling pool, not a static mirror.
        float w = ( sin(uv.x*20.0 + uTime*1.1) * 0.0065
                  + sin(uv.x*45.0 - uTime*1.7) * 0.0030
                  + sin((uv.x+uv.y)*72.0 + uTime*2.4) * 0.0018 ) * (0.35 + depth);
        float reflY = 2.0*horizon - uv.y;                       // mirror across the waterline
        vec2 rUV = clamp(vec2(uv.x + w, reflY + w*1.6), vec2(0.001), vec2(0.999));
        vec3 refl = texture2D(tDiffuse, rUV).rgb * vec3(0.40, 0.72, 0.55);  // green watery tint
        // caustic shimmer — moving bright ripples travelling across the water surface
        float caustic = pow(0.5+0.5*sin(uv.x*55.0 - uTime*2.0 + sin(uv.y*38.0+uTime*1.3)*2.2), 5.0);
        refl += vec3(0.05,0.15,0.10) * caustic * (1.0-depth);
        col += refl * (1.0 - depth*0.8) * 0.62;                 // brightest at the waterline
      }
      col*=mix(1.0, smoothstep(0.85,0.35,r), uVignette);
      // Volumetric top-light shaft (display-space fake): a soft beam from above catching haze,
      // slightly left of centre like the reference. Brightest at the top, narrows horizontally,
      // fades toward the floor. Glows BEHIND the DOM text so it never washes copy.
      float beamX = exp(-pow((uv.x-0.47)*3.2, 2.0));
      float beamY = smoothstep(-0.15, 1.0, uv.y);
      col += vec3(0.05, 0.082, 0.062) * beamX * beamY;
      float g=fract(sin(dot(uv, vec2(12.9898,78.233))+uTime)*43758.5453);
      col+=(g-0.5)*uGrain*smoothstep(0.02,0.25,luma(col));
      gl_FragColor=vec4(col,1.0);
    }`,
};
let coreComposer = null, coreDepthTex = null, finishPass = null;
// Half-res capture of the scene WITHOUT the liquid → the screen-space refraction source the
// water/droplet shaders sample (uScene). Recreated in buildCoreComposer so it tracks size/tier.
let liquidSceneRT = null;
// S8 adaptive perf tier: 0 = full, 1 = reduced (lower DPR + softer DoF), 2 = minimal
// (DPR 1, DoF off, dust hidden). Rebuilding the composer is the clean way to change DPR
// because buildCoreComposer recreates the shared DepthTexture at the matching size.
let perfTier = 0;
function perfPixelRatio() {
  const dpr = Math.min(devicePixelRatio, 2);
  return perfTier === 0 ? dpr : perfTier === 1 ? Math.min(dpr, 1.25) : 1.0;
}
function buildCoreComposer() {
  if (!renderer) return null;
  const dpr = perfPixelRatio();
  const c = new EffectComposer(renderer);
  c.setSize(innerWidth, innerHeight);
  c.setPixelRatio(dpr);
  // Screen-space refraction source: half-res scene capture. gl_FragCoord in the liquid FS
  // ranges over the composer target (innerWidth*dpr) so uInvRes maps it to [0,1]; the RT's
  // own half-res only affects sample sharpness (refraction blurs it anyway).
  const rw = Math.max(2, Math.floor(innerWidth * dpr)), rh = Math.max(2, Math.floor(innerHeight * dpr));
  dropUniforms.uInvRes.value.set(1 / rw, 1 / rh);
  // shared DepthTexture on both ping-pong targets so FinishPass's DoF can read scene depth
  coreDepthTex = new THREE.DepthTexture(Math.floor(innerWidth * dpr), Math.floor(innerHeight * dpr));
  coreDepthTex.type = THREE.UnsignedShortType;
  c.renderTarget1.depthTexture = coreDepthTex;
  c.renderTarget2.depthTexture = coreDepthTex;
  c.addPass(new RenderPass(coreScene, coreCamera));
  // LINEAR HDR bloom — gem body stays sub-0.78 (sharp); only edge highlights, transmitted
  // glow, ribbon heads and HDR motes halo. No uniform green flood.
  // A2: gentler bloom so the core stops washing out the centred caption — lower strength +
  // higher threshold means only the sharpest glints halo, not the whole bright body.
  c.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.32, 0.55, 0.92));
  c.addPass(new OutputPass());   // the ONE and only ACES + sRGB
  finishPass = new ShaderPass(FinishShader);
  finishPass.uniforms.tDepth.value = coreDepthTex;
  finishPass.uniforms.uTexel.value.set(1 / innerWidth, 1 / innerHeight);
  finishPass.uniforms.uAperture.value = perfTier === 0 ? 0.05 : perfTier === 1 ? 0.03 : 0.0;
  c.addPass(finishPass);
  return c;
}
function ensureCoreComposer() {
  if (coreComposer) return coreComposer;
  coreComposer = buildCoreComposer();
  return coreComposer;
}
// Rebuild the composer on resize so the DepthTexture + bloom targets + uTexel track the size.
addEventListener('resize', () => { if (coreComposer) coreComposer = buildCoreComposer(); });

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

// ── CAMERA CHOREOGRAPHY (S6) — the camera is never locked: damped ambient float on
// incommensurate sines + a tiny FOV "breath" + mouse parallax, all exponentially smoothed.
// CRITICAL invariants for the slide-reveal: camera is set BEFORE the mask projection (so
// cx/edges track it), worldHalfW stays on the CONSTANT 45/8.5 (never the animated fov/z) so
// the slide amplitude never pulses, and lookAt never follows the gem's x.
const _camPos = new THREE.Vector3(0, 0.3, 8.5);
const _par = { x: 0, y: 0 }, _parT = { x: 0, y: 0 };
const _coarsePointer = matchMedia('(pointer:coarse)').matches;
if (!_coarsePointer && !isReducedMotion) {
  addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    _parT.x = (e.clientX / innerWidth * 2 - 1) * 0.30;
    _parT.y = -(e.clientY / innerHeight * 2 - 1) * 0.20;
  }, { passive: true });
  addEventListener('blur', () => { _parT.x = 0; _parT.y = 0; });
}
function stepCamera(t, dt) {
  _par.x += (_parT.x - _par.x) * 0.05; _par.y += (_parT.y - _par.y) * 0.05;
  const tx = Math.sin(t * 0.11) * 0.12 + Math.sin(t * 0.19 + 1.7) * 0.06 + _par.x;
  const ty = 0.30 + Math.sin(t * 0.09 + 1.3) * 0.08 + Math.sin(t * 0.16) * 0.04 + _par.y;
  const tz = 8.5 + Math.sin(t * 0.07) * 0.10;
  const k = 1 - Math.exp(-dt / 0.30);
  _camPos.x += (tx - _camPos.x) * k; _camPos.y += (ty - _camPos.y) * k; _camPos.z += (tz - _camPos.z) * k;
  coreCamera.position.copy(_camPos);
  coreCamera.fov = 45 + Math.sin(t * 0.13) * 0.5; coreCamera.updateProjectionMatrix();
  coreCamera.lookAt(0, Math.sin(t * 0.08) * 0.02, 0);   // tiny vertical drift only — never follow gem.x
}

let _lastCoreT = performance.now();
function stepCore() {
  const p = coreProgress();
  const now = performance.now();
  const dt = Math.min(0.05, (now - _lastCoreT) / 1000); _lastCoreT = now;
  const t = now * 0.001;

  // Camera choreography — set BEFORE the mask projection so the reveal edges track it.
  stepCamera(t, dt);

  // Gem slide -1..1 derived PURELY from scroll progress (no eased state var) so a
  // Skip/jump lands on a correct static pose instantly instead of visibly catching up.
  let slide;
  if (p < 0.10) slide = 0;
  else if (p < 0.36) slide = lerp(0, -1, ss(0.10, 0.26, p));
  else if (p < 0.64) slide = lerp(-1, 1, ss(0.36, 0.54, p));
  else if (p < 0.90) slide = lerp(1, -1, ss(0.64, 0.82, p));
  else slide = lerp(-1, 0, ss(0.90, 1, p));
  const worldHalfW = Math.tan(THREE.MathUtils.degToRad(45 / 2)) * 8.5 * coreCamera.aspect;
  coreGroup.position.x = slide * worldHalfW * 0.42;   // scroll-pure (reveal-critical), never eased
  // Weightless ambient gem motion — float + wobble on incommensurate sines + a whisper of
  // parallax counter-rotation. These channels (y + rotation) do NOT move the world-space
  // left/right silhouette probe, so the R=1.9 reveal math is unaffected.
  coreGroup.position.y = Math.sin(t * 0.25) * 0.08 + Math.sin(t * 0.41 + 1.1) * 0.04;
  coreGroup.rotation.x = Math.sin(t * 0.17) * 0.05 + _par.y * 0.05;
  coreGroup.rotation.z = Math.sin(t * 0.13 + 2.0) * 0.04;
  coreGroup.rotation.y += 0.0022;                                        // slow artifact spin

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

  stepCoreFX(now, dt, t, p);   // ribbons, particles, env sweep, backlight tracking (all follow the slide)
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

/* ── S8 adaptive perf tier ──────────────────────────────────────────
   Rolling frame-time monitor sampled ONLY during the (heavy) core phase.
   Sustained slowness steps the tier DOWN (cheaper); sustained headroom
   steps it back UP. Hysteresis + a cooldown after each change prevents
   oscillation, and a change never fires more than once per cooldown. */
const PERF = { buf: new Float32Array(45), n: 0, i: 0, last: 0, cd: 0 };
function setPerfTier(tier) {
  if (tier === perfTier) return;
  perfTier = tier;
  coreComposer = buildCoreComposer();      // rebuild → new DPR + matching DepthTexture + fresh finishPass
  dustMesh.visible = tier < 2;             // drop the 640-point cloud at the lowest tier
  // Liquid quality knobs: raymarch step cap + fewer droplets.
  liquidMat.uniforms.uSteps.value = tier === 0 ? 44 : tier === 1 ? 30 : 20;
  liquidDroplets.count = tier === 0 ? LIQ_DROP_N : tier === 1 ? (LIQ_DROP_N * 0.6 | 0) : (LIQ_DROP_N * 0.3 | 0);
  dropUniforms.uQuality.value = tier === 0 ? 1.0 : tier === 1 ? 0.6 : 0.3;
}
function trackPerf(nowMs) {
  // A hidden/backgrounded tab throttles rAF; those gaps are not a GPU signal, so don't
  // let them degrade quality. Skip while hidden, and clamp any single sample so one stall
  // frame (e.g. the first frame back from a background tab) can't dominate the average.
  if (typeof document !== 'undefined' && document.hidden) { PERF.last = 0; return; }
  if (PERF.last) {
    PERF.buf[PERF.i] = Math.min(nowMs - PERF.last, 100); PERF.i = (PERF.i + 1) % PERF.buf.length;
    PERF.n = Math.min(PERF.n + 1, PERF.buf.length);
  }
  PERF.last = nowMs;
  if (PERF.cd > 0) { PERF.cd--; return; }
  if (PERF.n < PERF.buf.length) return;
  let s = 0; for (let k = 0; k < PERF.n; k++) s += PERF.buf[k];
  const avg = s / PERF.n;                   // ms/frame
  if (avg > 22 && perfTier < 2) { setPerfTier(perfTier + 1); PERF.cd = 90; }
  else if (avg < 13 && perfTier > 0) { setPerfTier(perfTier - 1); PERF.cd = 120; }
}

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
  if (tunnelCine) tunnelCine.classList.toggle('on', inTunnel);
  if (inPost && cineFlash) { cineFlash.style.opacity = '0'; tuLastFlash = 0; }

  if (isReducedMotion) { ensureRenderer(); requestAnimationFrame(frame); return; }
  ensureRenderer();

  if (inTunnel) {
    stepTunnel();
    renderer.render(tunnelScene, tunnelCamera);
    PERF.last = 0;                  // don't let the phase gap register as a slow frame
  } else if (inCore) {
    installCoreEnv();               // one-time, requires renderer to exist
    const composer = ensureCoreComposer();
    stepCore();
    // BRIDGE THE CUT: the tunnel handed off already near-whiteout (tuLastFlash, ~1 at the
    // very end); rather than snapping the flash to 0 the instant the phase flips (which is
    // what read as an abrupt jump-cut before), keep it and fade it out over the first slice
    // of Core scroll — the punch-through whiteout dissolves TO REVEAL the gem, not cuts to it.
    if (cineFlash) {
      const cp = coreProgress();
      tuLastFlash += (Math.max(0, 1 - cp / 0.1) - tuLastFlash) * 0.12;
      cineFlash.style.opacity = tuLastFlash.toFixed(3);
    }
    // (The liquid-metal core REFLECTS the env — no screen-space refraction source needed, so
    //  the extra scene-capture pass the water used is gone. Net perf win + the gem's
    //  transmission pass is also gone now that the gem is hidden.)
    if (composer) composer.render();
    else renderer.render(coreScene, coreCamera);   // fallback if composer failed
    trackPerf(performance.now());   // adaptive tier only measures the heavy core phase
  } else {
    PERF.last = 0;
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
  updateSenses();
  updateReveal();
  updateHCaps();
  updateHonest();
  updateAccess();
}
addEventListener('scroll', updateChapters, { passive: true });
addEventListener('resize', updateChapters);
requestAnimationFrame(updateChapters);

/* ══════════════════════════════════════════════════════════════════
   Waitlist backend — Firestore. Emails are the DOCUMENT ID (lowercased,
   trimmed), not an auto-generated one: resubmitting the same address just
   overwrites its own doc harmlessly, which gives free, exact dedup without
   the client ever needing READ access to the collection (Firestore security
   rules can be create-only — nobody, including this site's own JS, can list
   or scrape the collected emails). See FIREBASE_SETUP.md for project setup
   + the exact security rules to paste.
   ══════════════════════════════════════════════════════════════════ */
const _fbConfigured = FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.apiKey !== 'REPLACE_ME';
let _fsDb = null;
if (_fbConfigured) {
  try { _fsDb = getFirestore(initializeApp(FIREBASE_CONFIG)); }
  catch (e) { console.error('[waitlist] Firebase init failed:', e); }
}

/* ══════════════════════════════════════════════════════════════════
   Early-access flow: activate → form → Firestore write, one border pulse
   ══════════════════════════════════════════════════════════════════ */
(function access() {
  const btn = document.getElementById('activate-btn');
  const form = document.getElementById('access-form');
  const success = document.getElementById('access-success');
  const errorEl = document.getElementById('access-error');
  const overlay = document.getElementById('agent-border-overlay');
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

  function showError(msg) {
    if (!errorEl) return;
    errorEl.textContent = msg;
    errorEl.hidden = false;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = form.querySelector('input');
    const email = input.value.trim().toLowerCase();
    if (!email) return;
    if (errorEl) errorEl.hidden = true;

    if (!_fbConfigured || !_fsDb) {
      // Honest failure — never claim success it didn't earn. If you're seeing this in
      // production, firebase-config.js still has its REPLACE_ME placeholders.
      showError("Waitlist is temporarily unavailable — please try again shortly, or email us directly.");
      return;
    }
    // Firestore doc IDs can't contain '/', can't be '.' or '..', and have a length cap —
    // none of which a normal email should ever hit, but fail closed with a clear message
    // rather than let a malformed edge case hit Firestore's own cryptic error.
    if (email.includes('/') || email === '.' || email === '..' || email.length > 300) {
      showError("That doesn't look like a valid email address.");
      return;
    }

    const joinBtn = form.querySelector('.join-btn');
    if (joinBtn) joinBtn.disabled = true;
    try {
      await setDoc(doc(_fsDb, 'waitlist', email), {
        email,
        source: 'website',
        createdAt: serverTimestamp(),
        userAgent: navigator.userAgent.slice(0, 200),
      });
      form.hidden = true; success.hidden = false;
    } catch (err) {
      console.error('[waitlist] Firestore write failed:', err);
      showError("Couldn't save that — check your connection and try again.");
    } finally {
      if (joinBtn) joinBtn.disabled = false;
    }
  });

  let buf = '';
  addEventListener('keydown', (e) => {
    if (e.key.length !== 1) return;
    buf = (buf + e.key.toLowerCase()).slice(-6);
    if (buf.endsWith('jarvis')) pulseBorder();
  });
})();

/* ══════════════════════════════════════════════════════════════════
   W1 — "THE LIVING CORE" (#what): a canvas-drawn molten core grows its six
   senses as you scroll. Each sense ignites in sequence — a droplet flies from
   the core out to its orbit node, a filament stays connected, the node lights
   up, and the centre read-out cross-fades to that sense. Self-animating (own
   rAF); the scroll only sets each sense's ignition target.
   ══════════════════════════════════════════════════════════════════ */
const senseSection = document.getElementById('what');
const senseArena = document.getElementById('sense-arena');
const senseCanvas = document.getElementById('sense-canvas');
const senseFocusK = document.getElementById('sense-focus-k');
const senseFocusT = document.getElementById('sense-focus-t');
const senseNodes = senseArena ? [...senseArena.querySelectorAll('.sense-node')] : [];
const SENSE_META = [
  { k: 'Voice',   t: 'It talks' },
  { k: 'Vision',  t: 'It watches' },
  { k: 'Agent',   t: 'It acts' },
  { k: 'Proof',   t: 'It verifies' },
  { k: 'Memory',  t: 'It remembers' },
  { k: 'Private', t: 'It stays private' },
];
const senseIgnite = senseNodes.map(() => 0);   // 0..1 current ignition per node
let senseTarget  = senseNodes.map(() => 0);    // scroll-set target
let senseGeom = null;                          // {cx,cy,coreR,nodeR,pos:[{x,y,ang}]}

function layoutSenses() {
  if (!senseArena || !senseCanvas) return;
  const r = senseArena.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  senseCanvas.width = Math.round(r.width * dpr);
  senseCanvas.height = Math.round(r.height * dpr);
  senseCanvas.style.width = r.width + 'px';
  senseCanvas.style.height = r.height + 'px';
  const cx = r.width / 2, cy = r.height / 2;
  // Reserve room for the caption box's OWN half-width so a node's orbit position can
  // never place it past the arena's edge (previously a fixed 158px-wide box on a narrow
  // mobile arena — where the old formula only reserved min(120, width*0.15) — put node
  // centers close enough to the edge that captions bled up to 70px past the viewport,
  // roughly half the box, on real phones). Measured live (offsetWidth), not a hardcoded
  // desktop number, so this stays correct if the box width ever changes at any breakpoint.
  const nodeHalfW = senseNodes[0] ? senseNodes[0].offsetWidth / 2 : 79;
  const rx = Math.max(30, cx - Math.max(nodeHalfW + 10, r.width * 0.05));
  const ry = Math.max(70, cy - 46);
  const coreR = Math.max(30, Math.min(62, r.width * 0.072));
  // Hard clamp as a final safety net: whatever the trig above produces, no node's CENTER
  // may sit closer to either arena edge than its own half-width + a small margin — this
  // makes off-arena bleed structurally impossible regardless of how well rx/cx/box-width
  // agree with each other, rather than relying on getting that formula exactly right.
  const minX = nodeHalfW + 4, maxX = r.width - nodeHalfW - 4;
  const pos = senseNodes.map((_, i) => {
    const ang = (-90 + i * (360 / senseNodes.length)) * Math.PI / 180;
    const x = Math.max(minX, Math.min(maxX, cx + Math.cos(ang) * rx));
    return { x, y: cy + Math.sin(ang) * ry, ang };
  });
  senseNodes.forEach((n, i) => { n.style.transform = `translate(-50%,-50%) translate(${pos[i].x.toFixed(1)}px,${pos[i].y.toFixed(1)}px)`; });
  senseGeom = { cx, cy, coreR, pos, dpr };
}

function updateSenses() {
  if (!senseSection || !senseNodes.length) return;
  const p = pinProgress(senseSection);
  const seg = 0.9 / senseNodes.length;                 // last 10% = all-lit hold
  for (let i = 0; i < senseNodes.length; i++) {
    senseTarget[i] = Math.max(0, Math.min(1, (p - i * seg) / (seg * 0.85)));
  }
  // active = the one currently igniting (last one past 0.04)
  let active = 0;
  for (let i = 0; i < senseTarget.length; i++) if (senseTarget[i] > 0.04) active = i;
  if (senseFocusT && senseFocusT.dataset.i !== String(active)) {
    senseFocusK.textContent = SENSE_META[active].k;
    senseFocusT.textContent = SENSE_META[active].t;
    senseFocusT.dataset.i = String(active);
    senseFocusT.classList.remove('pop'); void senseFocusT.offsetWidth; senseFocusT.classList.add('pop');
  }
}

let _senseT = 0;
function drawSenses(now) {
  requestAnimationFrame(drawSenses);
  if (!senseGeom || !senseCanvas) return;
  const g = senseCanvas.getContext('2d');
  const { cx, cy, coreR, pos, dpr } = senseGeom;
  const t = (_senseT += 0.016);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, senseCanvas.width, senseCanvas.height);

  // ease ignition toward target; light up the DOM node in step
  for (let i = 0; i < senseIgnite.length; i++) {
    senseIgnite[i] += (senseTarget[i] - senseIgnite[i]) * 0.12;
    if (senseNodes[i]) senseNodes[i].style.opacity = (0.25 + 0.75 * senseIgnite[i]).toFixed(3);
  }

  // filaments + travelling droplets (drawn under the core)
  for (let i = 0; i < pos.length; i++) {
    const v = senseIgnite[i]; if (v <= 0.01) continue;
    const p0 = pos[i];
    const ax = cx + (p0.x - cx) * 0.14, ay = cy + (p0.y - cy) * 0.14;   // just outside core
    const reach = Math.min(1, v * 1.15);
    const ex = ax + (p0.x - ax) * reach, ey = ay + (p0.y - ay) * reach;
    const grd = g.createLinearGradient(ax, ay, p0.x, p0.y);
    grd.addColorStop(0, `rgba(52,211,153,${0.05 * v})`);
    grd.addColorStop(1, `rgba(110,231,183,${0.4 * v})`);
    g.strokeStyle = grd; g.lineWidth = 1.4; g.beginPath(); g.moveTo(ax, ay); g.lineTo(ex, ey); g.stroke();
    // travelling droplet on the leading edge while igniting
    if (v < 0.985) {
      const dr = 3.4 + 2 * Math.sin(t * 6 + i);
      g.beginPath(); g.arc(ex, ey, dr, 0, Math.PI * 2);
      g.fillStyle = `rgba(120,240,190,${0.75 * v})`; g.shadowBlur = 14; g.shadowColor = 'rgba(52,211,153,.9)';
      g.fill(); g.shadowBlur = 0;
    } else {
      // settled node halo
      g.beginPath(); g.arc(p0.x, p0.y, 5, 0, Math.PI * 2);
      g.fillStyle = 'rgba(110,231,183,.85)'; g.shadowBlur = 12; g.shadowColor = 'rgba(52,211,153,.8)'; g.fill(); g.shadowBlur = 0;
    }
  }

  // molten core — layered wobbling gradients
  const lit = senseIgnite.reduce((a, b) => a + b, 0) / senseIgnite.length;
  const breathe = 1 + Math.sin(t * 1.4) * 0.04;
  const R = coreR * breathe * (0.9 + lit * 0.18);
  const halo = g.createRadialGradient(cx, cy, 0, cx, cy, R * 3.2);
  halo.addColorStop(0, `rgba(52,211,153,${0.22 + lit * 0.18})`);
  halo.addColorStop(1, 'rgba(52,211,153,0)');
  g.fillStyle = halo; g.beginPath(); g.arc(cx, cy, R * 3.2, 0, Math.PI * 2); g.fill();
  // wobbling body path (reused for glow, clip, rim)
  const corePath = new Path2D();
  for (let a = 0; a <= Math.PI * 2 + 0.1; a += 0.26) {
    const wob = 1 + 0.05 * Math.sin(a * 3 + t * 1.6) + 0.032 * Math.cos(a * 5 - t * 1.3);
    const rr = R * wob, x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
    a === 0 ? corePath.moveTo(x, y) : corePath.lineTo(x, y);
  }
  corePath.closePath();

  // outer bloom of the body itself
  g.save(); g.shadowBlur = 30; g.shadowColor = 'rgba(52,211,153,.65)';
  g.fillStyle = '#0c6b48'; g.fill(corePath); g.restore();

  // ── inner shading, clipped to the gem ──
  g.save();
  g.clip(corePath);
  const box = [cx - R * 2, cy - R * 2, R * 4, R * 4];
  // base: light from upper-left, deep at lower-right → volume
  const body = g.createRadialGradient(cx - R * 0.42, cy - R * 0.46, R * 0.05, cx + R * 0.18, cy + R * 0.24, R * 1.55);
  body.addColorStop(0, '#f3fff9'); body.addColorStop(0.30, '#83f0c0');
  body.addColorStop(0.62, '#22b981'); body.addColorStop(1, '#053a27');
  g.fillStyle = body; g.fillRect(...box);
  // drifting molten depth (a brighter mass moving inside)
  const dx = Math.cos(t * 0.7) * R * 0.2, dy = Math.sin(t * 0.9) * R * 0.16;
  const depth = g.createRadialGradient(cx + dx, cy + dy, 0, cx + dx, cy + dy, R * 0.95);
  depth.addColorStop(0, 'rgba(190,255,225,.5)'); depth.addColorStop(0.5, 'rgba(52,211,153,.12)');
  depth.addColorStop(1, 'rgba(5,58,39,0)');
  g.fillStyle = depth; g.fillRect(...box);
  // faceted refraction — rotating light wedges (screen blend)
  g.globalCompositeOperation = 'screen';
  for (let f = 0; f < 4; f++) {
    const a0 = t * 0.5 + f * Math.PI / 2, ca = Math.cos(a0), sa = Math.sin(a0);
    const streak = g.createLinearGradient(cx - ca * R, cy - sa * R, cx + ca * R, cy + sa * R);
    streak.addColorStop(0, 'rgba(120,240,190,0)');
    streak.addColorStop(0.5, `rgba(205,255,232,${0.09 + 0.05 * Math.sin(t * 2 + f)})`);
    streak.addColorStop(1, 'rgba(120,240,190,0)');
    g.strokeStyle = streak; g.lineWidth = R * 0.17;
    g.beginPath(); g.moveTo(cx - ca * R, cy - sa * R); g.lineTo(cx + ca * R, cy + sa * R); g.stroke();
  }
  // iridescent sheen sweeping across
  const sx = cx - R + (((t * 0.22) % 1.5) - 0.25) * 2 * R;
  const sheen = g.createLinearGradient(sx - R * 0.3, cy, sx + R * 0.3, cy);
  sheen.addColorStop(0, 'rgba(150,220,255,0)'); sheen.addColorStop(0.5, 'rgba(200,255,240,.16)');
  sheen.addColorStop(1, 'rgba(150,220,255,0)');
  g.fillStyle = sheen; g.fillRect(...box);
  g.globalCompositeOperation = 'source-over';
  g.restore();

  // rim light hugging the lower-right edge (environment fill)
  const rim = g.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
  rim.addColorStop(0, 'rgba(230,255,245,0)'); rim.addColorStop(0.62, 'rgba(120,240,190,.08)');
  rim.addColorStop(1, 'rgba(190,255,225,.7)');
  g.lineWidth = R * 0.09; g.strokeStyle = rim; g.stroke(corePath);

  // speculars: soft broad + sharp twinkling hot-spot
  const sp = g.createRadialGradient(cx - R * 0.36, cy - R * 0.4, 0, cx - R * 0.36, cy - R * 0.4, R * 0.44);
  sp.addColorStop(0, 'rgba(255,255,255,.6)'); sp.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = sp; g.beginPath(); g.arc(cx - R * 0.36, cy - R * 0.4, R * 0.44, 0, Math.PI * 2); g.fill();
  const tw = 0.65 + 0.35 * Math.sin(t * 4);
  g.fillStyle = `rgba(255,255,255,${tw.toFixed(2)})`;
  g.beginPath(); g.arc(cx - R * 0.4, cy - R * 0.44, R * 0.12, 0, Math.PI * 2); g.fill();
}

if (senseArena) {
  layoutSenses();
  addEventListener('resize', layoutSenses);
  addEventListener('load', layoutSenses);
  requestAnimationFrame(drawSenses);
}

/* ══════════════════════════════════════════════════════════════════
   S1 — "TYPE-TO-BUILD" (#studio): a real interactive playground. Type an AI
   (or tap a chip); a timed pipeline lights each stage, fills the ring, shows
   derived skills, presses a Certified stamp, and drops a card into the Library.
   Fully client-side — no network, no pre-canned result.
   ══════════════════════════════════════════════════════════════════ */
(function studioBuild() {
  const form = document.getElementById('sb-form');
  const input = document.getElementById('sb-input');
  const chips = document.getElementById('sb-chips');
  const stage = document.getElementById('sb-stage');
  const ringFg = document.getElementById('sb-ring-fg');
  const nameEl = document.getElementById('sb-name');
  const stamp = document.getElementById('sb-stamp');
  const statusEl = document.getElementById('sb-status');
  const skillsEl = document.getElementById('sb-skills');
  const steps = stage ? [...stage.querySelectorAll('.sb-step')] : [];
  const library = document.getElementById('sb-library');
  const libGrid = document.getElementById('sb-lib-grid');
  if (!form || !input) return;

  const RING_LEN = 691;                                   // 2πr, r=110
  if (ringFg) { ringFg.style.strokeDasharray = RING_LEN; ringFg.style.strokeDashoffset = RING_LEN; }

  // Derive a display name + relevant skills from the prompt — feels bespoke, still local.
  function titleFrom(s) {
    s = s.replace(/^(a|an|the)\s+/i, '').replace(/\s+for\s+.*$/i, '').trim();
    const words = s.split(/\s+/).slice(0, 3).map(w => w ? w[0].toUpperCase() + w.slice(1) : w);
    return (words.join(' ') || 'Your AI').slice(0, 26);
  }
  function skillsFrom(s) {
    s = s.toLowerCase();
    const map = [
      [/contract|legal|clause|nda|redline/, ['Clause parsing', 'Risk flags', 'Redline drafting']],
      [/tutor|study|learn|teach|exam|chemistry|math/, ['Curriculum', 'Socratic quizzing', 'Step explanations']],
      [/code|repo|review|bug|pull request|pr\b/, ['Static analysis', 'Diff review', 'Test suggestions']],
      [/write|writer|standup|report|blog|email|copy/, ['Tone matching', 'Outlining', 'Concise drafting']],
      [/travel|trip|plan|itinerary/, ['Itinerary logic', 'Constraint solving', 'Local lookup']],
      [/support|customer|ticket|help ?desk/, ['Intent routing', 'Knowledge recall', 'Empathetic replies']],
    ];
    for (const [re, sk] of map) if (re.test(s)) return sk;
    return ['Task planning', 'Tool use', 'Verified answers'];
  }

  const STAGE_MSG = {
    blueprint: 'Drafting the blueprint — skills, memory, tools, guardrails…',
    skills:    'Wiring the skills it needs…',
    train:     'Training the model on your machine…',
    guard:     'Setting guardrails — what it will and won’t do…',
    certify:   'Certifying — proving it actually works…',
    package:   'Packaging to run fully offline…',
  };

  let token = 0;
  const timers = [];
  const wait = (ms) => new Promise(r => timers.push(setTimeout(r, ms)));

  async function build(promptRaw) {
    const prompt = (promptRaw || '').trim();
    if (!prompt) { input.focus(); return; }
    const my = ++token;
    timers.forEach(clearTimeout); timers.length = 0;

    stage.classList.add('building');
    stamp.classList.remove('on');
    steps.forEach(s => s.classList.remove('on', 'done'));
    skillsEl.innerHTML = ''; skillsEl.classList.remove('on');
    nameEl.textContent = titleFrom(prompt);
    nameEl.classList.remove('on');
    if (ringFg) ringFg.style.strokeDashoffset = RING_LEN;

    const order = ['blueprint', 'skills', 'train', 'guard', 'certify', 'package'];
    const skills = skillsFrom(prompt);

    for (let i = 0; i < order.length; i++) {
      if (my !== token) return;                            // superseded by a newer build
      const k = order[i];
      const step = steps.find(s => s.dataset.k === k);
      if (step) step.classList.add('on');
      statusEl.textContent = STAGE_MSG[k];
      if (ringFg) ringFg.style.strokeDashoffset = (RING_LEN * (1 - (i + 1) / order.length)).toFixed(1);

      if (k === 'skills') {                                // reveal derived skill pills
        skillsEl.classList.add('on');
        skills.forEach((sk, j) => timers.push(setTimeout(() => {
          if (my !== token) return;
          const pill = document.createElement('span'); pill.className = 'sb-pill'; pill.textContent = sk;
          skillsEl.appendChild(pill); requestAnimationFrame(() => pill.classList.add('on'));
        }, 180 * j)));
      }
      if (k === 'certify') { stamp.classList.add('on'); nameEl.classList.add('on'); }

      await wait(k === 'train' ? 1100 : 720);
      if (my !== token) return;
      if (step) { step.classList.remove('on'); step.classList.add('done'); }
    }

    statusEl.textContent = `“${titleFrom(prompt)}” is certified and saved to your Library.`;
    addToLibrary(titleFrom(prompt), skills[0]);
    stage.classList.remove('building');
  }

  function addToLibrary(name, tag) {
    if (!library || !libGrid) return;
    library.hidden = false;
    const card = document.createElement('div');
    card.className = 'sb-lib-card';
    card.innerHTML = `<span class="sb-lib-check">✓</span><b>${name}</b><i>${tag}</i>`;
    libGrid.prepend(card);
    requestAnimationFrame(() => card.classList.add('on'));
    while (libGrid.children.length > 6) libGrid.lastElementChild.remove();
  }

  form.addEventListener('submit', (e) => { e.preventDefault(); build(input.value); });
  chips.addEventListener('click', (e) => {
    const b = e.target.closest('.sb-chip'); if (!b) return;
    input.value = b.textContent; build(b.textContent);
  });
})();

/* Stat-band count-up (D4) — animates numeric stats on reveal; robust if the observer never fires. */
(function () {
  const nums = [...document.querySelectorAll('.stat-num[data-to]')];
  if (!nums.length) return;
  const run = (el) => {
    const to = +el.dataset.to, suf = el.dataset.suffix || '', t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / 1100), e = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(to * e) + suf;
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  if (!('IntersectionObserver' in window)) { nums.forEach(run); return; }
  const io = new IntersectionObserver((es) => {
    es.forEach(e => { if (e.isIntersecting) { run(e.target); io.unobserve(e.target); } });
  }, { threshold: 0.5 });
  nums.forEach(n => io.observe(n));
})();
