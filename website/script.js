// ══════════════════════════════════════════════════════════════════
// O-AI — Early Access page — Liquid Glass interactions
// ══════════════════════════════════════════════════════════════════
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

/* ── 1. Cursor orb ─────────────────────────────────────────────── */
const orb = document.getElementById('cursor-orb');
let mouseX = innerWidth / 2, mouseY = innerHeight / 2;
addEventListener('mousemove', (e) => {
  mouseX = e.clientX; mouseY = e.clientY;
  orb.style.transform = `translate(${mouseX}px,${mouseY}px) translate(-50%,-50%)`;
});
document.querySelectorAll('a,button,.tilt-card').forEach((el) => {
  el.addEventListener('mouseenter', () => orb.classList.add('big'));
  el.addEventListener('mouseleave', () => orb.classList.remove('big'));
});

/* ── 2. Particle / neural-field background (plain Canvas2D) ─────── */
(function bgField() {
  const canvas = document.getElementById('bg-canvas');
  const ctx = canvas.getContext('2d');
  let w, h, particles;
  const COUNT = 70, LINK_DIST = 130;

  function resize() {
    w = canvas.width = innerWidth * devicePixelRatio;
    h = canvas.height = innerHeight * devicePixelRatio;
    canvas.style.width = innerWidth + 'px';
    canvas.style.height = innerHeight + 'px';
  }
  function init() {
    particles = Array.from({ length: COUNT }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.25 * devicePixelRatio,
      vy: (Math.random() - 0.5) * 0.25 * devicePixelRatio,
      r: Math.random() * 1.6 + 0.6,
    }));
  }
  function tick() {
    ctx.clearRect(0, 0, w, h);
    const mx = mouseX * devicePixelRatio, my = mouseY * devicePixelRatio;
    for (const p of particles) {
      p.x += p.vx; p.y += p.vy;
      if (p.x < 0 || p.x > w) p.vx *= -1;
      if (p.y < 0 || p.y > h) p.vy *= -1;
      // gentle repel near cursor
      const dx = p.x - mx, dy = p.y - my, d2 = dx * dx + dy * dy;
      if (d2 < 22000) { const f = (22000 - d2) / 22000 * 0.06; p.x += dx * f; p.y += dy * f; }
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(245,200,120,0.55)'; ctx.fill();
    }
    for (let i = 0; i < COUNT; i++) for (let j = i + 1; j < COUNT; j++) {
      const a = particles[i], b = particles[j];
      const dx = a.x - b.x, dy = a.y - b.y, dist = Math.hypot(dx, dy);
      if (dist < LINK_DIST * devicePixelRatio) {
        ctx.strokeStyle = `rgba(245,158,11,${(1 - dist / (LINK_DIST * devicePixelRatio)) * 0.12})`;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
    }
    requestAnimationFrame(tick);
  }
  resize(); init(); tick();
  addEventListener('resize', () => { resize(); init(); });
})();

/* ── 3. 3D liquid-glass dodecahedron logo (Three.js) ─────────────── */
let assembleLogoAgain = () => {};
(function glassLogo() {
  const canvas = document.getElementById('logo-3d');
  const stage = document.querySelector('.hero-glass-stage');
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
  camera.position.set(0, 0, 6.2);

  // Environment lighting for realistic glass transmission — no external HDRI needed
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const key = new THREE.DirectionalLight(0xffedcc, 2.2);
  key.position.set(3, 4, 5); scene.add(key);
  const rim = new THREE.PointLight(0xf59e0b, 3.5, 12);
  rim.position.set(-3, -1, 3); scene.add(rim);

  const geo = new THREE.DodecahedronGeometry(1.55, 0);
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0xfff6e6, metalness: 0, roughness: 0.06, transmission: 1,
    thickness: 1.8, ior: 1.5, clearcoat: 1, clearcoatRoughness: 0.08,
    envMapIntensity: 1.15, attenuationColor: new THREE.Color(0xf59e0b), attenuationDistance: 2.4,
  });
  const core = new THREE.Mesh(geo, glassMat);
  scene.add(core);

  // Faint amber wireframe echo, sits slightly larger, for extra facet definition
  const wireGeo = new THREE.DodecahedronGeometry(1.58, 0);
  const wireMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, wireframe: true, transparent: true, opacity: 0.12 });
  const wire = new THREE.Mesh(wireGeo, wireMat);
  scene.add(wire);

  /* ── Shard-assembly intro: shards fly in and converge, core fades in ── */
  const shardGroup = new THREE.Group();
  scene.add(shardGroup);
  const SHARD_COUNT = 14;
  const shardMat = new THREE.MeshPhysicalMaterial({
    color: 0xffe9b8, transmission: 0.9, roughness: 0.15, thickness: 0.6,
    ior: 1.4, envMapIntensity: 1, transparent: true,
  });
  const shards = [];
  for (let i = 0; i < SHARD_COUNT; i++) {
    const m = new THREE.Mesh(new THREE.IcosahedronGeometry(0.16 + Math.random() * 0.08, 0), shardMat);
    const targetDir = new THREE.Vector3().randomDirection();
    const target = targetDir.clone().multiplyScalar(1.4);
    const start = targetDir.clone().multiplyScalar(7 + Math.random() * 5)
      .add(new THREE.Vector3((Math.random() - 0.5) * 4, (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 4));
    m.position.copy(start);
    m.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
    shardGroup.add(m);
    shards.push({ mesh: m, start, target, delay: i * 40 });
  }
  core.scale.setScalar(0.001);
  wire.scale.setScalar(0.001);

  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
  const easeOutBack = (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };

  function runAssembly() {
    const t0 = performance.now();
    const DUR = 1500;
    shardGroup.visible = true;
    core.scale.setScalar(0.001); wire.scale.setScalar(0.001);
    function step() {
      const now = performance.now() - t0;
      let allDone = true;
      for (const s of shards) {
        const lt = Math.max(0, Math.min(1, (now - s.delay) / (DUR - 200)));
        if (lt < 1) allDone = false;
        const e = easeOutCubic(lt);
        s.mesh.position.lerpVectors(s.start, s.target, e);
        s.mesh.rotation.x += 0.03; s.mesh.rotation.y += 0.04;
        s.mesh.material.opacity = 1 - Math.max(0, (lt - 0.75) / 0.25);
      }
      const coreT = Math.max(0, Math.min(1, (now - DUR * 0.55) / (DUR * 0.5)));
      const ce = easeOutBack(coreT);
      core.scale.setScalar(Math.max(0.001, ce)); wire.scale.setScalar(Math.max(0.001, ce));
      if (now < DUR + 300) requestAnimationFrame(step);
      else { shardGroup.visible = false; core.scale.setScalar(1); wire.scale.setScalar(1); }
    }
    requestAnimationFrame(step);
  }
  assembleLogoAgain = runAssembly;

  function resize() {
    const r = stage.getBoundingClientRect();
    renderer.setSize(r.width, r.height);
    camera.aspect = r.width / r.height; camera.updateProjectionMatrix();
  }
  resize(); addEventListener('resize', resize);

  let targetRotY = 0, targetRotX = 0;
  addEventListener('mousemove', (e) => {
    targetRotY = (e.clientX / innerWidth - 0.5) * 0.6;
    targetRotX = (e.clientY / innerHeight - 0.5) * 0.4;
  });

  // baseSpin accumulates forever (the constant slow rotation); tilt is a bounded, eased
  // offset layered on top each frame — kept SEPARATE so it settles toward the cursor
  // target instead of compounding into the base value indefinitely.
  let baseSpinX = 0, baseSpinY = 0, tiltX = 0, tiltY = 0;
  function animate() {
    baseSpinY += 0.0032; baseSpinX += 0.0011;
    tiltX += (targetRotX * 0.35 - tiltX) * 0.04;
    tiltY += (targetRotY * 0.35 - tiltY) * 0.04;
    core.rotation.set(baseSpinX + tiltX, baseSpinY + tiltY, 0);
    wire.rotation.copy(core.rotation);
    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  }
  requestAnimationFrame(animate);
  setTimeout(runAssembly, 300);
})();

/* ── 4. Liquid SVG-filter distortion on hover ─────────────────────── */
(function liquidHover() {
  const scaleAttr = document.getElementById('liquid-scale');
  let active = null, raf = null;

  function setScale(v) { scaleAttr.setAttribute('scale', v); }

  document.querySelectorAll('.liquid-btn').forEach((el) => {
    el.addEventListener('mouseenter', () => {
      active = el; el.style.filter = 'url(#liquid-distort)';
      let s = 0; const target = 16;
      const grow = () => { s += (target - s) * 0.18; setScale(s); if (Math.abs(target - s) > 0.3 && active === el) raf = requestAnimationFrame(grow); };
      cancelAnimationFrame(raf); grow();
    });
    el.addEventListener('mouseleave', () => {
      if (active !== el) return;
      let s = parseFloat(scaleAttr.getAttribute('scale')) || 0;
      const shrink = () => {
        s += (0 - s) * 0.22; setScale(s);
        if (s > 0.3) raf = requestAnimationFrame(shrink);
        else { setScale(0); el.style.filter = ''; active = null; }
      };
      cancelAnimationFrame(raf); shrink();
    });
  });
})();

/* ── 5. 3D tilt on feature cards ───────────────────────────────────── */
document.querySelectorAll('.tilt-card').forEach((card) => {
  card.addEventListener('mousemove', (e) => {
    const r = card.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    card.style.transform = `perspective(700px) rotateY(${px * 10}deg) rotateX(${-py * 10}deg) translateY(-4px)`;
  });
  card.addEventListener('mouseleave', () => { card.style.transform = ''; });
});

/* ── 6. Blur-reveal on scroll ───────────────────────────────────────── */
const revealObserver = new IntersectionObserver((entries) => {
  for (const en of entries) if (en.isIntersecting) { en.target.classList.add('in-view'); revealObserver.unobserve(en.target); }
}, { threshold: 0.2 });
document.querySelectorAll('.blur-reveal').forEach((el) => revealObserver.observe(el));

/* ── 7. Live fake agent terminal, typed on loop ────────────────────── */
(function terminal() {
  const body = document.getElementById('terminal-body');
  const script = [
    { p: '> ', t: 'open the invoice spreadsheet and total column C', cls: '' },
    { p: '', t: 'reading screen…', cls: 't-dim' },
    { p: '', t: 'found Invoices.xlsx — opening', cls: '' },
    { p: '', t: 'verifying: file actually opened ✓', cls: 't-dim' },
    { p: '', t: 'total: $48,213.06 — done in 4.2s', cls: '' },
  ];
  let li = 0, ci = 0, lines = [];

  function render() {
    body.innerHTML = lines.map((l) => `<div class="t-line" style="animation-delay:0s">` +
      (l.p ? `<span class="t-prompt">${l.p}</span>` : '') + `<span class="${l.cls}">${l.text}</span></div>`).join('');
    body.innerHTML += `<span class="cursor-blink"></span>`;
  }
  function typeStep() {
    if (li >= script.length) { setTimeout(() => { lines = []; li = 0; ci = 0; render(); typeStep(); }, 2200); return; }
    const cur = script[li];
    if (ci === 0) lines.push({ p: cur.p, cls: cur.cls, text: '' });
    ci++;
    lines[lines.length - 1].text = cur.t.slice(0, ci);
    render();
    if (ci >= cur.t.length) { li++; ci = 0; setTimeout(typeStep, cur.p ? 260 : 420); }
    else setTimeout(typeStep, 22 + Math.random() * 30);
  }
  typeStep();
})();

/* ── 8. Waitlist: agent-border activation mechanic ─────────────────── */
(function waitlist() {
  const btn = document.getElementById('activate-btn');
  const form = document.getElementById('waitlist-form');
  const success = document.getElementById('waitlist-success');
  const overlay = document.getElementById('agent-border-overlay');
  const counterEl = document.getElementById('waitlist-counter');

  btn.addEventListener('click', () => {
    overlay.classList.add('on');
    btn.style.transition = 'opacity .3s, transform .3s';
    btn.style.opacity = '0'; btn.style.transform = 'scale(.92)';
    setTimeout(() => {
      btn.hidden = true; form.hidden = false;
      requestAnimationFrame(() => form.querySelector('input').focus());
    }, 550);
    setTimeout(() => overlay.classList.remove('on'), 3200);
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = form.querySelector('input').value.trim();
    if (!email) return;
    // STUB: no backend wired yet. Swap this for a real write (e.g. Firebase, reusing the
    // same project O-AI Phone already uses) before this ships publicly. For now, count is
    // real-but-local (this browser's own submissions) — deliberately NOT seeded with a
    // fake inflated number, since presenting fabricated social proof to visitors is a dark
    // pattern, not a "premium feel".
    let list = [];
    try { list = JSON.parse(localStorage.getItem('oai_waitlist') || '[]'); } catch (_) {}
    if (!list.includes(email)) list.push(email);
    try { localStorage.setItem('oai_waitlist', JSON.stringify(list)); } catch (_) {}

    form.hidden = true; success.hidden = false;
    const target = list.length;
    let n = 0; const dur = 900, t0 = performance.now();
    function tick(t) {
      const p = Math.min(1, (t - t0) / dur);
      n = Math.round(target * (1 - Math.pow(1 - p, 3)));
      counterEl.textContent = n;
      if (p < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
})();

/* ── 9. Easter egg: type "jarvis" ───────────────────────────────────── */
(function easterEgg() {
  let buf = '';
  addEventListener('keydown', (e) => {
    if (e.key.length !== 1) return;
    buf = (buf + e.key.toLowerCase()).slice(-6);
    if (buf.endsWith('jarvis')) {
      document.body.classList.add('jarvis-mode');
      assembleLogoAgain();
      setTimeout(() => document.body.classList.remove('jarvis-mode'), 6000);
    }
  });
})();
