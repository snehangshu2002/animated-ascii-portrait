/*
 * Animated ASCII Portrait
 * ---------------------
 * Turns a photo into halftone dots or ASCII characters on a <canvas> and brings it
 * to life: a focus-pull reveal, breathing, swaying hair, blinking eyes that follow
 * your cursor, a drifting ASCII backdrop, film grain, cursor spotlight, and click ripples.
 *
 * Plain JavaScript, no libraries, no build step. MIT licensed.
 */
(() => {
  "use strict";

  // ---------- Settings you can tweak ----------
  // Light -> dense. Plain keyboard characters, sorted by how much "ink" they use.
  const RAMP = "  .:-~=+*?!7%8@0";   // a space means "leave this spot black"
  const BG_RAMP = " .,:;~-";           // characters for the drifting backdrop
  const SCRAMBLE = "!<>-_\\/[]{}=+*^?#%@$&01";
  const FONT = "'Courier New', ui-monospace, Menlo, monospace";
  const CHAR_ASPECT = 0.56;            // tighter monospace cell width / height
  const CHAR_SIZE = 8.5;               // character height in px: finer & tighter grid
  const REVEAL_SECONDS = 3.2;          // ASCII decode reveal length
  // Halftone style (press M to switch): the photo as a fine grid of round dots, big where it's
  // bright and tiny where it's dark, like print under a magnifier.
  const DOT_PITCH = 5.5;               // distance between dots in px: tighter spacing
  const MAX_DOTS = 22000;              // cap, so frames stay 60fps smooth
  const ATLAS_SLOT = 24;               // single sprite-atlas slot size in px
  const ATLAS_PAD = 2;                 // transparent margin around each circle to prevent bleed
  const ATLAS_DRAW = ATLAS_SLOT - ATLAS_PAD * 2;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Phones and tablets have no keyboard: every shortcut also has a button (home screen chips and
  // the portrait toolbar), and messages say "tap" and name buttons instead of keys.
  const touch = matchMedia("(hover: none) and (pointer: coarse)").matches;
  const tapWord = touch ? "tap" : "click";

  const canvas = document.getElementById("portrait");
  const ctx = canvas.getContext("2d", { alpha: false });

  let settings = window.PORTRAIT_SETTINGS || {};
  let theme = localStorage.getItem("ascii-theme") || "dark"; // "dark" | "paper"
  let style = localStorage.getItem("ascii-style") === "ascii" ? "ascii" : "dots";   // "dots" | "ascii"
  let cellAspect = CHAR_ASPECT;        // cell width / height: 0.6 for characters, 1 for dots
  let buckets = [];                    // dots grouped by colour, so each colour uses one sprite
  let asciiBuckets = [];               // ASCII cells grouped by quantized (color, fade)

  // Colour grades (press P to cycle). Each maps tone -> colour like a film LUT:
  // shadow / mid / highlight colours, how strongly they replace the photo's own colours (mix),
  // a key light from one side (warm) against a cool fill from the other, and the scene colours.
  const PALETTES = [
    // Natural = the photo's own colours, untouched. The others are optional tints.
    { name: "Natural", mix: 0, shadow: [0, 0, 0], mid: [0, 0, 0], high: [0, 0, 0],
      key: [255, 255, 255], fill: [255, 255, 255], accent: [224, 159, 103], bg: [20, 20, 21], glow: [255, 246, 236] },
    { name: "Aurora", mix: 0.55, shadow: [46, 92, 255], mid: [160, 112, 255], high: [255, 228, 196],
      key: [255, 170, 110], fill: [70, 140, 255], accent: [176, 150, 255], bg: [14, 10, 32], glow: [235, 225, 255] },
    { name: "Ember", mix: 0.7, shadow: [120, 18, 42], mid: [255, 104, 46], high: [255, 236, 180],
      key: [255, 190, 90], fill: [180, 40, 90], accent: [255, 130, 70], bg: [24, 8, 6], glow: [255, 230, 200] },
    { name: "Ice", mix: 0.72, shadow: [24, 56, 140], mid: [80, 178, 255], high: [236, 250, 255],
      key: [200, 245, 255], fill: [60, 90, 220], accent: [110, 200, 255], bg: [4, 14, 26], glow: [220, 245, 255] },
    { name: "Phosphor", mix: 0.88, shadow: [0, 70, 36], mid: [40, 224, 120], high: [210, 255, 220],
      key: [180, 255, 160], fill: [0, 140, 110], accent: [70, 255, 150], bg: [2, 14, 8], glow: [200, 255, 215] },
    { name: "Rose", mix: 0.6, shadow: [90, 30, 120], mid: [255, 100, 170], high: [255, 232, 236],
      key: [255, 200, 170], fill: [150, 80, 255], accent: [255, 120, 190], bg: [22, 6, 20], glow: [255, 230, 240] },
  ];
  let paletteIndex = 0;
  try { paletteIndex = clampIndex(parseInt(localStorage.getItem("ascii-palette-v2") || "0", 10)); } catch (e) { /* storage blocked */ }
  function clampIndex(i) { return Number.isFinite(i) ? ((i % PALETTES.length) + PALETTES.length) % PALETTES.length : 0; }
  const pal = () => (theme === "dark" ? PALETTES[paletteIndex] : PALETTES[0]);
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

  let image = null;
  let cells = [];        // every visible character of the portrait
  let grid = [];         // grid[row][col] -> cell or null
  let eyes = [];
  let cols = 0, rows = 0, cellW = 0, cellH = 0, offsetX = 0, offsetY = 0;
  let stage = { x: 0, y: 0, w: 0, h: 0 };   // the scene area (the whole window)
  let bg = { cols: 0, rows: 0, w: 0, h: 0, cells: [], atlas: null, gw: 0, gh: 0 };
  let backdrop = null;   // [R, G, B] of a plain coloured photo backdrop, if one was found
  let mouseRadius = 180;
  let grain = null;
  let dotAtlas = null;
  let whiteDotSlot = null;
  let bgLayer = null;
  let vigLayer = null;
  let needsStartReset = false;
  let animTime = 0;      // seconds of animation played; advanced by clamped frame deltas
  let lastNow = performance.now();
  let debug = false;

  // Mouse: raw position, a smoothed position that glides after it, and a 0..1
  // "presence" that fades in and out so the effect never pops.
  const mouse = { x: 0, y: 0, sx: 0, sy: 0, active: false, presence: 0 };
  const gaze = { x: 0, y: 0 };
  const ripples = [];
  const dust = Array.from({ length: 72 }, () => ({
    x: Math.random(), y: Math.random(), s: 0.2 + Math.random() * 0.8, p: Math.random() * 6.28,
  }));

  // ---------- Helpers ----------
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const easeOut = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
  const smoother = (x) => { x = clamp(x, 0, 1); return x * x * x * (x * (6 * x - 15) + 10); };   // gentle start and stop
  const hash = (a, b, c = 0) => {
    const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };

  // Build one single GPU texture atlas holding all quantized dot colours (+ glow white).
  function buildDotAtlas(list, glowColor) {
    const total = list.length + 1;
    const colsA = Math.max(1, Math.ceil(Math.sqrt(total)));
    const rowsA = Math.ceil(total / colsA);
    const atlas = document.createElement("canvas");
    atlas.width = colsA * ATLAS_SLOT;
    atlas.height = rowsA * ATLAS_SLOT;
    const actx = atlas.getContext("2d");
    const r = (ATLAS_DRAW / 2) - 0.6;

    const stamp = (idx, color) => {
      const sx = (idx % colsA) * ATLAS_SLOT;
      const sy = ((idx / colsA) | 0) * ATLAS_SLOT;
      actx.fillStyle = color;
      actx.beginPath();
      actx.arc(sx + ATLAS_SLOT / 2, sy + ATLAS_SLOT / 2, r, 0, 6.2832);
      actx.fill();
      return { sx: sx + ATLAS_PAD, sy: sy + ATLAS_PAD };
    };

    for (let i = 0; i < list.length; i++) {
      const pos = stamp(i, list[i].color);
      list[i].sx = pos.sx;
      list[i].sy = pos.sy;
    }
    whiteDotSlot = stamp(list.length, glowColor);
    dotAtlas = atlas;
  }

  // ---------- WebGL dot batcher ----------
  // Each dot is one antialiased point sprite; base dots fill the buffer from the front and glow
  // highlights from the back, so the whole layer is two drawArrays calls and one buffer upload.
  const DOT_FILL = (ATLAS_DRAW / 2 - 0.6) / (ATLAS_DRAW / 2);   // circle size inside the 2D sprite slot
  const WHITE_RGB = [255, 255, 255];
  const BLINK_DARK = [28 / 255, 20 / 255, 16 / 255];
  const BLINK_PAPER = [17 / 255, 17 / 255, 17 / 255];
  const dotGL = (() => {
    const STRIDE = 7;   // x, y, radius, r, g, b, alpha
    const VS = `
      attribute vec3 aGeom;
      attribute vec4 aColor;
      uniform vec4 uXf;    // 2D transform scale (a, d) and translate (e, f) in device pixels
      uniform vec2 uRes;
      varying vec4 vColor;
      varying float vR;
      varying float vSize;
      void main() {
        vec2 p = aGeom.xy * uXf.xy + uXf.zw;
        vR = aGeom.z * uXf.x;
        vSize = 2.0 * vR + 2.0;
        gl_PointSize = vSize;
        vColor = aColor;
        vec2 clip = p / uRes * 2.0 - 1.0;
        gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
      }`;
    const FS = `
      precision mediump float;
      varying vec4 vColor;
      varying float vR;
      varying float vSize;
      void main() {
        float d = length(gl_PointCoord - 0.5) * vSize;
        float a = clamp(vR - d + 0.5, 0.0, 1.0) * vColor.a;
        if (a <= 0.0) discard;
        gl_FragColor = vec4(vColor.rgb * a, a);
      }`;
    let glc = null, gl = null, buf = null, uXf = null, uRes = null, failed = false;
    let data = new Float32Array(0), cap = 0, gpuCap = 0, nBase = 0, nGlow = 0;

    function setup() {
      gl = glc.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
      if (!gl) { failed = true; return; }
      const compile = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src); gl.compileShader(s);
        return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
      };
      const vs = compile(gl.VERTEX_SHADER, VS), fs = compile(gl.FRAGMENT_SHADER, FS);
      const prog = gl.createProgram();
      if (vs && fs) { gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog); }
      const maxPoint = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1];
      if (!vs || !fs || !gl.getProgramParameter(prog, gl.LINK_STATUS) || maxPoint < 32) { gl = null; failed = true; return; }
      gl.useProgram(prog);
      buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      const aGeom = gl.getAttribLocation(prog, "aGeom"), aColor = gl.getAttribLocation(prog, "aColor");
      gl.enableVertexAttribArray(aGeom);
      gl.enableVertexAttribArray(aColor);
      gl.vertexAttribPointer(aGeom, 3, gl.FLOAT, false, STRIDE * 4, 0);
      gl.vertexAttribPointer(aColor, 4, gl.FLOAT, false, STRIDE * 4, 12);
      uXf = gl.getUniformLocation(prog, "uXf");
      uRes = gl.getUniformLocation(prog, "uRes");
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.clearColor(0, 0, 0, 0);
      gpuCap = 0;
    }

    return {
      ready(count) {
        if (failed) return false;
        if (!glc) {
          glc = document.createElement("canvas");
          glc.addEventListener("webglcontextlost", (e) => { e.preventDefault(); gl = null; });
          glc.addEventListener("webglcontextrestored", setup);
          setup();
        }
        if (!gl) return false;
        const need = count * 2 + 64;   // every dot may also emit one glow sprite
        if (need > cap) { cap = need; data = new Float32Array(cap * STRIDE); }
        return true;
      },
      begin() { nBase = 0; nGlow = 0; },
      dot(x, y, r, cr, cg, cb) {
        if (nBase + nGlow >= cap) return;
        const o = nBase++ * STRIDE;
        data[o] = x; data[o + 1] = y; data[o + 2] = r;
        data[o + 3] = cr; data[o + 4] = cg; data[o + 5] = cb; data[o + 6] = 1;
      },
      glow(x, y, r, cr, cg, cb, a) {
        if (nBase + nGlow >= cap) return;
        const o = (cap - ++nGlow) * STRIDE;
        data[o] = x; data[o + 1] = y; data[o + 2] = r;
        data[o + 3] = cr; data[o + 4] = cg; data[o + 5] = cb; data[o + 6] = a;
      },
      // Render the batch under ctx's current transform and paint it onto ctx in one drawImage.
      flush(target, w, h) {
        if (!gl) return;
        if (glc.width !== w || glc.height !== h) { glc.width = w; glc.height = h; }
        gl.viewport(0, 0, w, h);
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (nBase + nGlow > 0) {
          const m = target.getTransform();
          gl.uniform4f(uXf, m.a, m.d, m.e, m.f);
          gl.uniform2f(uRes, w, h);
          if (gpuCap !== cap) { gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW); gpuCap = cap; }
          if (nBase) gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, nBase * STRIDE));
          if (nGlow) gl.bufferSubData(gl.ARRAY_BUFFER, (cap - nGlow) * STRIDE * 4, data.subarray((cap - nGlow) * STRIDE));
          if (nBase) gl.drawArrays(gl.POINTS, 0, nBase);
          if (nGlow) gl.drawArrays(gl.POINTS, cap - nGlow, nGlow);
        }
        target.save();
        target.setTransform(1, 0, 0, 1, 0, 0);
        target.drawImage(glc, 0, 0);
        target.restore();
      },
    };
  })();

  function buildCachedLayers() {
    const W = Math.max(1, stage.w || window.innerWidth);
    const H = Math.max(1, stage.h || window.innerHeight);
    const dark = theme === "dark";
    const P = pal();

    bgLayer = document.createElement("canvas");
    bgLayer.width = W; bgLayer.height = H;
    const bgc = bgLayer.getContext("2d");
    if (dark) {
      const bgGrad = bgc.createRadialGradient(W * 0.5, H * 0.38, 0, W * 0.5, H * 0.45, Math.max(W, H) * 0.75);
      bgGrad.addColorStop(0, rgba(P.bg.map((v) => Math.min(255, Math.round(v * 1.25))), 1));
      bgGrad.addColorStop(0.5, rgba(P.bg.map((v) => Math.round(v * 0.6)), 1));
      bgGrad.addColorStop(1, "#09090a");
      bgc.fillStyle = bgGrad;
    } else {
      bgc.fillStyle = "#f7f4ee";
    }
    bgc.fillRect(0, 0, W, H);

    vigLayer = document.createElement("canvas");
    vigLayer.width = W; vigLayer.height = H;
    const vc = vigLayer.getContext("2d");
    const vig = vc.createRadialGradient(W * 0.5, H * 0.5, H * 0.5, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
    vig.addColorStop(0, "rgba(0,0,0,0)");
    vig.addColorStop(1, dark ? "rgba(0,0,0,0.36)" : "rgba(0,0,0,0.16)");
    vc.fillStyle = vig;
    vc.fillRect(0, 0, W, H);
  }

  // Is point (x, y) inside the polygon [[x, y], ...]?
  const pointInPoly = (x, y, poly) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };

  // ---------- Layout: the portrait framed inside the window ----------
  function build() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = window.innerWidth, H = window.innerHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    canvas.style.width = W + "px"; canvas.style.height = H + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    stage = { x: 0, y: 0, w: W, h: H };
    if (!image) return;

    const natW = image.naturalWidth || image.width || 800;
    const natH = image.naturalHeight || image.height || 800;
    const imgAspect = clamp(natW / (natH || 1), 0.1, 10);
    if (style === "dots") {
      // Halftone: fit the entire image cleanly inside the viewport regardless of aspect ratio.
      cellAspect = 1;
      const portraitH = Math.min(stage.h * 0.94, (stage.w * 0.94) / imgAspect);
      rows = clamp(Math.round(portraitH / DOT_PITCH), 40, 400);
      cols = Math.max(1, Math.round(rows * imgAspect));
      if (rows * cols > MAX_DOTS) { const k = Math.sqrt(MAX_DOTS / (rows * cols)); rows = Math.max(20, Math.round(rows * k)); cols = Math.max(1, Math.round(rows * imgAspect)); }
      cellH = portraitH / rows; cellW = cellH;
      offsetX = stage.x + (stage.w - cols * cellW) / 2;
      offsetY = stage.y + (stage.h - rows * cellH) / 2;
    } else {
      // ASCII: fit the entire image cleanly inside the viewport without horizontal or vertical clipping.
      cellAspect = CHAR_ASPECT;
      const portraitH = Math.min(stage.h * 0.92, (stage.w * 0.92) / imgAspect);
      rows = clamp(Math.round(portraitH / CHAR_SIZE), 36, 130);
      cols = Math.max(1, Math.round((rows * imgAspect) / CHAR_ASPECT));
      cellH = portraitH / rows; cellW = cellH * CHAR_ASPECT;
      offsetX = stage.x + (stage.w - cols * cellW) / 2;
      offsetY = stage.y + (stage.h - rows * cellH) / 2;
    }
    mouseRadius = Math.max(100, stage.h * 0.16);

    // Shrink the photo to one pixel per character and read the pixels.
    const off = document.createElement("canvas");
    off.width = cols; off.height = rows;
    const octx = off.getContext("2d", { willReadFrequently: true });
    octx.imageSmoothingQuality = "high";
    octx.drawImage(image, 0, 0, cols, rows);
    const px = octx.getImageData(0, 0, cols, rows).data;

    // Precompute luminance & O(rows*cols) summed-area table for fast local-contrast boost.
    const lumGrid = new Float32Array(rows * cols);
    const satLum = new Float64Array((rows + 1) * (cols + 1));
    const sw = cols + 1;
    for (let r = 0; r < rows; r++) {
      let rowSum = 0;
      for (let c = 0; c < cols; c++) {
        const j = (r * cols + c) * 4;
        const l = (0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2]) / 255;
        lumGrid[r * cols + c] = l;
        rowSum += l;
        satLum[(r + 1) * sw + (c + 1)] = satLum[r * sw + (c + 1)] + rowSum;
      }
    }
    const localMean = (c, r) => {
      const r0 = Math.max(0, r - 2), r1 = Math.min(rows - 1, r + 2);
      const c0 = Math.max(0, c - 4), c1 = Math.min(cols - 1, c + 4);
      const sum = satLum[(r1 + 1) * sw + (c1 + 1)] - satLum[r0 * sw + (c1 + 1)]
                - satLum[(r1 + 1) * sw + c0] + satLum[r0 * sw + c0];
      return sum / ((r1 - r0 + 1) * (c1 - c0 + 1));
    };

    const colDist = (j, k) => Math.hypot(px[j] - px[k], px[j + 1] - px[k + 1], px[j + 2] - px[k + 2]);
    const rgbDist = (j, rgb) => Math.hypot(px[j] - rgb[0], px[j + 1] - rgb[1], px[j + 2] - rgb[2]);
    const isTransparent = (j) => px[j + 3] < 200;

    // Only treat a background as removable when the border is genuinely flat & uniform
    // (e.g. a studio white/solid backdrop or transparent PNG), never atmospheric/bokeh scenes.
    backdrop = null;
    {
      const border = [];
      for (let c = 0; c < cols; c++) border.push(c * 4, ((rows - 1) * cols + c) * 4);
      for (let r = 1; r < rows - 1; r++) border.push((r * cols) * 4, (r * cols + cols - 1) * 4);
      const opaque = border.filter((j) => !isTransparent(j));
      if (style === "ascii" && opaque.length > border.length * 0.5) {
        const median = (ch) => opaque.map((j) => px[j + ch]).sort((a, b) => a - b)[opaque.length >> 1];
        const ref = [median(0), median(1), median(2)];
        const tightAgree = opaque.filter((j) => rgbDist(j, ref) < 28).length / opaque.length;
        if (tightAgree > 0.84) backdrop = ref;
      }
    }
    const BACKDROP_RANGE = 42;
    const BACKDROP_STEP = 14;

    const isBackdrop = (c, r, from) => {
      const j = (r * cols + c) * 4;
      if (isTransparent(j)) return 1;
      if (style === "dots") return 0;
      return backdrop && rgbDist(j, backdrop) < BACKDROP_RANGE && (from < 0 || colDist(j, from) < BACKDROP_STEP) ? 2 : 0;
    };
    let bgMask = new Uint8Array(cols * rows);
    const stack = [];
    for (let c = 0; c < cols; c++) stack.push(c, 0, -1, c, rows - 1, -1);
    for (let r = 0; r < rows; r++) stack.push(0, r, -1, cols - 1, r, -1);
    let removedCount = 0;
    while (stack.length) {
      const from = stack.pop(), r = stack.pop(), c = stack.pop();
      if (c < 0 || r < 0 || c >= cols || r >= rows || bgMask[r * cols + c]) continue;
      const kind = isBackdrop(c, r, from);
      if (!kind) continue;
      bgMask[r * cols + c] = 1;
      removedCount++;
      const j = kind === 2 ? (r * cols + c) * 4 : -1;
      stack.push(c + 1, r, j, c - 1, r, j, c, r + 1, j, c, r - 1, j);
    }
    // Safety fallback: never let backdrop flood-fill wipe out a uniform or high-key image.
    const totalCells = cols * rows;
    if (removedCount > totalCells * 0.88) {
      bgMask = new Uint8Array(totalCells);
      removedCount = 0;
      backdrop = null;
    }
    const hasCutout = removedCount > 0;
    const bgAt = (c, r) => c < 0 || r < 0 || c >= cols || r >= rows ? false : bgMask[r * cols + c];

    const hand = settings.hand && settings.hand.length > 2 ? settings.hand : null;
    const fingers = (settings.fingers || []).map((line) => line.map(([x, y]) => [x * cols, y * rows]));
    const distToLine = (c, r, pts) => {
      let best = 1e9, bestU = 0, total = 0, run = 0;
      for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy, len = Math.sqrt(len2);
        const k = clamp(((c - ax) * dx + (r - ay) * dy) / len2, 0, 1);
        const d = Math.hypot((ax + dx * k - c) * cellAspect, ay + dy * k - r);
        if (d < best) { best = d; bestU = (run + k * len) / total; }
        run += len;
      }
      return [best, bestU];
    };

    const hasPortrait = Array.isArray(settings.eyes) && settings.eyes.length > 0;
    const face = settings.face || { x: 0.5, y: 0.44, w: 0.22, h: 0.28 };
    const fcx = face.x * cols, fcy = face.y * rows;
    const fw = Math.max(face.w || 0.22, 0.05) * cols;
    const fh = Math.max(face.h || 0.28, 0.05) * rows;
    const eyeZones = (settings.eyes || []).map((e) => ({
      x: e.x, y: e.y, rx: Math.max(e.w * 0.72, 0.04), ryTop: Math.max(e.h * 1.45, 0.05), ryBot: Math.max(e.h * 0.75, 0.03),
    }));
    const inEyeZone = (nx, ny) => eyeZones.some((z) => {
      const ry = ny < z.y ? z.ryTop : z.ryBot;
      return Math.hypot((nx - z.x) / z.rx, (ny - z.y) / ry) <= 1;
    });
    const detailGain = hasPortrait ? 1.15 : 0.55;
    cells = []; grid = Array.from({ length: rows }, () => new Array(cols).fill(null));

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = (r * cols + c) * 4;
        if (bgAt(c, r) || (hasCutout && (bgAt(c - 1, r) || bgAt(c + 1, r) || bgAt(c, r - 1) || bgAt(c, r + 1)))) continue;
        const R = px[i], G = px[i + 1], B = px[i + 2];
        const base = lumGrid[r * cols + c];
        const rawDetail = base - localMean(c, r);
        // Prevent negative unsharp-mask halos from erasing dark background detail near bright subjects.
        const detail = rawDetail < 0 ? rawDetail * 0.35 : rawDetail;
        const inHand = hand && pointInPoly(c / cols, r / rows, hand);
        const lum = clamp(base + detail * detailGain, 0, 1);

        const cell = { c, r, R, G, B, lum };
        const fd = Math.hypot((c - fcx) / fw, (r - fcy) / fh);
        const dn = clamp(Math.hypot((c - fcx) / (cols * 0.5 || 1), (r - fcy) / (rows * 0.5 || 1)), 0, 1.4);
        const onBody = (settings.body || []).some((poly) => pointInPoly(c / cols, r / rows, poly));
        cell.hair = hasPortrait && fd > 1 && lum < 0.33 && !onBody && !inEyeZone(c / cols, r / rows)
          ? clamp((fd - 1) * 1.4, 0, 1) * smooth(fcy - fh, rows * 0.7, r)
          : 0;
        cell.body = r / rows;
        // Diagonal + radial reveal wave across the full image over ~2.1s, plus 0.95s decode per glyph.
        cell.delay = 0.06 + (dn * 0.5 + (r / (rows || 1)) * 0.5) * 1.55 + hash(c, r) * 0.35;
        cell.seed = hash(r, c, 7);
        if (inHand && fingers.length) {
          let d1 = 1e9, d2 = 1e9, best = -1, along = 0;
          fingers.forEach((line, fi) => {
            const [d, u] = distToLine(c, r, line);
            if (d < d1) { d2 = d1; d1 = d; best = fi; along = u; } else if (d < d2) d2 = d;
          });
          if (d1 < 2.2) {
            cell.finger = best;
            cell.along = along;
            cell.crease = d2 - d1 < 0.6;
            cell.core = d1 < 0.7;
          }
        }
        if (cell.hair) {
          const strand = Math.floor((c + Math.sin(r * 0.08) * 2.5) / 1.5);
          cell.sPhase = hash(strand, 1) * 6.283;
          cell.sSpeed = 0.6 + hash(strand, 2) * 0.8;
          cell.strand = strand;
          cell.windSide = smooth(face.x - 0.05, face.x + 0.3, c / cols);
        }
        cells.push(cell);
        grid[r][c] = cell;
      }
    }

    // Backdrop grid: precompute only visible non-occluded cells and their static diagonal beam.
    bg.h = Math.max(12, cellH * 2);
    bg.w = bg.h * CHAR_ASPECT;
    bg.cols = Math.ceil(stage.w / bg.w);
    bg.rows = Math.ceil(stage.h / bg.h);
    bg.cells = [];
    for (let r = 0; r < bg.rows; r++) {
      const w = r / bg.rows;
      const py = stage.y + r * bg.h;
      const gr = Math.floor((stage.y + (r + 0.5) * bg.h - offsetY) / cellH);
      for (let c = 0; c < bg.cols; c++) {
        const gc = Math.floor((stage.x + (c + 0.5) * bg.w - offsetX) / cellW);
        if (grid[gr] && grid[gr][gc]) continue;
        const u = c / bg.cols;
        const beam = Math.exp(-Math.pow((u - 0.15 - w * 0.55) * 4.2, 2)) * (1 - w * 0.5);
        bg.cells.push({ c, r, x: stage.x + c * bg.w, y: py, beam });
      }
    }

    const sorted = cells.map((k) => k.lum).sort((a, b) => a - b);
    const lo = sorted[Math.floor(sorted.length * 0.03)] ?? 0;
    const hi = sorted[Math.floor(sorted.length * 0.97)] ?? 1;
    const spanLum = hi - lo;
    for (const k of cells) {
      if (!k.hand) k.lum = spanLum > 0.02 ? clamp((k.lum - lo) / spanLum, 0, 1) : 0.5;
    }

    // Smooth border feathering: BFS around cutout silhouettes, or aspect-matched rounded-corner
    // perimeter fade (~40px) on full-scene photos so bright edges melt smoothly into the canvas.
    if (hasCutout) {
      const FEATHER = clamp(Math.round(28 / cellH), 2, 5);
      const dist = new Float32Array(cols * rows).fill(FEATHER);
      const queue = [];
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (bgMask[i]) { dist[i] = 0; queue.push(i); }
        else {
          const edge = Math.min(c + 1, cols - c, r + 1, rows - r);
          if (edge < FEATHER) { dist[i] = edge; queue.push(i); }
        }
      }
      for (let q = 0; q < queue.length; q++) {
        const i = queue[q], c = i % cols, r = (i / cols) | 0, d = dist[i] + 1;
        if (d >= FEATHER) continue;
        for (const j of [c > 0 ? i - 1 : -1, c < cols - 1 ? i + 1 : -1, r > 0 ? i - cols : -1, r < rows - 1 ? i + cols : -1]) {
          if (j >= 0 && dist[j] > d) { dist[j] = d; queue.push(j); }
        }
      }
      for (const k of cells) {
        k.fade = smooth(0, FEATHER, dist[k.r * cols + k.c]);
      }
    } else {
      const F = clamp(42 / cellH, 4, Math.min(rows, cols * cellAspect) * 0.25);
      for (const k of cells) {
        const dx = Math.min(k.c + 0.5, cols - k.c - 0.5) * cellAspect;
        const dy = Math.min(k.r + 0.5, rows - k.r - 0.5);
        const edgeD = F - Math.hypot(Math.max(0, F - dx), Math.max(0, F - dy));
        k.fade = smooth(0, F, edgeD);
      }
    }

    // Ensure every hair cell has a finite sway amplitude regardless of cutout vs full-scene mode.
    for (const k of cells) {
      if (!k.hair) continue;
      if (hasCutout) {
        const loose = k.fade < 0.9;
        const active = hash(k.strand, 4) > 0.75 || (loose && hash(k.strand, 5) > 0.4);
        k.sAmp = active ? (0.6 + hash(k.strand, 3) * 0.9) * (0.3 + 0.7 * k.windSide) : 0.08;
      } else {
        const active = hash(k.strand, 4) > 0.78;
        k.sAmp = active ? (0.28 + hash(k.strand, 3) * 0.45) * (0.3 + 0.7 * k.windSide) : 0.05;
      }
    }

    if (hasPortrait && hasCutout) addFlyaways();
    applyTheme();
    buildEyes();
  }

  function addFlyaways() {
    if (style === "dots") return;
    const SUB = 4, w = cols * SUB, h = rows * SUB;
    const hi = document.createElement("canvas");
    hi.width = w; hi.height = h;
    const hctx = hi.getContext("2d", { willReadFrequently: true });
    hctx.drawImage(image, 0, 0, w, h);
    const d = hctx.getImageData(0, 0, w, h).data;
    const lumOf = (R, G, B) => (0.299 * R + 0.587 * G + 0.114 * B) / 255;
    const bdLum = backdrop ? lumOf(...backdrop) : 1;
    if (backdrop && bdLum < 0.35) return;
    const dark = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const j = i * 4;
      if (d[j + 3] < 128) continue;
      const l = lumOf(d[j], d[j + 1], d[j + 2]);
      if (!backdrop) { if (l < 0.8) dark[i] = 1; continue; }
      const off = Math.hypot(d[j] - backdrop[0], d[j + 1] - backdrop[1], d[j + 2] - backdrop[2]);
      if (l < bdLum - 0.2 && off > 70) dark[i] = 1;
    }
    const face = settings.face || { x: 0.5 };
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (grid[r][c]) continue;
        let touching = false;
        for (let y = r - 1; y <= r + 1 && !touching; y++) for (let x = c - 1; x <= c + 1; x++) if (grid[y]?.[x]) { touching = true; break; }
        if (touching) continue;
        let n = 0, R = 0, G = 0, B = 0;
        for (let y = r * SUB; y < (r + 1) * SUB; y++) for (let x = c * SUB; x < (c + 1) * SUB; x++) {
          const i = y * w + x;
          if (dark[i]) { n++; R += d[i * 4]; G += d[i * 4 + 1]; B += d[i * 4 + 2]; }
        }
        const cover = n / (SUB * SUB);
        if (cover < 0.06 || cover > 0.55) continue;
        let m = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
        for (let y = (r - 1) * SUB; y < (r + 2) * SUB; y++) for (let x = (c - 1) * SUB; x < (c + 2) * SUB; x++) {
          if (x < 0 || y < 0 || x >= w || y >= h || !dark[y * w + x]) continue;
          const X = x * cellAspect, Y = y;
          m++; sx += X; sy += Y; sxx += X * X; syy += Y * Y; sxy += X * Y;
        }
        const mx = sx / m, my = sy / m;
        const cxx = sxx / m - mx * mx, cyy = syy / m - my * my, cxy = sxy / m - mx * my;
        const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
        const spread = Math.sqrt((cxx - cyy) ** 2 + 4 * cxy * cxy) / (cxx + cyy + 1e-6);
        let ch = "~";
        if (spread > 0.35) {
          const a = ((angle % Math.PI) + Math.PI) % Math.PI;
          ch = a < Math.PI / 8 || a > (7 * Math.PI) / 8 ? "-" : a < (3 * Math.PI) / 8 ? "\\" : a < (5 * Math.PI) / 8 ? "|" : "/";
        }
        const strand = Math.floor((c + Math.sin(r * 0.08) * 2.5) / 1.5);
        cells.push({
          c, r, R: R / n, G: G / n, B: B / n, lum: 0.3, wisp: ch,
          fade: clamp(cover * 2.2, 0.25, 0.85),
          hair: 1, strand, body: r / rows,
          sPhase: hash(strand, 1) * 6.283, sSpeed: 0.6 + hash(strand, 2) * 0.8,
          sAmp: (0.7 + hash(strand, 3) * 0.8) * (0.4 + 0.6 * smooth(face.x - 0.05, face.x + 0.3, c / cols)),
          delay: 0.06 + 1.65 + hash(c, r) * 0.35, seed: hash(r, c, 7),
        });
      }
    }
  }

  // Bake backdrop glyph strip atlas once per theme/palette.
  function buildBackdropAtlas() {
    if (!bg.w || !bg.h) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const gw = Math.ceil(bg.w * dpr);
    const gh = Math.ceil(bg.h * dpr);
    const atlas = document.createElement("canvas");
    atlas.width = gw * BG_RAMP.length;
    atlas.height = gh;
    const actx = atlas.getContext("2d");
    const P = pal();
    actx.font = `${bg.h * 0.95 * dpr}px ${FONT}`;
    actx.textBaseline = "top";
    actx.fillStyle = theme === "dark" ? rgba(P.accent.map((v) => Math.round(v * 0.6 + 80)), 1) : "rgb(90,90,90)";
    for (let i = 0; i < BG_RAMP.length; i++) {
      actx.fillText(BG_RAMP[i], i * gw, 0);
    }
    bg.atlas = atlas;
    bg.gw = gw;
    bg.gh = gh;
  }

  // Character + colour for every cell depend on the theme.
  function applyTheme() {
    document.body.dataset.theme = theme;
    const P = pal();
    const q = (v) => ((v >> 4) * 17);   // 16 levels per channel so cells share sprites/fillStyles

    for (const cell of cells) {
      const { lum, R, G, B } = cell;
      const n = clamp(theme === "dark" ? lum : 1 - lum, 0, 1);
      const lift = theme === "dark" ? Math.pow(n, 0.72) : n;
      const ink = (0.26 + 0.74 * lift) * (0.12 + 0.88 * cell.fade);
      cell.ink = ink;
      cell.ch = cell.wisp || RAMP[clamp(Math.round(ink * (RAMP.length - 1)), 0, RAMP.length - 1)];

      const grey = (R + G + B) / 3, sat = style === "dots" ? 1.14 : 1.18;
      let r = grey + (R - grey) * sat, g = grey + (G - grey) * sat, b = grey + (B - grey) * sat;
      const m = Math.max(r, g, b, 1);
      const dots = style === "dots";
      const edgeScale = 0.14 + 0.86 * cell.fade;
      const value = dots ? (theme === "dark" ? Math.min(255, Math.max(m * 1.48 + 46, 105 + 150 * lift)) * edgeScale : (160 - 130 * n) * edgeScale)
                         : theme === "dark" ? Math.min(255, Math.max(m * 1.45 + 42, 145 + 110 * lift)) * (0.2 + 0.8 * cell.fade) : 110 - ink * 100;
      r = (r / m) * value; g = (g / m) * value; b = (b / m) * value;

      if (P.mix > 0) {
        const lo = ink < 0.5 ? P.shadow : P.mid, hi = ink < 0.5 ? P.mid : P.high;
        const k = smooth(0, 1, ink < 0.5 ? ink * 2 : ink * 2 - 1);
        let mr = lo[0] + (hi[0] - lo[0]) * k, mg = lo[1] + (hi[1] - lo[1]) * k, mb = lo[2] + (hi[2] - lo[2]) * k;
        const side = cols > 1 ? cell.c / (cols - 1) : 0.5;
        const keyAmt = smooth(0.45, 1, side) * 0.35, fillAmt = smooth(0.55, 0, side) * 0.3;
        mr += (P.key[0] - mr) * keyAmt + (P.fill[0] - mr) * fillAmt;
        mg += (P.key[1] - mg) * keyAmt + (P.fill[1] - mg) * fillAmt;
        mb += (P.key[2] - mb) * keyAmt + (P.fill[2] - mb) * fillAmt;
        const mm = Math.max(mr, mg, mb, 1);
        mr = (mr / mm) * value; mg = (mg / mm) * value; mb = (mb / mm) * value;
        r += (mr - r) * P.mix; g += (mg - g) * P.mix; b += (mb - b) * P.mix;
      }
      r = clamp(r, 0, 255) | 0; g = clamp(g, 0, 255) | 0; b = clamp(b, 0, 255) | 0;
      cell.color = `rgb(${r},${g},${b})`;
      cell.qColor = `rgb(${q(r)},${q(g)},${q(b)})`;
      if (dots) {
        // Tight halftone packing with smooth fade to zero at image borders.
        const tone = Math.pow(n, 0.52);
        cell.dotR = cellW * (0.16 + 0.36 * tone) * cell.fade;
        cell.dotColor = cell.qColor;
        cell.gr = q(r) / 255; cell.gg = q(g) / 255; cell.gb = q(b) / 255;   // same colour for the WebGL path
      }
    }

    // Precompute multi-arm orbital vortex intro parameters once per dot.
    if (style === "dots") {
      const face = settings.face || { x: 0.5, y: 0.45 };
      const coreC = face.x * cols, coreR = face.y * rows;
      const half = Math.hypot(Math.min(cols, stage.w / cellW), Math.min(rows, stage.h / cellH)) / 2 || 1;
      for (const cell of cells) {
        const arm = ((cell.c + cell.r) % 3) * 2.0944;
        cell.iA = arm + hash(cell.c, cell.r, 6) * 1.35;
        cell.iRing = 0.2 + 0.3 * Math.sqrt(hash(cell.c, cell.r, 8));
        cell.iFar = 0.65 + 0.7 * Math.sqrt(hash(cell.c, cell.r, 11));
        cell.iSpin = (hash(cell.c, cell.r, 2) > 0.5 ? 1 : 0.72) * (2.5 - 1.05 * cell.iRing);
        const dn = clamp(Math.hypot(cell.c + 0.5 - coreC, cell.r + 0.5 - coreR) / half, 0, 1);
        cell.iDep = 0.8 + dn * 1.3 + hash(cell.c, cell.r, 5) * 0.25;
      }
    }

    // Group dots by quantized colour and pack into one shared GPU texture atlas.
    const byColor = new Map();
    if (style === "dots") {
      for (const cell of cells) {
        let b = byColor.get(cell.dotColor);
        if (!b) byColor.set(cell.dotColor, (b = { color: cell.dotColor, sx: 0, sy: 0, cells: [] }));
        b.cells.push(cell);
      }
      buckets = [...byColor.values()];
      asciiBuckets = [];
      buildDotAtlas(buckets, theme === "dark" ? rgba(P.glow, 1) : "#ffffff");
    } else {
      buckets = [];
      dotAtlas = null;
      whiteDotSlot = null;
      const byAscii = new Map();
      for (const cell of cells) {
        if (cell.ch === " " || cell.fade < 0.04) continue;
        const alphaStep = cell.fade > 0.9 ? 1 : Math.max(0.1, Math.round(cell.fade * 6) / 6);
        const key = `${cell.qColor}|${alphaStep}`;
        let b = byAscii.get(key);
        if (!b) byAscii.set(key, (b = { color: cell.qColor, alpha: alphaStep, cells: [] }));
        b.cells.push(cell);
      }
      asciiBuckets = [...byAscii.values()];
    }

    buildBackdropAtlas();
    buildCachedLayers();

    // Film grain texture, made once.
    const gCanvas = document.createElement("canvas");
    gCanvas.width = gCanvas.height = 160;
    const gctx = gCanvas.getContext("2d");
    const img = gctx.createImageData(160, 160);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = Math.random() * 255;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    gctx.putImageData(img, 0, 0);
    grain = ctx.createPattern(gCanvas, "repeat");
  }

  function buildEyes() {
    eyes = (settings.eyes || []).map((e) => {
      const cx = e.x * cols, cy = e.y * rows, rx = Math.max((e.w * cols) / 2, 1.5), ry = Math.max((e.h * rows) / 2, 1.5);
      const list = [];
      for (let r = Math.floor(cy - ry); r <= Math.ceil(cy + ry); r++) {
        for (let c = Math.floor(cx - rx); c <= Math.ceil(cx + rx); c++) {
          const cell = grid[r] && grid[r][c];
          if (!cell) continue;
          const u = (c - cx) / rx, v = (r - cy) / ry;
          if (u * u + v * v <= 1) {
            cell.hair = 0;
            cell.eye = { u, v };
            list.push(cell);
          }
        }
      }
      // Sample nearby upper-lid skin just above lashes so dark eyelashes do not black out blinks.
      let lid = null;
      for (let dr = 1; dr <= 3; dr++) {
        const rr = Math.round(cy - ry - dr);
        for (let dc = -1; dc <= 1; dc++) {
          const cand = grid[rr]?.[Math.round(cx) + dc];
          if (cand && (!lid || cand.lum > lid.lum)) lid = cand;
        }
      }
      lid = lid || list[0] || null;
      for (const cell of list) cell.eye.lid = lid;
      return { cells: list, cx, cy, rx, ry };
    });
  }

  function blinkAmount(t) {
    const period = 4.2;
    const n = Math.floor(t / period);
    const local = t - n * period - hash(n, 3) * 1.5;
    const one = (x) => (x > 0 && x < 0.22 ? Math.sin((x / 0.22) * Math.PI) : 0);
    return Math.max(one(local), hash(n, 9) > 0.7 ? one(local - 0.3) : 0);
  }

  // ---------- Draw one frame ----------
  function frame(now) {
    requestAnimationFrame(frame);
    syncToolbar();
    if (document.hidden || !cells.length) {
      lastNow = now;
      if (!cells.length) {
        const W = window.innerWidth, H = window.innerHeight;
        ctx.fillStyle = theme === "dark" ? "#0f0f10" : "#f7f4ee";
        ctx.fillRect(0, 0, W, H);
      }
      return;
    }

    if (needsStartReset) {
      animTime = 0;
      lastNow = now;
      needsStartReset = false;
    }
    const dt = clamp((now - lastNow) / 1000, 0.001, 0.05);
    lastNow = now;
    // Advance by the clamped frame delta (not wall-clock time), so a slow or dropped frame
    // slows the motion for an instant instead of making every dot jump ahead.
    animTime += dt;
    const W = window.innerWidth, H = window.innerHeight;
    const t = animTime;
    const motion = calib && !calib.done ? 0 : reduceMotion ? 0.2 : 1;
    const dark = theme === "dark";
    const S = stage;

    ctx.save();
    ctx.beginPath(); ctx.rect(S.x, S.y, S.w, S.h); ctx.clip();
    const P = pal();
    if (bgLayer) {
      ctx.drawImage(bgLayer, S.x, S.y, S.w, S.h);
    } else {
      ctx.fillStyle = dark ? "#0f0f10" : "#f7f4ee";
      ctx.fillRect(S.x, S.y, S.w, S.h);
    }

    // Frame-rate-independent smoothing for mouse and gaze.
    const mouseFollow = 1 - Math.exp(-9 * dt);
    const presFollow = 1 - Math.exp(-4 * dt);
    const gazeFollow = 1 - Math.exp(-5.5 * dt);
    mouse.sx += (mouse.x - mouse.sx) * mouseFollow;
    mouse.sy += (mouse.y - mouse.sy) * mouseFollow;
    mouse.presence += ((mouse.active ? 1 : 0) - mouse.presence) * presFollow;

    drawBackdrop(t, motion, dark);

    const face = settings.face || { x: 0.5, y: 0.44 };
    const eyeY = eyes.length ? eyes[0].cy / rows : face.y;
    const intro = style === "dots" ? 1 : easeOut(t / (REVEAL_SECONDS + 0.2));
    const fx = offsetX + face.x * cols * cellW;
    const fy = offsetY + (eyeY + (face.y - eyeY) * intro) * rows * cellH;
    const zoom = (1 + (1 - intro) * 0.22 * motion) *
                 (1 + motion * 0.04 * smooth(REVEAL_SECONDS, REVEAL_SECONDS + 4, t) * (0.5 - 0.5 * Math.cos(t * 0.14)));
    const driftX = Math.sin(t * 0.21) * 7 * motion, driftY = Math.cos(t * 0.17) * 4 * motion;
    const breathe = Math.sin(t * 1.25) * motion;
    ctx.save();
    ctx.translate(fx + driftX, fy + driftY);
    ctx.scale(zoom, zoom);
    ctx.translate(-fx, -fy);

    const toWorld = (sx, sy) => [(sx - fx - driftX) / zoom + fx, (sy - fy - driftY) / zoom + fy];
    const [mx, my] = toWorld(mouse.sx, mouse.sy);
    const R = mouseRadius / zoom, pres = mouse.presence;

    // Soft halo behind the head in ASCII mode.
    if (dark && style === "ascii") {
      const fh = Math.max(Math.abs(face.h || 0.28), 0.12);
      const hx = offsetX + face.x * cols * cellW, hy = offsetY + (face.y - fh * 0.35) * rows * cellH;
      const hr = fh * rows * cellH * 1.7 * (1 + breathe * 0.03);
      const halo = ctx.createRadialGradient(hx, hy, 0, hx, hy, hr);
      const ha = 0.11 * smooth(0.2, 1.8, t);
      halo.addColorStop(0, rgba(P.accent, ha));
      halo.addColorStop(0.45, rgba(P.accent, ha * 0.3));
      halo.addColorStop(1, rgba(P.accent, 0));
      ctx.fillStyle = halo;
      ctx.fillRect(hx - hr, hy - hr, hr * 2, hr * 2);
    }

    if (pres > 0.01) {
      const spot = ctx.createRadialGradient(mx, my, 0, mx, my, R * 1.3);
      spot.addColorStop(0, dark ? rgba(P.glow, 0.12 * pres) : `rgba(255,255,255,${0.45 * pres})`);
      spot.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = spot;
      ctx.fillRect(mx - R * 1.3, my - R * 1.3, R * 2.6, R * 2.6);
    }

    const eyeMidX = offsetX + (eyes.length ? eyes.reduce((s, e) => s + e.cx, 0) / eyes.length : 0) * cellW;
    const eyeMidY = offsetY + (eyes.length ? eyes[0].cy : 0) * cellH;
    const wanderX = Math.sin(t * 0.4) * 0.4, wanderY = Math.sin(t * 0.3) * 0.2;
    const targetX = wanderX + (clamp((mx - eyeMidX) / 300, -1, 1) - wanderX) * pres;
    const targetY = wanderY + (clamp((my - eyeMidY) / 300, -1, 1) - wanderY) * pres;
    gaze.x += (targetX - gaze.x) * gazeFollow;
    gaze.y += (targetY - gaze.y) * gazeFollow;
    const blink = blinkAmount(t);
    const wind = settings.wind || { x: 1, y: 0 };
    const chestX = offsetX + cols * cellW * 0.5;

    for (let i = ripples.length - 1; i >= 0; i--) if (t - ripples[i].t > 2.5) ripples.splice(i, 1);
    const rippleWorld = ripples.map((rp) => { const [x, y] = toWorld(rp.x, rp.y); return { x, y, age: t - rp.t }; });

    if (style === "dots") {
      drawDots(t, { mx, my, R, pres, motion, breathe, wind, chestX, rippleWorld, blink, dark, P });
    } else {
      drawAscii(t, { mx, my, R, pres, motion, breathe, wind, chestX, rippleWorld, blink, dark, P });
    }

    if (debug) {
      ctx.globalAlpha = 0.4;
      ctx.drawImage(image, offsetX, offsetY, cols * cellW, rows * cellH);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "lime"; ctx.lineWidth = 1;
      const f = settings.face || {};
      ctx.beginPath();
      ctx.ellipse(offsetX + f.x * cols * cellW, offsetY + f.y * rows * cellH, f.w * cols * cellW, f.h * rows * cellH, 0, 0, 6.29);
      for (const e of eyes) { ctx.moveTo(offsetX + (e.cx + e.rx) * cellW, offsetY + e.cy * cellH); ctx.ellipse(offsetX + e.cx * cellW, offsetY + e.cy * cellH, e.rx * cellW, e.ry * cellH, 0, 0, 6.29); }
      for (const poly of settings.body || []) {
        poly.forEach(([hx, hy], i) => ctx[i ? "lineTo" : "moveTo"](offsetX + hx * cols * cellW, offsetY + hy * rows * cellH));
        ctx.closePath();
      }
      for (const line of settings.fingers || []) {
        line.forEach(([hx, hy], i) => ctx[i ? "lineTo" : "moveTo"](offsetX + hx * cols * cellW, offsetY + hy * rows * cellH));
      }
      if (settings.hand) {
        settings.hand.forEach(([hx, hy], i) => ctx[i ? "lineTo" : "moveTo"](offsetX + hx * cols * cellW, offsetY + hy * rows * cellH));
        ctx.closePath();
      }
      ctx.stroke();
    }
    ctx.restore();

    if (dark) drawBloom(W, H, style === "dots" ? 0.28 : 0.45);
    drawLens(t, dark);
    ctx.restore();
  }

  // ---------- ASCII mode (bucketed by quantized colour + fade step) ----------
  function drawAscii(t, v) {
    const { mx, my, R, pres, motion, breathe, wind, chestX, rippleWorld, blink, dark, P } = v;
    const T = reduceMotion ? REVEAL_SECONDS + 1 : t;
    const R2 = R * R;
    const hasRipples = rippleWorld.length > 0;
    const shimmerTick = Math.floor(t * 4);
    const scrambleTick = Math.floor(t * 14);
    const breathSway = Math.sin(t * 0.55) * 1.6 * motion;

    ctx.font = `bold ${cellH * 1.32}px ${FONT}`;
    ctx.textBaseline = "top";
    const glowing = [];

    for (const b of asciiBuckets) {
      ctx.fillStyle = b.color;
      ctx.globalAlpha = b.alpha;
      for (const cell of b.cells) {
        if (cell.eye) continue;
        const p = (T - cell.delay) / 0.95;
        if (p <= 0) continue;

        let ch = cell.ch;
        let x = offsetX + cell.c * cellW;
        let y = offsetY + cell.r * cellH;
        let glow = 0;

        if (p < 1) {
          const ep = easeOut(p);
          const inv = 1 - ep;
          y -= inv * cellH * 2.4;
          x += Math.sin(cell.seed * 20 + T * 6) * inv * cellW * 1.8;
          if (p < 0.85) {
            ch = SCRAMBLE[(scrambleTick + ((cell.seed * 100) | 0)) % SCRAMBLE.length];
          }
          glow = p > 0.72 ? (1 - (p - 0.72) / 0.28) * 0.75 : ep * 0.35;
        }

        const lower = smooth(0.45, 1, cell.body);
        y -= breathe * 3.2 * lower;
        x += (x - chestX) * 0.006 * breathe * lower + breathSway * lower;

        if (cell.hair) {
          const w = cell.hair * motion * cell.sAmp;
          const sp = cell.sSpeed, ph = cell.sPhase;
          const gust = Math.pow(0.5 + 0.5 * Math.sin(t * sp + ph - cell.r * 0.09), 2);
          const flutter = Math.sin(t * sp * 3.1 + cell.r * 0.35 + ph * 2) * 0.25;
          x += (wind.x * gust * 2.4 + flutter) * w * cellW;
          y += (wind.y * gust * 2.4) * w * cellH * 0.6;
        }

        if (cell.finger !== undefined && p >= 1) {
          if (cell.crease) { ch = ":"; }
          else {
            if (cell.core) ch = "@";
            const wave = (t * 0.7 - cell.finger * 0.18) % 2.5;
            const glint = 1 - Math.abs(wave * 1.6 - cell.along) * 4;
            glow = Math.max(glow, cell.core ? 0.25 : 0.1, glint > 0 ? glint * 0.9 : 0);
          }
        }

        if (pres > 0.01) {
          const dx = x - mx, dy = y - my, d2 = dx * dx + dy * dy;
          if (d2 < R2) {
            const d = Math.sqrt(d2) || 1;
            const f = Math.pow(1 - d2 / R2, 2) * pres;
            const wave = Math.sin(d * 0.09 - t * 6);
            const push = wave * f * 4.5 * motion;
            x += (dx / d) * push; y += (dy / d) * push;
            glow = Math.max(glow, Math.max(0, wave) * f * 0.6);
          }
        }

        if (hasRipples) {
          for (const rp of rippleWorld) {
            const radius = rp.age * 420;
            const rdx = x - rp.x, rdy = y - rp.y, rd = Math.hypot(rdx, rdy);
            const band = 1 - Math.abs(rd - radius) / 50;
            if (band > 0) {
              const k = band * band * (1 - rp.age / 2.5);
              x += (rdx / (rd || 1)) * k * 10; y += (rdy / (rd || 1)) * k * 10;
              glow = Math.max(glow, k);
            }
          }
        }

        if (p >= 1) {
          // Subtle living shimmer and gentle passing highlight wave on bright glyphs.
          if (hash(cell.c, cell.r, shimmerTick) > 0.992) glow = Math.max(glow, 0.55);
          const sweep = Math.sin(cell.c * 0.06 + cell.r * 0.04 - t * 1.4);
          if (sweep > 0.94 && cell.lum > 0.45) glow = Math.max(glow, (sweep - 0.94) * 5 * cell.lum);
        }

        if (p < 1) {
          ctx.globalAlpha = b.alpha * (0.15 + 0.85 * easeOut(p));
          ctx.fillText(ch, x, y);
          ctx.globalAlpha = b.alpha;
        } else {
          ctx.fillText(ch, x, y);
        }
        if (glow > 0.03) glowing.push(ch, x, y, glow * cell.fade);
      }
    }

    // Eyes: drawn separately so the main loop stays free of per-cell colour switches.
    const gx = Math.round(gaze.x * 2), gy = Math.round(gaze.y);
    const lidLine = -1 + 2.2 * blink;
    for (const e of eyes) {
      for (const cell of e.cells) {
        const p = (T - cell.delay) / 0.95;
        if (p <= 0) continue;
        let ch = cell.ch, color = cell.color, alpha = cell.fade * (0.15 + 0.85 * easeOut(Math.min(1, p)));
        let x = offsetX + cell.c * cellW;
        let y = offsetY + cell.r * cellH;
        const lower = smooth(0.45, 1, cell.body);
        y -= breathe * 3.2 * lower;
        x += (x - chestX) * 0.006 * breathe * lower + breathSway * lower;

        if (p >= 1) {
          const src = grid[cell.r - gy]?.[cell.c - gx];
          if (src && src.eye && Math.abs(cell.eye.u) < 0.85) { ch = src.ch; color = src.color; }
          const lid = cell.eye.lid;
          if (lid && cell.eye.v < lidLine - 0.35) { ch = lid.ch; color = lid.color; }
          else if (cell.eye.v < lidLine + 0.35 && blink > 0.05) { ch = "-"; color = dark ? "#2a2a2a" : "#111"; }
        } else {
          const ep = easeOut(p);
          y -= (1 - ep) * cellH * 2.4;
          ch = SCRAMBLE[(scrambleTick + ((cell.seed * 100) | 0)) % SCRAMBLE.length];
        }
        if (ch === " ") continue;
        ctx.fillStyle = color;
        ctx.globalAlpha = alpha;
        ctx.fillText(ch, x, y);
      }
    }

    ctx.fillStyle = dark ? rgba(P.glow, 1) : "#000000";
    for (let i = 0; i < glowing.length; i += 4) {
      ctx.globalAlpha = Math.min(1, glowing[i + 3] * 0.8);
      ctx.fillText(glowing[i], glowing[i + 1], glowing[i + 2]);
    }
    ctx.globalAlpha = 1;
  }

  // ---------- Halftone style: dots (orbital 3-arm gather -> wave-outward release) ----------
  const INTRO_END = 3.6;
  function drawDots(t, v) {
    const { mx, my, R, pres, motion, breathe, wind, chestX, rippleWorld, blink, dark, P } = v;
    const T = reduceMotion ? INTRO_END : t;
    const S = stage;
    const coreX = offsetX + (cols * cellW) / 2, coreY = offsetY + (rows * cellH) / 2;
    const span = Math.hypot(Math.min(cols * cellW, S.w), Math.min(rows * cellH, S.h)) / 2 || 200;
    const landed = T >= INTRO_END;
    const RR = R * 1.25;
    const RR2 = RR * RR;
    const hasRipples = rippleWorld.length > 0;
    const shimmerTick = Math.floor(t * 4);
    const breathSway = Math.sin(t * 0.55) * 1.6 * motion;
    const introFade = landed ? 1 : smooth(0, 0.25, T);
    const gather = landed ? 1 : smoother(T / 1.05);
    const glow = [[], [], [], [], [], []];
    let X = 0, Y = 0, G = 0, RAD = 0, K = 1;

    const place = (cell) => {
      let x = offsetX + (cell.c + 0.5) * cellW, y = offsetY + (cell.r + 0.5) * cellH;
      let g = 0, rad = cell.dotR;

      const lower = smooth(0.45, 1, cell.body);
      y -= breathe * 3.2 * lower;
      x += (x - chestX) * 0.006 * breathe * lower + breathSway * lower;

      if (cell.hair) {
        const w = cell.hair * motion * cell.sAmp, sp = cell.sSpeed, ph = cell.sPhase;
        const gust = Math.pow(0.5 + 0.5 * Math.sin(t * sp + ph - cell.r * 0.09), 2);
        const flutter = Math.sin(t * sp * 3.1 + cell.r * 0.35 + ph * 2) * 0.25;
        x += (wind.x * gust * 2.4 + flutter) * w * cellW * 0.6;
        y += wind.y * gust * 2.4 * w * cellH * 0.4;
      }

      if (pres > 0.01) {
        const dx = x - mx, dy = y - my, d2 = dx * dx + dy * dy;
        if (d2 < RR2) {
          const d = Math.sqrt(d2) || 1;
          const f = Math.pow(1 - d2 / RR2, 2) * pres;
          const wave = Math.sin(d * 0.24 - t * 6);
          const crest = Math.pow(Math.max(0, wave), 3);
          x += (dx / d) * wave * f * 1.6 * motion; y += (dy / d) * wave * f * 1.6 * motion;
          g = f * (0.18 + 0.75 * crest);
          rad *= 1 + 0.3 * f;
        }
      }

      if (hasRipples) {
        for (const rp of rippleWorld) {
          const rdx = x - rp.x, rdy = y - rp.y, rd = Math.hypot(rdx, rdy);
          const band = 1 - Math.abs(rd - rp.age * 420) / 50;
          if (band > 0) {
            const k = band * band * (1 - rp.age / 2.5);
            x += (rdx / (rd || 1)) * k * 8; y += (rdy / (rd || 1)) * k * 8;
            g = Math.max(g, k);
          }
        }
      }

      if (landed && hash(cell.c, cell.r, shimmerTick) > 0.996) g = Math.max(g, 0.55);
      K = 1;
      if (!landed) {
        // Multi-arm orbital vortex with smooth angular deceleration into exact halftone positions.
        const k = smoother((T - cell.iDep) / 1.25);
        if (k < 1) {
          const rOrbit = span * (cell.iFar + (cell.iRing - cell.iFar) * gather);
          const ang = cell.iA + T * cell.iSpin * (1 - k * 0.65) + (1 - gather) * 1.4;
          const ox = coreX + Math.cos(ang) * rOrbit;
          const oy = coreY + Math.sin(ang) * rOrbit * 0.88;
          x = ox + (x - ox) * k;
          y = oy + (y - oy) * k;
          const flightR = Math.min(rad * 1.15 + 0.6, cellW * 0.22);
          rad = (flightR + (rad - flightR) * easeOut(k)) * introFade;
          const travelGlow = k > 0 ? Math.sin(k * Math.PI) * 0.5 : (0.14 + 0.22 * gather) * (0.3 + 0.7 * cell.lum);
          g = Math.max(g, travelGlow);
        } else {
          rad *= introFade;
        }
        K = k;
      }
      X = x; Y = y; G = g; RAD = rad;
    };

    const keepGlow = () => {
      if (G > 0.04) glow[Math.min(5, (G * 6) | 0)].push(X, Y, RAD);
    };

    // Fast path: all dots and their glow in one WebGL batch, composited with a single drawImage.
    // Canvas2D needs one drawImage per dot (~15-40k calls a frame), which is what made the intro stutter.
    if (dotGL.ready(cells.length)) {
      const gc = dark ? P.glow : WHITE_RGB;
      const gr = gc[0] / 255, gg = gc[1] / 255, gb = gc[2] / 255;
      const pushGlow = (r) => {
        if (G > 0.04) dotGL.glow(X, Y, r, gr, gg, gb, ((Math.min(5, (G * 6) | 0) + 0.5) / 6) * 0.72);
      };
      dotGL.begin();
      for (const cell of cells) {
        if (cell.eye) continue;
        place(cell);
        if (RAD < 0.25) continue;
        const r = RAD * DOT_FILL;
        dotGL.dot(X, Y, r, cell.gr, cell.gg, cell.gb);
        pushGlow(r);
      }
      for (const e of eyes) {
        const sx = Math.round(gaze.x * Math.max(2, e.rx * 0.3)), sy = Math.round(gaze.y * Math.max(1, e.ry * 0.25));
        const lidLine = -1 + 2.2 * blink;
        for (const cell of e.cells) {
          place(cell);
          let src = cell, rad = RAD, closed = false;
          const scale = cell.dotR > 0 ? RAD / cell.dotR : 1;
          if (K >= 1) {
            const look = grid[cell.r - sy]?.[cell.c - sx];
            if (look && look.eye && Math.abs(cell.eye.u) < 0.85) { src = look; rad = look.dotR * scale; }
            const lid = cell.eye.lid;
            if (lid && cell.eye.v < lidLine - 0.35) { src = lid; rad = lid.dotR * scale; }
            else if (cell.eye.v < lidLine + 0.35 && blink > 0.05) { closed = true; rad = cellW * 0.34; }
          }
          if (rad < 0.25) continue;
          if (closed) {
            const k = dark ? BLINK_DARK : BLINK_PAPER;
            dotGL.dot(X, Y, rad, k[0], k[1], k[2]);
          } else {
            dotGL.dot(X, Y, rad, src.gr, src.gg, src.gb);
          }
          pushGlow(rad);
        }
      }
      dotGL.flush(ctx, canvas.width, canvas.height);
    } else {
      drawDots2D();
    }

    if (pres > 0.01 && dark) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const sg = ctx.createRadialGradient(mx, my, 0, mx, my, RR * 0.8);
      sg.addColorStop(0, rgba(P.glow, 0.26 * pres));
      sg.addColorStop(1, rgba(P.glow, 0));
      ctx.fillStyle = sg;
      ctx.fillRect(mx - RR, my - RR, RR * 2, RR * 2);
      ctx.restore();
    }

    // Fallback when WebGL is unavailable: sprite-atlas drawImage per dot.
    function drawDots2D() {
    if (dotAtlas) {
      for (const b of buckets) {
        const sx = b.sx, sy = b.sy;
        for (const cell of b.cells) {
          if (cell.eye) continue;
          place(cell);
          if (RAD < 0.25) continue;
          const d = RAD * 2;
          ctx.drawImage(dotAtlas, sx, sy, ATLAS_DRAW, ATLAS_DRAW, X - RAD, Y - RAD, d, d);
          keepGlow();
        }
      }
    }

    // Eyes: iris slides toward cursor and upper lid sweeps down on blink.
    for (const e of eyes) {
      const sx = Math.round(gaze.x * Math.max(2, e.rx * 0.3)), sy = Math.round(gaze.y * Math.max(1, e.ry * 0.25));
      const lidLine = -1 + 2.2 * blink;
      for (const cell of e.cells) {
        place(cell);
        let color = cell.dotColor, rad = RAD;
        const scale = cell.dotR > 0 ? RAD / cell.dotR : 1;
        if (K >= 1) {
          const src = grid[cell.r - sy]?.[cell.c - sx];
          if (src && src.eye && Math.abs(cell.eye.u) < 0.85) { color = src.dotColor; rad = src.dotR * scale; }
          const lid = cell.eye.lid;
          if (lid && cell.eye.v < lidLine - 0.35) { color = lid.dotColor; rad = lid.dotR * scale; }
          else if (cell.eye.v < lidLine + 0.35 && blink > 0.05) { color = dark ? "#1c1410" : "#111"; rad = cellW * 0.34; }
        }
        if (rad < 0.25) continue;
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(X, Y, rad, 0, 6.2832); ctx.fill();
        keepGlow();
      }
    }

    // Light on top using the shared white dot slot in dotAtlas.
    if (dotAtlas && whiteDotSlot) {
      const wsx = whiteDotSlot.sx, wsy = whiteDotSlot.sy;
      for (let lv = 0; lv < 6; lv++) {
        const a = glow[lv];
        if (!a.length) continue;
        ctx.globalAlpha = ((lv + 0.5) / 6) * 0.72;
        for (let i = 0; i < a.length; i += 3) {
          const r = a[i + 2];
          ctx.drawImage(dotAtlas, wsx, wsy, ATLAS_DRAW, ATLAS_DRAW, a[i] - r, a[i + 1] - r, r * 2, r * 2);
        }
      }
      ctx.globalAlpha = 1;
    }
    }
  }

  // Faint drifting ASCII "fog" behind the portrait using pre-baked glyph atlas.
  function drawBackdrop(t, motion, dark) {
    if (!bg.atlas || !bg.cells.length) return;
    const tm = t * motion;
    const fade = smooth(0, 0.9, t);
    const len = BG_RAMP.length;
    const gw = bg.gw, gh = bg.gh, bw = bg.w, bh = bg.h;
    const scaleAlpha = dark ? 0.85 : 0.55;

    for (let i = 0; i < bg.cells.length; i++) {
      const cell = bg.cells[i];
      const n = Math.sin(cell.c * 0.09 + tm * 0.35) +
                Math.sin(cell.r * 0.15 - tm * 0.25 + cell.c * 0.03) +
                Math.sin((cell.c + cell.r) * 0.05 + tm * 0.2);
      const level = ((n + 3) / 6) * (0.35 + cell.beam * 0.9);
      if (level < 0.26) continue;
      const idx = clamp(Math.floor(level * len), 1, len - 1);
      ctx.globalAlpha = fade * clamp((level - 0.26) * scaleAlpha, 0, 0.42);
      ctx.drawImage(bg.atlas, idx * gw, 0, gw, gh, cell.x, cell.y, bw, bh);
    }
    ctx.globalAlpha = 1;

    const S = stage;
    const P = pal();
    ctx.fillStyle = dark ? rgba(P.glow, 1) : "rgba(0,0,0,1)";
    for (const d of dust) {
      const x = S.x + ((d.x + t * 0.004 * d.s) % 1) * S.w;
      const y = S.y + ((d.y - t * 0.006 * d.s + 1) % 1) * S.h + Math.sin(t * 0.5 + d.p) * 8;
      ctx.globalAlpha = (dark ? 0.15 : 0.1) + (dark ? 0.26 : 0.08) * (0.5 + 0.5 * Math.sin(t * 1.3 + d.p * 3)) * d.s;
      ctx.beginPath(); ctx.arc(x, y, 0.5 + d.s * 1.0, 0, 6.2832); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // Soft optical bloom via two-step bilinear downscale (avoids slow ctx.filter blur stalls).
  const bloomA = document.createElement("canvas");
  const bloomB = document.createElement("canvas");
  const bctxA = bloomA.getContext("2d");
  const bctxB = bloomB.getContext("2d");
  function drawBloom(W, H, amount) {
    const aw = Math.max(2, Math.ceil(W / 6)), ah = Math.max(2, Math.ceil(H / 6));
    const bw = Math.max(2, Math.ceil(W / 12)), bh = Math.max(2, Math.ceil(H / 12));
    if (bloomA.width !== aw || bloomA.height !== ah) { bloomA.width = aw; bloomA.height = ah; }
    if (bloomB.width !== bw || bloomB.height !== bh) { bloomB.width = bw; bloomB.height = bh; }
    bctxA.imageSmoothingEnabled = true;
    bctxA.imageSmoothingQuality = "medium";
    bctxA.clearRect(0, 0, aw, ah);
    bctxA.drawImage(canvas, 0, 0, aw, ah);
    bctxB.imageSmoothingEnabled = true;
    bctxB.imageSmoothingQuality = "medium";
    bctxB.clearRect(0, 0, bw, bh);
    bctxB.drawImage(bloomA, 0, 0, bw, bh);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = amount;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "medium";
    ctx.drawImage(bloomB, 0, 0, W, H);
    ctx.restore();
  }

  // Finishing touches over the whole frame: vignette, subtle grain, quick fade from black.
  function drawLens(t, dark) {
    const S = stage;
    if (vigLayer) {
      ctx.drawImage(vigLayer, S.x, S.y, S.w, S.h);
    }

    if (grain) {
      ctx.save();
      ctx.globalAlpha = dark ? 0.032 : 0.035;
      ctx.translate((Math.random() * 160) | 0, (Math.random() * 160) | 0);
      ctx.fillStyle = grain;
      ctx.fillRect(S.x - 160, S.y - 160, S.w + 160, S.h + 160);
      ctx.restore();
    }

    const fadeIn = style === "dots" ? 0 : 1 - smooth(0, 0.4, t);
    if (fadeIn > 0) { ctx.fillStyle = `rgba(15,15,16,${fadeIn})`; ctx.fillRect(S.x, S.y, S.w, S.h); }
  }

  // ---------- Loading photos ----------
  const welcome = document.getElementById("welcome");
  const loader = document.getElementById("loader");
  const loaderText = document.getElementById("loader-text");
  const toast = document.getElementById("toast");
  const showToast = (html) => { toast.innerHTML = html; toast.hidden = !html; };
  const setLoader = (text) => {
    if (!loader) return;
    if (text) {
      if (loaderText) loaderText.textContent = text;
      loader.hidden = false;
    } else {
      loader.hidden = true;
    }
  };

  function load(src, newSettings, onReady, onError, revokeOnDone = false) {
    const img = new Image();
    img.onload = () => {
      if (revokeOnDone) URL.revokeObjectURL(src);
      setLoader("Building portrait");
      requestAnimationFrame(() => {
        image = img;
        if (newSettings) settings = newSettings;
        build();
        setLoader("");
        needsStartReset = true;
        if (onReady) onReady();
      });
    };
    img.onerror = () => {
      if (revokeOnDone) URL.revokeObjectURL(src);
      setLoader("");
      if (onError) onError();
    };
    img.src = src;
  }

  function loadFailed() {
    setLoader("");
    if (welcome) { welcome.hidden = false; startSpecimen(); }
    showToast("That photo could not be read. Try a JPG, PNG, or WebP file");
    setTimeout(() => showToast(""), 6000);
  }

  function loadFile(file) {
    if (!file) return;
    const isImageMime = file.type && file.type.startsWith("image/");
    const isFallbackExt = (!file.type || file.type === "application/octet-stream") &&
      /\.(avif|webp|png|jpe?g|gif|bmp|svg|ico|jfif|tiff?)$/i.test(file.name || "");
    if (!isImageMime && !isFallbackExt) {
      showToast("Unsupported file. Choose a JPG, PNG, WebP, AVIF, GIF, or SVG image");
      setTimeout(() => showToast(""), 5000);
      return;
    }
    if (welcome) welcome.hidden = true;
    stopSpecimen();
    showToast("");
    setLoader("Reading photo");
    const objectUrl = URL.createObjectURL(file);
    const base = window.PORTRAIT_SETTINGS || {};
    load(
      objectUrl,
      { wind: base.wind },
      () => {
        setTimeout(() => {
          if (calib) return;
          showToast(touch
            ? "Image loaded. Tap <b>Set up eyes</b> to turn on blinking and eye tracking, or <b>Dots / ASCII</b> to switch style"
            : "Image loaded. Press <b>C</b> to calibrate eyes/chin for portraits, or <b>M</b> to switch Dots / ASCII");
          setTimeout(() => { if (!calib) showToast(""); }, 7000);
        }, style === "dots" ? 3800 : 3400);
      },
      loadFailed,
      true
    );
  }

  // Drag a photo over the window: show the drop overlay.
  let dragDepth = 0;
  const setDragging = (on) => document.body.classList.toggle("dragging", on);
  window.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; setDragging(true); });
  window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; setDragging(false); } });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault(); dragDepth = 0; setDragging(false);
    loadFile(e.dataTransfer.files[0]);
  });

  // ---------- Home screen interactive portrait specimen ----------
  const specimenCanvas = document.getElementById("specimen-canvas");
  const specimenMeta = document.getElementById("specimen-meta");
  const modeButtons = [...document.querySelectorAll(".mode-btn")];
  let specimenRaf = 0;
  let specimenCells = [];
  let specimenGridW = 0, specimenGridH = 0;
  let specimenPointer = { x: 0.5, y: 0.42, active: false, sx: 0.5, sy: 0.42, pres: 0 };
  let specimenSource = null;

  // Embedded studio chiaroscuro portrait for the home screen specimen (works offline and via file://).
  const SPECIMEN_SRC = "data:image/jpeg;base64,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";
  const SPECIMEN_EYES = [
    { x: 0.425, y: 0.345, w: 0.068, h: 0.036 },
    { x: 0.575, y: 0.345, w: 0.068, h: 0.036 }
  ];
  const SPECIMEN_FACE = { x: 0.50, y: 0.39, w: 0.17, h: 0.22 };
  let specimenEyes = [];
  let specimenGrid = [];

  function loadSpecimenSource(onReady) {
    if (specimenSource) { onReady(specimenSource); return; }
    const img = new Image();
    img.onload = () => {
      const sw = 120, sh = 132;
      const c = document.createElement("canvas");
      c.width = sw; c.height = sh;
      const s = c.getContext("2d", { willReadFrequently: true });
      s.drawImage(img, 0, 0, sw, sh);
      specimenSource = s.getImageData(0, 0, sw, sh);
      onReady(specimenSource);
    };
    img.src = SPECIMEN_SRC;
  }

  // Read-only hook for scroll-story.js (the 3D scroll scene below the hero), so it reuses the
  // same embedded specimen photo and follows the Dots / ASCII style and theme.
  window.PortraitHome = {
    loadSource: loadSpecimenSource,
    face: SPECIMEN_FACE,
    ramp: RAMP,
    font: FONT,
    get style() { return style; },
    get theme() { return theme; },
  };

  function populateSpecimenCells(src) {
    const sw = src.width, sh = src.height, px = src.data;
    const isAscii = style === "ascii";
    const cCols = isAscii ? 72 : 56;
    const cRows = isAscii ? 48 : 62;
    specimenGridW = cCols;
    specimenGridH = cRows;
    specimenCells = [];
    specimenGrid = Array.from({ length: cRows }, () => new Array(cCols).fill(null));

    const fcx = SPECIMEN_FACE.x * cCols, fcy = SPECIMEN_FACE.y * cRows;
    const fwx = SPECIMEN_FACE.w * cCols, fhy = SPECIMEN_FACE.h * cRows;

    for (let r = 0; r < cRows; r++) {
      const sy = Math.min(sh - 1, Math.floor(((r + 0.5) / cRows) * sh));
      for (let c = 0; c < cCols; c++) {
        const sx = Math.min(sw - 1, Math.floor(((c + 0.5) / cCols) * sw));
        const i = (sy * sw + sx) * 4;
        const R = px[i], G = px[i + 1], B = px[i + 2];
        const lum = (0.299 * R + 0.587 * G + 0.114 * B) / 255;

        const nx = (c + 0.5) / cCols, ny = (r + 0.5) / cRows;
        const edgeFade = smooth(0, 0.08, nx) * smooth(1, 0.92, nx) * smooth(0, 0.08, ny) * smooth(1, 0.94, ny);

        // Skip near-uniform studio backdrop pixels so hair, face, and shoulders stand out cleanly.
        const isBackdrop = lum < 0.095 && Math.max(R, G, B) - Math.min(R, G, B) < 12;
        if (isBackdrop) continue;

        const fd = Math.hypot((c - fcx) / fwx, (r - fcy) / fhy);
        const hair = fd > 1.0 && lum < 0.28 && ny < 0.68 ? clamp((fd - 1.0) * 1.3, 0, 1) : 0;

        const toneLum = Math.pow(clamp((lum - 0.05) / 0.92, 0, 1), 0.78);
        const ch = RAMP[clamp(Math.round((0.18 + 0.82 * toneLum) * (RAMP.length - 1)), 1, RAMP.length - 1)];

        const m = Math.max(R, G, B, 1);
        const sat = 1.12, grey = (R + G + B) / 3;
        let rr = grey + (R - grey) * sat, gg = grey + (G - grey) * sat, bb = grey + (B - grey) * sat;
        const mm = Math.max(rr, gg, bb, 1);
        const val = Math.min(255, Math.max(m * 1.28 + 32, 68 + 187 * toneLum)) * (0.45 + 0.55 * edgeFade);
        rr = clamp((rr / mm) * val, 0, 255) | 0;
        gg = clamp((gg / mm) * val, 0, 255) | 0;
        bb = clamp((bb / mm) * val, 0, 255) | 0;

        const cell = {
          c, r, R, G, B,
          lum: toneLum,
          fade: edgeFade,
          hair,
          body: ny,
          ch,
          phase: hash(c, r, 3) * 6.283,
          color: `rgb(${rr},${gg},${bb})`,
        };
        specimenCells.push(cell);
        specimenGrid[r][c] = cell;
      }
    }

    specimenEyes = SPECIMEN_EYES.map((e) => {
      const cx = e.x * cCols, cy = e.y * cRows, rx = (e.w * cCols) / 2, ry = Math.max((e.h * cRows) / 2, 1.3);
      const list = [];
      for (let r = Math.floor(cy - ry); r <= Math.ceil(cy + ry); r++) {
        for (let c = Math.floor(cx - rx); c <= Math.ceil(cx + rx); c++) {
          const cell = specimenGrid[r] && specimenGrid[r][c];
          if (!cell) continue;
          const u = (c - cx) / rx, v = (r - cy) / ry;
          if (u * u + v * v <= 1) { cell.eye = { u, v }; list.push(cell); }
        }
      }
      const lid = specimenGrid[Math.round(cy - ry - 1.5)]?.[Math.round(cx)] || list[0];
      for (const cell of list) cell.eye.lid = lid;
      return { cells: list, cx, cy, rx, ry };
    });
  }

  function buildSpecimenCells() {
    if (!specimenCanvas) return;
    const isAscii = style === "ascii";
    if (specimenMeta) {
      specimenMeta.textContent = isAscii ? "ASCII · 8.5px grid" : "Halftone · 5.5px pitch";
    }
    for (const btn of modeButtons) {
      btn.classList.toggle("is-active", btn.dataset.mode === style);
    }
    loadSpecimenSource(populateSpecimenCells);
  }

  let specimenLast = performance.now();
  const specimenGaze = { x: 0, y: 0 };
  function tickSpecimen(now) {
    if (!welcome || welcome.hidden || !specimenCanvas) { specimenRaf = 0; return; }
    specimenRaf = requestAnimationFrame(tickSpecimen);
    const dt = clamp((now - specimenLast) / 1000, 0.001, 0.05);
    specimenLast = now;

    const rect = specimenCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (rect.bottom < 0 || rect.top > window.innerHeight) return;   // scrolled out of view: skip drawing
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.round(rect.width * dpr), ph = Math.round(rect.height * dpr);
    if (specimenCanvas.width !== pw || specimenCanvas.height !== ph) {
      specimenCanvas.width = pw;
      specimenCanvas.height = ph;
    }

    const sctx = specimenCanvas.getContext("2d");
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = rect.width, H = rect.height;
    const dark = theme === "dark";

    sctx.fillStyle = dark ? "#0f0f10" : "#efe9df";
    sctx.fillRect(0, 0, W, H);
    if (!specimenCells.length) return;

    const follow = 1 - Math.exp(-8 * dt);
    const pFollow = 1 - Math.exp(-5 * dt);
    const gFollow = 1 - Math.exp(-5 * dt);
    specimenPointer.sx += (specimenPointer.x - specimenPointer.sx) * follow;
    specimenPointer.sy += (specimenPointer.y - specimenPointer.sy) * follow;
    specimenPointer.pres += ((specimenPointer.active ? 1 : 0) - specimenPointer.pres) * pFollow;

    const t = reduceMotion ? 0 : now / 1000;
    const breathe = reduceMotion ? 0 : Math.sin(t * 1.25);
    const blink = reduceMotion ? 0 : blinkAmount(t);
    const cw = W / specimenGridW, ch = H / specimenGridH;
    const mx = specimenPointer.sx * W, my = specimenPointer.sy * H;
    const R = Math.min(W, H) * 0.28, R2 = R * R;
    const isAscii = style === "ascii";

    const targetGX = clamp((specimenPointer.sx - 0.5) * 2.2, -1, 1) * specimenPointer.pres;
    const targetGY = clamp((specimenPointer.sy - 0.35) * 2.2, -1, 1) * specimenPointer.pres;
    specimenGaze.x += (targetGX - specimenGaze.x) * gFollow;
    specimenGaze.y += (targetGY - specimenGaze.y) * gFollow;
    const gx = Math.round(specimenGaze.x), gy = Math.round(specimenGaze.y);
    const lidLine = -1 + 2.2 * blink;

    if (isAscii) {
      sctx.font = `bold ${Math.max(8, ch * 1.18)}px ${FONT}`;
      sctx.textBaseline = "middle";
      sctx.textAlign = "center";
    }

    for (const cell of specimenCells) {
      let x = (cell.c + 0.5) * cw;
      let y = (cell.r + 0.5) * ch;
      const lower = smooth(0.5, 1, cell.body);
      y -= breathe * 2.2 * lower;
      x += (x - W * 0.5) * 0.005 * breathe * lower;

      if (cell.hair && !reduceMotion) {
        const gust = Math.pow(0.5 + 0.5 * Math.sin(t * 1.15 + cell.phase - cell.r * 0.1), 2);
        x += gust * cell.hair * cw * 0.45;
      }

      let boost = 0;
      if (specimenPointer.pres > 0.01) {
        const dx = x - mx, dy = y - my, d2 = dx * dx + dy * dy;
        if (d2 < R2) {
          const d = Math.sqrt(d2) || 1;
          const f = Math.pow(1 - d2 / R2, 2) * specimenPointer.pres;
          const wave = Math.sin(d * 0.16 - t * 5);
          x += (dx / d) * wave * f * 2.2;
          y += (dy / d) * wave * f * 2.2;
          boost = Math.max(0, wave) * f;
        }
      }

      let drawCh = cell.ch;
      let drawColor = cell.color;
      let drawLum = cell.lum;

      if (cell.eye) {
        const src = specimenGrid[cell.r - gy]?.[cell.c - gx];
        if (src && src.eye && Math.abs(cell.eye.u) < 0.85) {
          drawCh = src.ch; drawColor = src.color; drawLum = src.lum;
        }
        const lid = cell.eye.lid;
        if (lid && cell.eye.v < lidLine - 0.35) {
          drawCh = lid.ch; drawColor = lid.color; drawLum = lid.lum;
        } else if (cell.eye.v < lidLine + 0.35 && blink > 0.05) {
          drawCh = "-"; drawColor = dark ? "#2a2420" : "#1f1b16"; drawLum = 0.15;
        }
      }

      if (dark) {
        sctx.fillStyle = boost > 0.15 ? "#f5d7bd" : drawColor;
      } else {
        const lum = clamp(1 - drawLum * 0.85, 0.12, 0.82);
        const shade = (lum * 255) | 0;
        sctx.fillStyle = boost > 0.15 ? "#b4692e" : `rgb(${shade},${Math.max(0, shade - 6)},${Math.max(0, shade - 12)})`;
      }

      if (isAscii) {
        sctx.fillText(drawCh, x, y);
      } else {
        const sizeTone = dark ? Math.pow(drawLum, 0.56) : Math.pow(1 - drawLum * 0.75, 0.85);
        const rad = Math.min(cw, ch) * (0.14 + 0.38 * sizeTone) * (0.45 + 0.55 * cell.fade) * (1 + boost * 0.25);
        if (rad < 0.3) continue;
        sctx.beginPath();
        sctx.arc(x, y, rad, 0, 6.2832);
        sctx.fill();
      }
    }
  }

  function startSpecimen() {
    if (!specimenCanvas || specimenRaf) return;
    buildSpecimenCells();
    specimenLast = performance.now();
    specimenRaf = requestAnimationFrame(tickSpecimen);
  }

  function stopSpecimen() {
    if (specimenRaf) {
      cancelAnimationFrame(specimenRaf);
      specimenRaf = 0;
    }
  }

  if (specimenCanvas) {
    specimenCanvas.addEventListener("pointermove", (e) => {
      const r = specimenCanvas.getBoundingClientRect();
      specimenPointer.x = clamp((e.clientX - r.left) / r.width, 0, 1);
      specimenPointer.y = clamp((e.clientY - r.top) / r.height, 0, 1);
      specimenPointer.active = true;
    });
    specimenCanvas.addEventListener("pointerleave", () => {
      specimenPointer.active = false;
    });
  }

  for (const btn of modeButtons) {
    btn.addEventListener("click", () => {
      const next = btn.dataset.mode === "ascii" ? "ascii" : "dots";
      if (style === next) return;
      style = next;
      try { localStorage.setItem("ascii-style", style); } catch (err) { /* storage blocked */ }
      buildSpecimenCells();
    });
  }

  const picker = document.getElementById("picker");
  if (picker) picker.addEventListener("change", () => { loadFile(picker.files[0]); picker.value = ""; });

  // ---------- Set-up mode (press C): click left eye, right eye, chin ----------
  let calib = null;
  const CALIB_STEPS = ["the centre of the eye on the <b>left</b> of the screen",
                       "the centre of the eye on the <b>right</b> of the screen",
                       "the <b>bottom of the chin</b>"];
  function startCalib() {
    if (!image) return;
    calib = { pts: [] };
    animTime = 60;
    showToast(`Set-up 1/3: ${tapWord} ${CALIB_STEPS[0]}. <span class="dim">(${touch ? "tap Cancel below to stop" : "Esc to cancel"})</span>`);
  }
  function calibClick(x, y) {
    calib.pts.push([(x - offsetX) / (cols * cellW), (y - offsetY) / (rows * cellH)]);
    const n = calib.pts.length;
    if (n < 3) { showToast(`Set-up ${n + 1}/3: ${tapWord} ${CALIB_STEPS[n]}.`); return; }
    const [[lx, ly], [rx, ry], [, chinY]] = calib.pts;
    const dx = Math.max(Math.abs(rx - lx), 0.06), eyeY = (ly + ry) / 2, aspect = image.width / image.height;
    const r3 = (v) => Math.round(v * 1000) / 1000;
    const ew = r3(dx * 0.45), eh = r3(dx * 0.45 * aspect * 0.42);
    const eyesSet = [{ x: r3(lx), y: r3(ly), w: ew, h: eh }, { x: r3(rx), y: r3(ry), w: ew, h: eh }];
    const chinDist = Math.max(chinY - eyeY, dx * aspect * 0.75);
    const faceSet = { x: r3((lx + rx) / 2), y: r3(eyeY + chinDist * 0.25), w: r3(Math.max(dx * 1.12, 0.1)), h: r3(chinDist * 0.83) };
    settings = Object.assign({}, settings, { eyes: eyesSet, face: faceSet });
    calib = null;
    build();
    const code = `eyes: [\n    ${JSON.stringify(eyesSet[0])},\n    ${JSON.stringify(eyesSet[1])}\n  ],\n  face: ${JSON.stringify(faceSet)},`
      .replace(/"(\w+)":/g, "$1: ").replace(/,(?=\w)/g, ", ");
    if (navigator.clipboard) navigator.clipboard.writeText(code).catch(() => {});
    showToast(`Eye tracking and blinking enabled. Paste into <b>my-portrait.js</b> (or portrait.js) to keep:<pre>${code}</pre><span class="dim">${touch ? "Tap anywhere to dismiss" : "Press D to verify alignment · Click anywhere to dismiss"}</span>`);
    calib = { done: true };
  }

  // ---------- Interaction ----------
  const setMouse = (x, y) => {
    if (!mouse.active && mouse.presence < 0.05) { mouse.sx = x; mouse.sy = y; }
    mouse.x = x; mouse.y = y; mouse.active = true;
  };
  window.addEventListener("pointermove", (e) => setMouse(e.clientX, e.clientY));
  document.addEventListener("pointerleave", () => { mouse.active = false; });
  window.addEventListener("blur", () => { mouse.active = false; });
  window.addEventListener("pointerdown", (e) => {
    if (e.target.closest && e.target.closest("#welcome, #toast pre, #toolbar")) return;
    if (calib && calib.done) { calib = null; showToast(""); return; }
    if (calib) { calibClick(e.clientX, e.clientY); return; }
    setMouse(e.clientX, e.clientY);
    ripples.push({ x: e.clientX, y: e.clientY, t: animTime });
  });

  document.addEventListener("visibilitychange", () => {
    // Animation time only advances while frames run, so just restart the frame delta.
    if (!document.hidden) lastNow = performance.now();
  });

  // ---------- Actions: one place for keyboard shortcuts and their buttons ----------
  const flash = (html, ms = 1800) => {
    if (calib) return;
    showToast(html);
    clearTimeout(paletteToastTimer);
    paletteToastTimer = setTimeout(() => { if (!calib) showToast(""); }, ms);
  };
  const needPhoto = (what) => flash(`Choose a photo first, then ${touch ? "tap" : "use"} <b>${what}</b>`, 2600);

  // Save the current frame. On phones this opens the share sheet (Save Image / Photos);
  // elsewhere it downloads a PNG. The image is built synchronously so the share call still
  // counts as part of the tap (browsers refuse to share outside a user gesture).
  function saveFrame() {
    const dpr = canvas.width / window.innerWidth;
    const out = document.createElement("canvas");
    out.width = Math.round(stage.w * dpr); out.height = Math.round(stage.h * dpr);
    out.getContext("2d").drawImage(canvas, stage.x * dpr, stage.y * dpr, out.width, out.height, 0, 0, out.width, out.height);
    const name = "animated-ascii-portrait.png";
    const dataUrl = out.toDataURL("image/png");
    if (touch && navigator.canShare) {
      const bytes = atob(dataUrl.split(",")[1]);
      const buf = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) buf[i] = bytes.charCodeAt(i);
      const file = new File([buf], name, { type: "image/png" });
      if (navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: "My portrait" }).catch(() => { /* closed or refused */ });
        return;
      }
    }
    const a = document.createElement("a");
    a.download = name; a.href = dataUrl; a.click();
    flash("Frame saved as <b>animated-ascii-portrait.png</b>");
  }

  function runAction(k) {
    if (k === "t") {
      theme = theme === "dark" ? "paper" : "dark";
      try { localStorage.setItem("ascii-theme", theme); } catch (err) { /* storage blocked */ }
      applyTheme();
    }
    if (k === "s") {
      if (image) saveFrame(); else needPhoto("Save frame");
    }
    if (k === "p") {
      if (!image) { needPhoto("Palette"); return; }
      if (theme !== "dark") { flash(`Palettes work in the dark theme. ${touch ? "Tap <b>Theme</b>" : "Press <b>T</b>"} to switch back`, 2600); return; }
      paletteIndex = clampIndex(paletteIndex + 1);
      try { localStorage.setItem("ascii-palette-v2", String(paletteIndex)); } catch (err) { /* storage blocked */ }
      applyTheme();
      flash(`Palette: <b>${PALETTES[paletteIndex].name}</b> <span class="dim">${paletteIndex + 1}/${PALETTES.length} · ${touch ? "tap again for next" : "P for next"}</span>`);
    }
    if (k === "r" && image) { needsStartReset = true; }
    if (k === "m") {
      style = style === "dots" ? "ascii" : "dots";
      try { localStorage.setItem("ascii-style", style); } catch (err) { /* storage blocked */ }
      if (!image && welcome && !welcome.hidden) {
        buildSpecimenCells();
        return;
      }
      if (image) {
        build();
        needsStartReset = true;
        flash(`Style: <b>${style === "dots" ? "Halftone dots" : "ASCII characters"}</b>${touch ? "" : ' <span class="dim">M to switch</span>'}`);
      }
    }
    if (k === "d" && image) debug = !debug;
    if (k === "c") {
      if (image) startCalib(); else needPhoto("Set up eyes");
    }
    if (k === "escape" && calib) { calib = null; showToast(""); }
    if (k === "new" && picker) picker.click();
  }

  window.addEventListener("keydown", (e) => {
    if (e.target.closest && e.target.closest("input, textarea, select, [contenteditable]")) return;
    runAction(e.key.toLowerCase());
  });

  // Buttons: home screen shortcut chips and the portrait toolbar.
  document.addEventListener("click", (e) => {
    const btn = e.target.closest && e.target.closest("[data-action]");
    if (!btn) return;
    e.preventDefault();
    if (calib && calib.done) { calib = null; showToast(""); }   // a finished set-up message closes on any button
    // The toolbar's eyes button becomes Cancel while setting up.
    const action = btn.dataset.action === "c" && calib && !calib.done ? "escape" : btn.dataset.action;
    runAction(action);
  });

  // Toolbar state: shown with a photo, Cancel while setting up, Palette dimmed in Paper theme.
  const toolbar = document.getElementById("toolbar");
  let toolbarState = "";
  function syncToolbar() {
    if (!toolbar) return;
    const on = !!image && !!welcome && welcome.hidden;
    const setting = !!calib && !calib.done;
    const next = `${on}|${setting}|${theme}`;
    if (next === toolbarState) return;
    toolbarState = next;
    toolbar.hidden = !on;
    document.body.classList.toggle("has-toolbar", on);
    toolbar.classList.toggle("is-calibrating", setting);
    const pal = toolbar.querySelector('[data-action="p"]');
    if (pal) pal.setAttribute("aria-disabled", theme === "dark" ? "false" : "true");
  }

  let paletteToastTimer;
  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      build();
      if (welcome && !welcome.hidden) buildSpecimenCells();
    }, 150);
  });

  build();
  document.body.dataset.theme = theme;
  if (window.PORTRAIT_SRC) {
    load(window.PORTRAIT_SRC, null, null, loadFailed);
  } else if (welcome) {
    welcome.hidden = false;
    startSpecimen();
  }
  requestAnimationFrame(frame);
})();
