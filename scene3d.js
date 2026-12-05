// 3D home screen: one Three.js particle field behind screens 1 and 2.
//
// Screen 1 (hero): the specimen portrait as ~9000 particles with real depth (brightness
// becomes relief). It tilts toward your cursor and ripples where you point.
// Screen 2 (Flower Bloom): as you scroll, every particle flies to its spot on the bouquet
// (sampled from assets/scene/bouquet.webp), then the particles dissolve into the same bouquet
// drawn by Flower Bloom itself (fibres, glow and sway), in an overlay placed exactly over them.
//
// Layered like the web3d-integration-patterns skill describes:
//   3D layer         Three.js scene, camera and render loop (this file, "Scene" below)
//   Animation layer  GSAP ScrollTrigger timelines that scrub a plain state object
//   UI layer         the HTML on top; GSAP only reveals it
// GSAP never touches Three.js objects directly: it animates `state`, and the render loop
// reads `state` every frame. One owner per property, so nothing fights.
//
// Libraries are vendored in vendor/ (no CDN, no build). ES modules need a web server, so a
// page opened from disk keeps the 2D preview card instead (the "has-3d" class is removed).

import * as THREE from "./vendor/three/three.module.js";

const root = document.documentElement;
const welcome = document.getElementById("welcome");
const canvas = document.getElementById("bg3d");
const home = window.PortraitHome;
const { gsap, ScrollTrigger } = window;
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

function disable3d(why) {
  root.classList.remove("has-3d");
  if (why) console.warn("3D home screen off:", why);
}

// ---------- Small helpers ----------
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const hash = (a, b, c) => { const h = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453; return h - Math.floor(h); };
function rng(seed) {   // mulberry32: deterministic, so the flower is the same every visit
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PORTRAIT_H = 3.2;   // portrait height in world units

// ---------- Geometry: portrait (screen 1) ----------
function portraitPoints(src, isAscii) {
  const cols = isAscii ? 112 : 92, rows = isAscii ? 74 : 101;
  const sw = src.width, sh = src.height, px = src.data;
  const aspect = sw / sh, face = home.face, ramp = home.ramp;
  const out = { n: 0, pos: [], col: [], size: [], tone: [], glyph: [], rows };
  for (let r = 0; r < rows; r++) {
    const sy = Math.min(sh - 1, Math.floor(((r + 0.5) / rows) * sh));
    for (let c = 0; c < cols; c++) {
      const sx = Math.min(sw - 1, Math.floor(((c + 0.5) / cols) * sw));
      const i = (sy * sw + sx) * 4;
      const R = px[i], G = px[i + 1], B = px[i + 2];
      const lum = (0.299 * R + 0.587 * G + 0.114 * B) / 255;
      if (lum < 0.095 && Math.max(R, G, B) - Math.min(R, G, B) < 12) continue;   // plain backdrop

      const nx = (c + 0.5) / cols, ny = (r + 0.5) / rows;
      const edge = smooth(0, 0.08, nx) * smooth(1, 0.92, nx) * smooth(0, 0.08, ny) * smooth(1, 0.94, ny);
      const tone = Math.pow(clamp((lum - 0.05) / 0.92, 0, 1), 0.78);

      // Same colour lift as the 2D specimen, so both read as one portrait.
      const grey = (R + G + B) / 3, sat = 1.12;
      let rr = grey + (R - grey) * sat, gg = grey + (G - grey) * sat, bb = grey + (B - grey) * sat;
      const mm = Math.max(rr, gg, bb, 1);
      const val = Math.min(255, Math.max(Math.max(R, G, B, 1) * 1.28 + 32, 68 + 187 * tone)) * (0.45 + 0.55 * edge);

      // Depth: a soft dome over the head plus brightness, so lit areas come forward.
      const fd = Math.hypot((nx - face.x) / (face.w * 2.1), (ny - face.y) / (face.h * 1.7));
      const dome = Math.sqrt(Math.max(0, 1 - fd * fd));
      const z = (0.55 * dome + 0.32 * (tone - 0.35) + 0.12 * (1 - ny)) * PORTRAIT_H * 0.5;

      const fade = 0.45 + 0.55 * edge;
      out.pos.push((nx - 0.5) * PORTRAIT_H * aspect, -(ny - 0.5) * PORTRAIT_H, z);
      out.col.push(clamp((rr / mm) * val, 0, 255) / 255, clamp((gg / mm) * val, 0, 255) / 255, clamp((bb / mm) * val, 0, 255) / 255);
      out.size.push(
        isAscii ? 1.2 : (0.28 + 0.76 * Math.pow(tone, 0.56)) * fade,              // dark theme
        isAscii ? 1.2 : (0.28 + 0.76 * Math.pow(1 - tone * 0.75, 0.85)) * fade);  // paper theme
      out.tone.push(tone);
      out.glyph.push(isAscii ? clamp(Math.round((0.18 + 0.82 * tone) * (ramp.length - 1)), 1, ramp.length - 1) : -1);
      out.n++;
    }
  }
  return out;
}

// ---------- Geometry: bouquet (screen 2), sampled from a cut-out image ----------
const BOUQUET_SRC = "assets/scene/bouquet.webp";
const BOUQUET_H = 2.9;    // bouquet height in world units
const BOUQUET_Y = 0.15;   // vertical centre of the bouquet

function loadBouquet() {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      try {
        const w = 240, h = Math.round(240 * img.naturalHeight / img.naturalWidth);
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        const x = c.getContext("2d", { willReadFrequently: true });
        x.drawImage(img, 0, 0, w, h);
        resolve({ img, pixels: x.getImageData(0, 0, w, h) });
      } catch (err) { console.warn("Bouquet image unreadable, using the drawn flower:", err); resolve(null); }
    };
    img.onerror = () => { console.warn("Bouquet image missing, using the drawn flower"); resolve(null); };
    img.src = BOUQUET_SRC;
  });
}

// n particles spread evenly over the bouquet's opaque pixels. Colour comes from the image,
// depth from a soft dome over each bloom plus brightness, so lit petals come forward.
function bouquetPoints(n, src) {
  const rand = rng(7);
  const W = src.width, H = src.height, px = src.data;
  const cells = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (px[(y * W + x) * 4 + 3] > 140) cells.push(y * W + x);
  if (cells.length < 50) return null;

  // Brightness blurred over a few pixels: a cheap height map that bulges each bloom.
  const lum = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const a = px[i * 4 + 3] / 255;
    lum[i] = a * (0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]) / 255;
  }
  const blur = new Float32Array(W * H), R = 6;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let acc = 0, cnt = 0;
    for (let dy = -R; dy <= R; dy += 2) for (let dx = -R; dx <= R; dx += 2) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= W || yy >= H) { cnt++; continue; }
      acc += lum[yy * W + xx]; cnt++;
    }
    blur[y * W + x] = acc / cnt;
  }

  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  const scale = BOUQUET_H / H;
  for (let k = 0; k < n; k++) {
    const cell = cells[Math.floor(rand() * cells.length)];
    const cx = cell % W, cy = Math.floor(cell / W);
    const i = cell * 4;
    const R0 = px[i], G0 = px[i + 1], B0 = px[i + 2];
    const l = lum[cell];
    const x = (cx + rand() - 0.5 - W / 2) * scale;
    const y = -(cy + rand() - 0.5 - H / 2) * scale + BOUQUET_Y;
    const ex = (cx / W - 0.5) * 2, ey = (cy / H - 0.5) * 2;
    const dome = Math.sqrt(Math.max(0, 1 - 0.5 * (ex * ex + ey * ey)));
    const z = (0.55 * dome + 0.9 * blur[cell] + 0.25 * l - 0.6) * 0.9 + (rand() - 0.5) * 0.06;
    pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
    // Lift dark petals a little so they still glow against the page, keep the hue.
    const mx = Math.max(R0, G0, B0, 1), lift = Math.min(255, Math.max(mx * 1.25, 120)) / mx;
    col[k * 3] = Math.min(1, R0 * lift / 255);
    col[k * 3 + 1] = Math.min(1, G0 * lift / 255);
    col[k * 3 + 2] = Math.min(1, B0 * lift / 255);
  }
  return { pos, col };
}

// ---------- Geometry: drawn flower (fallback if the bouquet image can't load) ----------
function flowerPoints(n) {
  const rand = rng(7);
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  const mix = (a, b, t) => a + (b - a) * t;
  const mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
  const HEAD_Y = 0.75;
  const DEEP = [0.5, 0.04, 0.22], PINK = [1.0, 0.24, 0.43], TIP = [1.0, 0.8, 0.87];
  const GOLD = [1.0, 0.8, 0.3], ORANGE = [0.92, 0.42, 0.12];
  const GREEN = [0.24, 0.62, 0.32], DARKGREEN = [0.1, 0.34, 0.16];
  const nCenter = Math.round(n * 0.13), nStem = Math.round(n * 0.07), nLeaf = Math.round(n * 0.08);
  const nPetal = n - nCenter - nStem - nLeaf;
  let k = 0;
  const put = (x, y, z, c) => { pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z; col[k * 3] = c[0]; col[k * 3 + 1] = c[1]; col[k * 3 + 2] = c[2]; k++; };

  // Petals: an outer ring of 8 and an inner ring of 6, cupped toward the viewer.
  const layers = [{ count: 8, len: 1.55, cup: 0.32, off: 0, share: 0.6 }, { count: 6, len: 1.05, cup: 0.62, off: Math.PI / 6, share: 0.4 }];
  for (const L of layers) {
    const m = Math.round(nPetal * L.share);
    for (let i = 0; i < m && k < n; i++) {
      const p = Math.floor(rand() * L.count);
      const th = (p / L.count) * Math.PI * 2 + L.off + (rand() - 0.5) * 0.05;
      const u = Math.pow(rand(), 0.8), v = rand() * 2 - 1;
      const width = 0.5 * L.len * Math.sin(Math.PI * Math.pow(u, 0.7));
      const along = 0.16 + u * L.len, side = v * width * 0.5;
      const z = L.cup * Math.pow(u * L.len, 1.6) + 0.1 * v * v * L.len;
      const x = along * Math.cos(th) - side * Math.sin(th);
      const y = along * Math.sin(th) + side * Math.cos(th);
      let c = u < 0.5 ? mix3(DEEP, PINK, u / 0.5) : mix3(PINK, TIP, (u - 0.5) / 0.5);
      if (Math.abs(v) > 0.86) c = mix3(c, TIP, 0.55);   // glowing rims, like the fibres in Flower Bloom
      put(x, y * 0.92 + HEAD_Y, z, c);
    }
  }
  // Centre: a golden dome made with a sunflower spiral, plus a ring of stamens.
  for (let i = 0; i < nCenter && k < n; i++) {
    const t = i / nCenter, r = 0.36 * Math.sqrt(t), a = i * 2.39996;
    const stamen = rand() < 0.18;
    const rr = stamen ? 0.38 + rand() * 0.12 : r;
    const z = stamen ? 0.35 + rand() * 0.15 : 0.32 * Math.sqrt(Math.max(0, 1 - (r / 0.36) ** 2)) + 0.12;
    put(rr * Math.cos(a), rr * Math.sin(a) * 0.92 + HEAD_Y, z, stamen ? GOLD : mix3(ORANGE, GOLD, t));
  }
  // Stem: a gentle S-curve down and out of frame.
  const stem = (t) => [0.14 * Math.sin(t * 2.4), HEAD_Y - 0.25 - t * 4.2, -0.12 - t * 0.3];
  for (let i = 0; i < nStem && k < n; i++) {
    const t = rand(), [x, y, z] = stem(t), a = rand() * Math.PI * 2, r = 0.05 * Math.sqrt(rand());
    put(x + r * Math.cos(a), y, z + r * Math.sin(a), mix3(GREEN, DARKGREEN, t));
  }
  // Two leaves off the stem.
  for (let i = 0; i < nLeaf && k < n; i++) {
    const side = i % 2 ? 1 : -1, base = stem(side > 0 ? 0.42 : 0.6);
    const u = Math.pow(rand(), 0.8), v = rand() * 2 - 1;
    const len = 1.2, width = 0.38 * len * Math.sin(Math.PI * Math.pow(u, 0.65));
    const along = u * len, th = side > 0 ? 0.5 : Math.PI - 0.5;
    const x = along * Math.cos(th), y = along * Math.sin(th) + v * width * 0.5;
    const z = 0.25 * u * u + 0.06 * v * v;
    put(base[0] + x, base[1] + y, base[2] + z, mix3(DARKGREEN, GREEN, u * 0.8 + Math.abs(v) * 0.2));
  }
  while (k < n) put(0, HEAD_Y, 0.2, GOLD);

  // Shuffle so particles cross the screen on their way, instead of sliding in rows.
  const order = new Uint32Array(n).map((_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const P = new Float32Array(n * 3), C = new Float32Array(n * 3);
  const FLOWER_SCALE = 0.74;   // fits the head and leaves beside the copy, and packs petals densely
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) { P[i * 3 + a] = pos[order[i] * 3 + a] * FLOWER_SCALE; C[i * 3 + a] = col[order[i] * 3 + a]; }
  return { pos: P, col: C };
}

// ---------- Shaders ----------
const VERT = /* glsl */ `
  uniform float uMorph, uTime, uRelief, uPixel, uPaper, uFade, uIntro, uAspect, uPointerOn, uDissolve;
  uniform vec2 uPointer;
  attribute vec3 aFlower, aColA, aColB;
  attribute vec2 aSize;
  attribute vec4 aSeed;
  attribute float aTone, aGlyph;
  varying vec3 vColor;
  varying float vAlpha, vGlyph, vMorph;
  void main() {
    float t = clamp(uMorph * 1.5 - aSeed.w * 0.5, 0.0, 1.0);
    t = t * t * (3.0 - 2.0 * t);

    vec3 a = position;
    a.z *= uRelief;
    a.z += sin(uTime * 1.25 + aSeed.x * 6.2832) * 0.012;

    vec3 b = aFlower;
    float sway = (b.y + 2.8) / 3.4;
    b.x += sin(uTime * 0.8 + b.y * 1.2) * 0.05 * sway;
    b.z += sin(uTime * 1.3 + aSeed.y * 6.2832) * 0.025;

    vec3 p = mix(a, b, t);
    p += sin(t * 3.14159) * (aSeed.xyz - vec3(0.5, 0.5, 0.25)) * vec3(3.2, 2.4, 2.6);   // arc in flight
    p += uIntro * (aSeed.xyz - 0.5) * vec3(9.0, 7.0, 8.0);                              // entrance

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vec4 clip = projectionMatrix * mv;

    // Cursor ripple, measured on screen so it lines up with the pointer at any depth.
    vec2 d = (clip.xy / clip.w - uPointer) * vec2(uAspect, 1.0);
    float dist = length(d);
    float f = uPointerOn * (1.0 - t) * smoothstep(0.32, 0.0, dist);
    float wave = sin(dist * 30.0 - uTime * 5.0);
    mv.z += wave * f * 0.14;
    float boost = max(0.0, wave) * f;
    gl_Position = projectionMatrix * mv;

    float size = mix(mix(aSize.x, aSize.y, uPaper), 1.3, t);
    gl_PointSize = max(1.0, uPixel * size * (1.0 + boost * 0.35) / -mv.z);

    float shade = clamp(1.0 - aTone * 0.85, 0.12, 0.82);
    vec3 ink = vec3(shade, max(0.0, shade - 0.024), max(0.0, shade - 0.047));
    vec3 ca = mix(aColA, ink, uPaper);
    vec3 cb = aColB * mix(1.0, 0.82, uPaper);
    vColor = mix(ca, cb, t) + boost * mix(vec3(0.35, 0.22, 0.1), vec3(-0.2), uPaper);
    vAlpha = uFade * (1.0 - uIntro * 0.6) * mix(1.0, 0.78 + 0.22 * sin(uTime * 2.0 + aSeed.z * 30.0), t)
           * (1.0 - uDissolve * smoothstep(0.85, 1.0, t));   // particles hand over to the bouquet image
    vGlyph = aGlyph;
    vMorph = t;
  }`;

const FRAG = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform float uGlyphs;
  varying vec3 vColor;
  varying float vAlpha, vGlyph, vMorph;
  void main() {
    float circle = 1.0 - smoothstep(0.7, 1.0, length(gl_PointCoord - 0.5) * 2.0);
    float a = circle;
    if (vGlyph >= 0.0) {
      float g = texture2D(uAtlas, vec2((vGlyph + gl_PointCoord.x) / uGlyphs, 1.0 - gl_PointCoord.y)).a;
      a = mix(g, circle, vMorph);
    }
    a *= vAlpha;
    if (a < 0.02) discard;
    gl_FragColor = vec4(vColor * a, a);
  }`;

function glyphAtlas() {
  const slot = 32, c = document.createElement("canvas");
  c.width = 512; c.height = slot;
  const x = c.getContext("2d");
  x.fillStyle = "#fff";
  x.font = `bold 26px ${home.font}`;
  x.textAlign = "center";
  x.textBaseline = "middle";
  for (let i = 0; i < home.ramp.length; i++) x.fillText(home.ramp[i], i * slot + slot / 2, slot / 2 + 1);
  const tex = new THREE.CanvasTexture(c);
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

// ---------- 3D layer ----------
function createScene(source, bouquet) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: "high-performance" });
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
  const group = new THREE.Group();
  scene.add(group);

  const uniforms = {
    uMorph: { value: 0 }, uTime: { value: 0 }, uRelief: { value: 1 }, uPixel: { value: 1 },
    uPaper: { value: 0 }, uFade: { value: 1 }, uIntro: { value: 0 }, uAspect: { value: 1 },
    uPointer: { value: new THREE.Vector2(9, 9) }, uPointerOn: { value: 0 }, uDissolve: { value: 0 },
    uAtlas: { value: glyphAtlas() }, uGlyphs: { value: home.ramp.length },
  };
  const material = new THREE.ShaderMaterial({
    uniforms, vertexShader: VERT, fragmentShader: FRAG,
    transparent: true, depthWrite: false, depthTest: false,
    blending: THREE.NormalBlending, premultipliedAlpha: true,
  });
  const points = new THREE.Points(new THREE.BufferGeometry(), material);
  points.frustumCulled = false;
  points.renderOrder = 1;
  group.add(points);

  let builtFor = "", rows = 100;
  function build() {
    const isAscii = home.style === "ascii";
    const P = portraitPoints(source, isAscii), F = (bouquet && bouquetPoints(P.n, bouquet.pixels)) || flowerPoints(P.n);
    const seeds = new Float32Array(P.n * 4);
    for (let i = 0; i < P.n; i++) for (let a = 0; a < 4; a++) seeds[i * 4 + a] = hash(i, a, 11);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(P.pos, 3));
    g.setAttribute("aColA", new THREE.Float32BufferAttribute(P.col, 3));
    g.setAttribute("aSize", new THREE.Float32BufferAttribute(P.size, 2));
    g.setAttribute("aTone", new THREE.Float32BufferAttribute(P.tone, 1));
    g.setAttribute("aGlyph", new THREE.Float32BufferAttribute(P.glyph, 1));
    g.setAttribute("aFlower", new THREE.BufferAttribute(F.pos, 3));
    g.setAttribute("aColB", new THREE.BufferAttribute(F.col, 3));
    g.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 4));
    points.geometry.dispose();
    points.geometry = g;
    rows = P.rows;
    builtFor = home.style;
    resize();
  }

  // Where things sit on screen: right of the copy on wide screens, centred and dimmer on phones.
  const layout = { x: 0, y: 0, scale: 1, dim: 1, flowerY: 0 };
  function resize() {
    const W = window.innerWidth, H = window.innerHeight, dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    const viewH = 2 * 8 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const viewW = viewH * camera.aspect;
    const wide = camera.aspect > 1.1;
    layout.x = wide ? viewW * 0.23 : 0;
    layout.scale = wide ? 1 : clamp(viewW / 3.4, 0.55, 1);
    layout.y = wide ? 0 : viewH * 0.1;
    layout.dim = wide ? 1 : 0.36;
    layout.flowerY = wide ? 0 : viewH * 0.21;
    uniforms.uAspect.value = camera.aspect;
    // Dot spacing on screen, so point sizes match the grid (scaled with the group on phones).
    uniforms.uPixel.value = layout.scale * (PORTRAIT_H / rows) * H * dpr / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  }

  return { renderer, scene, camera, group, uniforms, build, resize, layout, needsBuild: () => builtFor !== home.style };
}

// ---------- Animation layer: GSAP scrubs this state, the render loop reads it ----------
const state = { morph: 0, camY: 0, camZ: 8, turn: 0, fade: 1, intro: reduceMotion ? 0 : 1 };

function createTimelines() {
  gsap.registerPlugin(ScrollTrigger);
  ScrollTrigger.defaults({ scroller: welcome });
  const scrub = reduceMotion ? true : 1.2;   // 1.2s of catch-up makes the scrub feel smooth

  // Screen 1 -> 2: particles fly from the portrait into the flower while the camera rises.
  gsap.timeline({ scrollTrigger: { trigger: "#bloom", start: "top bottom", end: "top 15%", scrub } })
    .to(state, { morph: 1, ease: "none" }, 0)
    .to(state, { camY: 0.6, camZ: 7.6, turn: -0.06, ease: "power1.inOut" }, 0);

  if (reduceMotion) return;
  // UI layer: hero copy drifts up and fades as you leave screen 1; screen 2 copy rises in.
  // fromTo with explicit start values: the CSS entrance animation may still be running when
  // this is set up, and GSAP would otherwise record its half-faded state as the start.
  gsap.fromTo(".hero-copy", { yPercent: 0, opacity: 1 }, { yPercent: -14, opacity: 0, ease: "none", immediateRender: false,
    scrollTrigger: { trigger: "#hero", start: "center 40%", end: "bottom top", scrub: true } });
  gsap.from(".bloom-copy > *", { y: 32, opacity: 0, duration: 0.9, stagger: 0.08, ease: "power3.out",
    scrollTrigger: { trigger: "#bloom", start: "top 60%" } });
  gsap.to(state, { intro: 0, duration: 2.6, ease: "power3.out", delay: 0.15 });
}

// ---------- Fibre bouquet overlay (Flower Bloom in ?embed mode) ----------
// An iframe of flowers/ drawing the same cut-out on a transparent canvas. It is created the
// first time the particles arrive, placed over the bouquet's on-screen footprint every frame,
// and hidden (so its render loop is throttled) whenever the bouquet isn't showing.
function bloomOverlay(bouquet) {
  const aspect = bouquet.img.naturalWidth / bouquet.img.naturalHeight;
  const corners = [-1, 1].flatMap((sx) => [-1, 1].map((sy) =>
    new THREE.Vector3(sx * BOUQUET_H * aspect / 2, BOUQUET_Y + sy * BOUQUET_H / 2, 0.25)));
  const v = new THREE.Vector3();
  let frame = null;
  return {
    update(reveal, S) {
      if (reveal <= 0.001) { if (frame) frame.style.visibility = "hidden"; return; }
      if (!frame) {
        frame = document.createElement("iframe");
        frame.className = "bloom-fibres";
        frame.style.cssText = "position:fixed;z-index:0;border:0;background:transparent;pointer-events:none;visibility:hidden;";
        frame.setAttribute("aria-hidden", "true");
        frame.tabIndex = -1;
        frame.src = "flowers/index.html?embed&transparent&src=" + encodeURIComponent("../" + BOUQUET_SRC);
        canvas.after(frame);
      }
      // Screen rectangle of the bouquet, from its four corners projected through the camera.
      S.group.updateMatrixWorld();
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (const c of corners) {
        v.copy(c).applyMatrix4(S.group.matrixWorld).project(S.camera);
        const px = (v.x + 1) / 2 * window.innerWidth, py = (1 - v.y) / 2 * window.innerHeight;
        x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      }
      // Flower Bloom leaves room around the flower for its fibres; grow the box to match.
      const grow = 1.08, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      const w = (x1 - x0) * grow, h = (y1 - y0) * grow;
      Object.assign(frame.style, {
        left: `${cx - w / 2}px`, top: `${cy - h / 2}px`, width: `${w}px`, height: `${h}px`,
        opacity: String(reveal), visibility: "visible",
      });
    },
  };
}

// ---------- Start ----------
function start(source, bouquet) {
  let S;
  try {
    S = createScene(source, bouquet);
    S.build();
  } catch (err) {
    disable3d(err);
    return;
  }
  createTimelines();

  const pointer = { x: 0, y: 0, sx: 0, sy: 0, on: 0, active: false };
  window.addEventListener("pointermove", (e) => {
    pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.y = -((e.clientY / window.innerHeight) * 2 - 1);
    pointer.active = e.pointerType === "mouse";
  });
  document.addEventListener("pointerleave", () => { pointer.active = false; });
  window.addEventListener("resize", () => { S.resize(); ScrollTrigger.refresh(); });

  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); disable3d("WebGL context lost"); });

  const bloom = bouquet ? bloomOverlay(bouquet) : null;
  const clock = new THREE.Timer();
  let time = 0;
  function render() {
    clock.update();
    const dt = Math.min(clock.getDelta(), 0.05);
    if (!reduceMotion) time += dt;
    if (S.needsBuild()) S.build();

    const k = 1 - Math.exp(-4 * dt);
    pointer.sx += (pointer.x - pointer.sx) * k;
    pointer.sy += (pointer.y - pointer.sy) * k;
    pointer.on += ((pointer.active ? 1 : 0) - pointer.on) * k;

    const L = S.layout, m = state.morph;
    // Hero: the portrait leans toward the cursor. Flower: a slow turn of its own.
    const tiltY = pointer.sx * 0.28 * (1 - m * 0.6);
    const tiltX = -pointer.sy * 0.14 * (1 - m * 0.6);
    S.group.rotation.set(tiltX, state.turn + tiltY + m * Math.sin(time * 0.22) * 0.08, 0);
    S.group.position.set(L.x, L.y + (L.flowerY - L.y) * m, 0);
    S.group.scale.setScalar(L.scale);
    S.camera.position.set(0, state.camY, state.camZ);
    S.camera.lookAt(0, state.camY * 0.45, 0);

    const u = S.uniforms;
    u.uTime.value = time;
    u.uMorph.value = m;
    u.uIntro.value = state.intro;
    u.uFade.value = state.fade * (L.dim + (1 - L.dim) * m * 0.6);
    // Last stretch of the scroll: particles dissolve into the fibre bouquet.
    const reveal = bloom ? smooth(0.82, 1, m) : 0;
    u.uDissolve.value = reveal;
    if (bloom) bloom.update(reveal, S);
    u.uPaper.value = document.body.dataset.theme === "paper" ? 1 : 0;
    u.uPointer.value.set(pointer.sx, pointer.sy);
    u.uPointerOn.value = reduceMotion ? 0 : pointer.on;
    S.renderer.render(S.scene, S.camera);
  }

  // Run only while the home screen is showing; a loaded photo hides it and stops the loop.
  const sync = () => {
    const on = !welcome.hidden && root.classList.contains("has-3d");
    S.renderer.setAnimationLoop(on ? render : null);
    if (on) { clock.update(); ScrollTrigger.refresh(); }
  };
  new MutationObserver(sync).observe(welcome, { attributes: true, attributeFilter: ["hidden"] });
  sync();
}

if (!root.classList.contains("has-3d")) {
  // file:// or no WebGL: the 2D preview card stays.
} else if (!welcome || !canvas || !home || !gsap || !ScrollTrigger) {
  disable3d("missing page parts or GSAP");
} else {
  home.loadSource((source) => loadBouquet().then((bouquet) => start(source, bouquet)));
}
