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
if (typeof window !== 'undefined') window.__core = { keyL, rimL, fillL, backL };  // debug handles (back-light-kill test)

// BACKLIGHT CARD — the glow SOURCE the gem transmits. LIT (never emissive). Lives in
// coreScene (NOT coreGroup) so the gem's spin/wobble doesn't swing it out from behind;
// per-frame it tracks only the horizontal slide (backCard.position.x = coreGroup.position.x).
const backCard = new THREE.Mesh(
  new THREE.PlaneGeometry(5, 5),
  new THREE.MeshStandardMaterial({ color: 0x0a1f14, roughness: 1.0, metalness: 0.0 })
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
  attenuationColor: new THREE.Color(0x1f9c5a), attenuationDistance: 0.42,
  roughness: 0.06, metalness: 0.0, clearcoat: 0.45, clearcoatRoughness: 0.06,
  specularIntensity: 1.0, specularColor: 0xffffff, envMapIntensity: 1.25,
  iridescence: 0.12, iridescenceIOR: 1.3, iridescenceThicknessRange: [120, 400],
  dispersion: 2.0,
  emissive: 0x000000, emissiveIntensity: 0.0,
  transparent: false, depthWrite: true, flatShading: true,
});
emeraldMat.onBeforeCompile = (sh) => {
  sh.uniforms.uTime = { value: 0 };
  emeraldMat.userData.sh = sh;
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vObjPos;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjPos = position;');
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>
      varying vec3 vObjPos; uniform float uTime;
      float hashE(vec3 p){return fract(sin(dot(p,vec3(27.1,57.7,113.5)))*43758.5);}
      float vnoiseE(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
        return mix(mix(mix(hashE(i),hashE(i+vec3(1,0,0)),f.x),mix(hashE(i+vec3(0,1,0)),hashE(i+vec3(1,1,0)),f.x),f.y),
                   mix(mix(hashE(i+vec3(0,0,1)),hashE(i+vec3(1,0,1)),f.x),mix(hashE(i+vec3(0,1,1)),hashE(i+vec3(1,1,1)),f.x),f.y),f.z);}
      vec3 triNoiseNormalE(vec3 p){
        float nx=vnoiseE(p*9.0+vec3(uTime*0.02,0.0,0.0));
        float ny=vnoiseE(p*9.0+37.0);
        float nz=vnoiseE(p*9.0+91.0);
        return normalize(vec3(nx-0.5,ny-0.5,nz-0.5));}`)
    .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      float frostE = vnoiseE(vObjPos*4.0);
      roughnessFactor = mix(0.06, 0.22, smoothstep(0.35, 0.75, frostE));`)
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      normal = normalize(normal + 0.05 * triNoiseNormalE(vObjPos));
      float edgeE = smoothstep(0.0, 1.0, length(fwidth(geometryNormal)) * 8.0);
      float rimE  = pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 4.0);
      diffuseColor.rgb += edgeE * rimE * vec3(0.8, 1.0, 0.9) * 0.6;`);
};
const coreMesh = new THREE.Mesh(emeraldGeo, emeraldMat);
coreGroup.add(coreMesh);
if (typeof window !== 'undefined') { window.__core = window.__core || {}; window.__core.emeraldMat = emeraldMat; }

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
coreGroup.add(fleckMesh);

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
coreGroup.add(emb);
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
// LIQUID-GLASS RIBBONS — smooth translucent bands orbiting the gem, with a
// travelling DISSOLVE so parts fade out then reappear (the "disappear a little,
// comes back"). Fresnel glass shader (faint body, lit rims) at MEDIUM volume.
// Outputs LINEAR color — OutputPass tone-maps at the end, so NO in-shader
// tonemapping (that would double-tonemap). Not transmissive → no extra
// transmission passes.
// ══════════════════════════════════════════════════════════════════
const ribbonGroup = new THREE.Group(); coreGroup.add(ribbonGroup);
function ribbonCurve(rx, rz, tilt, yaw, warp, ph) {
  const p = [], M = 7;
  for (let k = 0; k < M; k++) {
    const a = ph + k / M * 6.2832;
    const v = new THREE.Vector3(Math.cos(a) * rx, Math.sin(a * 2 + ph) * warp, Math.sin(a) * rz);
    v.applyEuler(new THREE.Euler(tilt, yaw, 0));
    p.push(v);
  }
  return new THREE.CatmullRomCurve3(p, true, 'catmullrom', 0.5);
}
const RIBBON_VS = `attribute float aU; varying float vU, vFres;
void main(){ vU = aU;
  vec4 wp = modelMatrix * vec4(position,1.0);
  vec3 wn = normalize(mat3(modelMatrix) * normal);
  vec3 V = normalize(cameraPosition - wp.xyz);
  vFres = pow(1.0 - abs(dot(wn, V)), 3.0);
  gl_Position = projectionMatrix * viewMatrix * wp; }`;
const RIBBON_FS = `uniform float uTime,uSpeed,uWaves,uCut,uSoft,uIntensity; uniform vec3 uTint,uEdge;
varying float vU,vFres;
void main(){
  float m = 0.5 + 0.5*sin(vU*6.2831853*uWaves - uTime*uSpeed);
  m *= 0.85 + 0.15*sin(vU*12.566 + uTime*0.7);
  float vis = smoothstep(uCut-uSoft, uCut+uSoft, m);
  float edge = smoothstep(uCut-uSoft-0.12, uCut-uSoft, m) * (1.0 - smoothstep(uCut-uSoft, uCut, m));
  vec3 col = uTint*(0.35+0.9*vFres) + uEdge*vFres*0.6 + uEdge*edge*1.6;
  float a = (0.10 + 0.55*vFres) * vis * uIntensity;
  if (a < 0.002) discard;
  gl_FragColor = vec4(col, a); }`;
function buildRibbon(curve, speed) {
  const SAMP = 220, HW = 0.13;
  const pts = curve.getSpacedPoints(SAMP), fr = curve.computeFrenetFrames(SAMP, true);
  const pos = [], nor = [], aU = [], idx = [];
  for (let i = 0; i <= SAMP; i++) {
    const c = pts[i], b = fr.binormals[i % SAMP], n = fr.normals[i % SAMP], u = i / SAMP;
    pos.push(c.x - b.x * HW, c.y - b.y * HW, c.z - b.z * HW, c.x + b.x * HW, c.y + b.y * HW, c.z + b.z * HW);
    nor.push(n.x, n.y, n.z, n.x, n.y, n.z); aU.push(u, u);
  }
  for (let i = 0; i < SAMP; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aU', new THREE.Float32BufferAttribute(aU, 1));
  g.setIndex(idx);
  const uniforms = {
    uTime: { value: 0 }, uSpeed: { value: speed }, uWaves: { value: 2.0 }, uCut: { value: 0.55 },
    uSoft: { value: 0.14 }, uIntensity: { value: 0.6 },
    uTint: { value: new THREE.Color(0.10, 0.42, 0.24) }, uEdge: { value: new THREE.Color(0.35, 1.05, 0.60) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms, vertexShader: RIBBON_VS, fragmentShader: RIBBON_FS,
    transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide, blending: THREE.NormalBlending,
  });
  const mesh = new THREE.Mesh(g, mat); mesh.frustumCulled = false;
  ribbonGroup.add(mesh);
  return uniforms;
}
const ribbonU = [
  buildRibbon(ribbonCurve(2.7, 3.3, 0.55, 0.2, 0.35, 0.0), 1.4),
  buildRibbon(ribbonCurve(3.2, 2.6, -0.70, 1.1, 0.50, 1.7), -1.1),
  buildRibbon(ribbonCurve(2.9, 2.9, 0.25, -0.9, 0.30, 3.4), 1.7),
];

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
  g.addColorStop(0, 'rgba(60,200,120,0.5)'); g.addColorStop(0.5, 'rgba(30,120,70,0.18)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g; x.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const floor = new THREE.Mesh(new THREE.PlaneGeometry(12, 12),
  new THREE.MeshBasicMaterial({ map: makeFloorTex(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.5 }));
floor.rotation.x = -Math.PI / 2; floor.position.y = -2.7;
coreScene.add(floor);

// One combined per-frame FX step, called from stepCore(). intensity 0..1 = scroll charge.
// t = seconds, dt = frame delta (clamped) — both computed once per core frame in stepCore.
function stepCoreFX(now, dt, t, intensity) {
  stepShards(now);
  stepDroplets(now);
  const inten = 0.55 + 0.45 * intensity;
  for (const u of ribbonU) { u.uTime.value = t; u.uIntensity.value = inten; }
  // dynamic reflections: sweep the env slowly across the facets
  coreScene.environmentRotation.y += dt * 0.05;
  const esh = emeraldMat.userData.sh; if (esh) esh.uniforms.uTime.value = t;
  backCard.position.x = coreGroup.position.x;   // backlight tracks the slide (not the spin)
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
function makeDarkEnvTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0.0, '#1c4630');   // green-grey "sky" — enough to define facets
  g.addColorStop(0.4, '#0c2116');
  g.addColorStop(1.0, '#06100b');   // dark "floor"
  x.fillStyle = g; x.fillRect(0, 0, 512, 256);
  // brighter overhead key so the crystal facets clearly catch a green highlight (still not white)
  const k = x.createRadialGradient(256, 30, 0, 256, 30, 190);
  k.addColorStop(0, 'rgba(150,235,185,0.85)'); k.addColorStop(1, 'rgba(150,235,185,0)');
  x.fillStyle = k; x.fillRect(0, 0, 512, 256);
  const t = new THREE.CanvasTexture(c); t.mapping = THREE.EquirectangularReflectionMapping;
  t.colorSpace = THREE.SRGBColorSpace; return t;
}
function installCoreEnv() {
  if (coreEnvInstalled || !renderer) return;
  const pmrem = new THREE.PMREMGenerator(renderer);
  coreScene.environment = pmrem.fromEquirectangular(makeDarkEnvTexture()).texture;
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

let _lastCoreT = performance.now();
function stepCore() {
  const p = coreProgress();
  const now = performance.now();
  const dt = Math.min(0.05, (now - _lastCoreT) / 1000); _lastCoreT = now;
  const t = now * 0.001;

  // Camera (choreography added in S6; kept fixed here). Set BEFORE the mask projection so
  // the reveal edges always track wherever the camera actually is.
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
