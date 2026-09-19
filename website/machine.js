import * as THREE from 'three';

const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
const MOBILE = innerWidth < 768 || (navigator.maxTouchPoints || 0) > 0;
const STEPS = MOBILE ? 120 : 240;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const canvas = document.getElementById('machine');
const START = performance.now();
let renderer, scene, cam, mesh, uniforms;
let curP = 0, tgtP = 0, clock = 0;
const mouse = { x: 0, y: 0, tx: 0, ty: 0 };

const FRAG = `
precision highp float;
varying vec2 vUv;
uniform vec2  uRes;
uniform float uTime;
uniform float uProg;
uniform vec2  uMouse;
uniform vec2  uCursor;   // cursor in aspect-corrected clip space; light bends around it
uniform float uIntro;    // 0 -> 1 page-load ignition
uniform float uIntroCam; // 0 -> 1 cinematic fly-in from deep space

const float RS   = 1.0;       // event horizon (Schwarzschild) radius
const float DIN  = 2.4;       // accretion disk inner edge (~ISCO)
const float DOUT = 12.0;      // accretion disk outer edge
const float BETA = 0.48;      // orbital speed / c, for relativistic beaming

float hash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){
  vec2 i=floor(p), f=fract(p);
  float a=hash(i), b=hash(i+vec2(1,0)), c=hash(i+vec2(0,1)), d=hash(i+vec2(1,1));
  vec2 u=f*f*(3.0-2.0*f);
  return mix(a,b,u.x)+(c-a)*u.y*(1.0-u.x)+(d-b)*u.x*u.y;
}
float fbm(vec2 p){ float v=0.0,a=0.5; for(int i=0;i<5;i++){ v+=a*noise(p); p=p*2.02+1.7; a*=0.5; } return v; }

// physically-motivated blackbody-ish ramp: t=0 hottest (blue-white) -> t=1 coolest (deep red)
vec3 temperature(float t){
  t = clamp(t, 0.0, 1.0);
  vec3 hot  = vec3(0.75, 0.86, 1.15);   // blue-white, innermost
  vec3 white= vec3(1.0,  0.97, 0.90);
  vec3 gold = vec3(1.0,  0.62, 0.26);
  vec3 red  = vec3(0.62, 0.16, 0.06);
  vec3 c = mix(hot, white, smoothstep(0.0, 0.18, t));
  c = mix(c, gold, smoothstep(0.15, 0.55, t));
  c = mix(c, red,  smoothstep(0.55, 1.0, t));
  return c;
}

vec3 aces(vec3 x){ return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14), 0.0, 1.0); }

// realistic-ish starfield: sparse, small, mostly white with faint temperature tints
vec3 stars(vec3 dir){
  vec2 uv = vec2(atan(dir.z,dir.x), asin(clamp(dir.y,-1.0,1.0)));
  vec3 c = vec3(0.0);
  for(float l=0.0; l<3.0; l+=1.0){
    float sc = 130.0 + l*190.0;
    vec2 g = uv*sc; vec2 id = floor(g);
    float h = hash(id + l*7.3);
    if(h > 0.986){
      vec2 f = fract(g)-0.5;
      float d = 1.0 - smoothstep(0.0, 0.34, length(f));
      float tw = 0.75 + 0.25*sin(uTime*1.4 + h*60.0);
      float temp = hash(id + 3.1);
      vec3 tint = mix(vec3(1.0,0.86,0.72), vec3(0.82,0.9,1.0), temp);
      tint = mix(vec3(1.0), tint, 0.4);          // keep them mostly white
      c += tint * d * tw * (h-0.986)*46.0;
    }
  }
  // faint milky-way style dust band for depth
  c += temperature(0.4) * 0.015 * pow(fbm(uv*2.5), 3.0);
  return c * 0.85;
}

vec3 diskColor(vec3 hp, float r, vec3 ro){
  float t   = clamp((r-DIN)/(DOUT-DIN), 0.0, 1.0);
  float ang = atan(hp.z, hp.x);
  // Keplerian shear: inner gas orbits much faster
  float kep = uTime * (7.0 / pow(r, 1.5));
  float gas = fbm(vec2(ang*3.0 + kep, r*0.85 - kep*0.15));
  gas = pow(gas, 1.7);
  float streak = 0.55 + 0.45*sin(ang*7.0 + kep*1.3 + r*0.6);           // sheared filaments
  float glint  = pow(max(0.0, sin(ang*22.0 - kep*2.5 + r*1.5)), 40.0); // bright hotspots
  float radial = smoothstep(DIN, DIN+0.5, r) * smoothstep(DOUT, DOUT-3.5, r);
  float bright = pow(1.0 - t, 2.3) * (0.30 + 1.4*gas) * (0.6 + 0.4*streak) * radial;

  vec3 col = temperature(t);

  // relativistic Doppler beaming + blue/red shift (the signature asymmetry)
  vec3 vel  = normalize(vec3(-hp.z, 0.0, hp.x));   // orbital velocity direction
  vec3 view = normalize(ro - hp);
  float mu  = dot(vel, view);
  float dopp = pow(1.0 / (1.0 - BETA*mu), 3.6);     // beaming: approaching side blazes
  vec3 shift = mix(vec3(1.05,0.55,0.4), vec3(0.6,0.82,1.25), clamp(mu*0.5+0.5, 0.0, 1.0));

  // gravitational redshift: dim + redden near the horizon
  float grav = clamp(1.0 - RS/r, 0.0, 1.0);
  vec3 outc = col * shift * bright * dopp * grav * 2.2;
  outc += vec3(1.0, 0.96, 0.9) * glint * (1.0-t) * dopp * grav * 1.7;  // specular glints
  return outc;
}

void main(){
  vec2 p = (vUv*2.0-1.0);
  p.x *= uRes.x/uRes.y;

  float prog = uProg;
  // ORBIT: scroll arcs the camera ~215 degrees around the singularity, so the disk
  // swings across the frame and the lensed ring slides around the shadow.
  float az   = prog * 3.75 + uMouse.x * 0.45;          // azimuth driven by scroll
  float dist = 12.4 - sin(uTime*0.12)*0.35;            // gentle breathing
  float hgt  = 1.5 + sin(prog*3.14159)*1.7 + uMouse.y*0.7;  // rise over the arc, then settle

  // CINEMATIC FLY-IN: on load the camera starts far out in the cosmos at a high,
  // rotated angle and glides to the hero framing (easeOutQuart -> decelerating arrival).
  float ci = 1.0 - pow(1.0 - uIntroCam, 4.0);
  az   = mix(az + 2.9, az, ci);
  dist = mix(70.0, dist, ci);
  hgt  = mix(13.0, hgt, ci);

  vec3 ro = vec3(sin(az)*dist, hgt, cos(az)*dist);
  vec3 ta = vec3(0.0, 0.0, 0.0);

  vec3 f = normalize(ta - ro);
  vec3 rt = normalize(cross(f, vec3(0.0,1.0,0.0)));
  vec3 up = cross(rt, f);
  // HOLEY shifts the whole scene up so the hole sits in the upper-centre of the screen
  const float HOLEY = 0.52;
  // cursor gravitational lens — bends the rays around the pointer like a glass lens
  vec2 cd = p - uCursor;
  float lensW = 0.07 / (dot(cd,cd) + 0.16);
  vec2 pl = p - cd * lensW;
  vec3 dir = normalize(f + (pl.x*rt + (pl.y - HOLEY)*up)*0.8);

  vec3 pos = ro;
  vec3 col = vec3(0.0);
  float minr = 1e9;
  bool hit = false;

  for(int i=0;i<${STEPS};i++){
    float r = length(pos);
    minr = min(minr, r);
    if(r < RS){ hit = true; break; }
    // small steps near the hole for accurate light-bending, larger far away
    float dt = clamp(r*0.055, 0.02, 0.45);
    vec3 g = -pos/(r*r*r) * 1.06;          // gravitational deflection (stronger lensing)
    dir = normalize(dir + g*dt);
    vec3 np = pos + dir*dt;
    if(pos.y*np.y < 0.0){                   // disk plane (y=0) crossing — lensed arcs
      float k = pos.y/(pos.y-np.y);
      vec3 hp = mix(pos, np, k);
      float rr = length(hp.xz);
      if(rr>DIN && rr<DOUT) col += diskColor(hp, rr, ro);
    }
    pos = np;
  }

  if(!hit) col += stars(dir);

  // photon ring: thin brilliant ring hugging the black-hole shadow (~2.6 rs)
  float ring = smoothstep(0.24, 0.0, abs(minr - 2.55));
  col += temperature(0.12) * ring * 3.2;
  // final touch — chromatic dispersion on the ring (red outer, blue inner edge)
  col.r += smoothstep(0.17, 0.0, abs(minr - 2.68)) * 0.55;
  col.b += smoothstep(0.17, 0.0, abs(minr - 2.44)) * 0.65;
  // secondary (inner) photon ring — light that orbited once more, cooler/bluer
  float ring2 = smoothstep(0.10, 0.0, abs(minr - 2.03));
  col += vec3(0.82, 0.88, 1.15) * ring2 * 1.5;

  // soft warm bloom-glow around the shadow (cheap, in-shader)
  vec2 pc = vec2(p.x, p.y - HOLEY);
  col += temperature(0.35) * exp(-length(pc)*1.7) * 0.14;

  col *= 1.0 - 0.30*dot(p,p)*0.16;          // vignette
  col *= smoothstep(0.0, 1.0, uIntro);       // ignite from black on page load
  col = aces(col * 1.15);                    // filmic tonemap
  col = pow(col, vec3(0.4545));              // gamma
  gl_FragColor = vec4(col, 1.0);
}
`;

const VERT = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy,0.0,1.0); }`;

function init() {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, MOBILE ? 1.0 : 1.6));
  renderer.setSize(innerWidth, innerHeight);

  scene = new THREE.Scene();
  cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  uniforms = {
    uRes:    { value: new THREE.Vector2(innerWidth, innerHeight) },
    uTime:   { value: 0 },
    uProg:   { value: 0 },
    uMouse:  { value: new THREE.Vector2(0, 0) },
    uCursor:   { value: new THREE.Vector2(999, 999) },
    uIntro:    { value: 0 },
    uIntroCam: { value: 0 },
  };
  mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms, depthTest: false, depthWrite: false })
  );
  scene.add(mesh);

  addEventListener('resize', onResize, { passive: true });
  if (!MOBILE) addEventListener('mousemove', (e) => {
    mouse.tx = (e.clientX / innerWidth - 0.5) * 2;
    mouse.ty = -(e.clientY / innerHeight - 0.5) * 2;
    const aspect = innerWidth / innerHeight;
    uniforms.uCursor.value.set((e.clientX / innerWidth * 2 - 1) * aspect, 1 - e.clientY / innerHeight * 2);
  }, { passive: true });
}

function progress() {
  const max = document.documentElement.scrollHeight - innerHeight;
  return max > 0 ? clamp(scrollY / max, 0, 1) : 0;
}

function frame() {
  tgtP = progress();
  curP += (tgtP - curP) * (RM ? 1 : 0.055);
  mouse.x += (mouse.tx - mouse.x) * 0.05;
  mouse.y += (mouse.ty - mouse.y) * 0.05;
  clock += RM ? 0 : 0.016;

  uniforms.uTime.value = clock;
  uniforms.uProg.value = curP;
  uniforms.uMouse.value.set(mouse.x, mouse.y);
  const el = performance.now() - START;
  uniforms.uIntro.value    = RM ? 1 : clamp(el / 900, 0, 1);    // ignite from black (~0.9s)
  uniforms.uIntroCam.value = RM ? 1 : clamp(el / 2600, 0, 1);   // cinematic fly-in (~2.6s)

  renderer.render(scene, cam);
  requestAnimationFrame(frame);
}

function onResize() {
  renderer.setSize(innerWidth, innerHeight);
  uniforms.uRes.value.set(innerWidth, innerHeight);
}

try {
  init();
  frame();
  document.body.classList.add('webgl-on');
} catch (e) {
  console.warn('WebGL init failed, using flat background', e);
  document.body.classList.add('webgl-off');
}
