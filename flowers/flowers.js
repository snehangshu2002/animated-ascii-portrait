// Fuzzy Bloom: turns one of the bundled flower cut-outs (samples/) into an animated, fuzzy,
// glowing light drawing. Plain Canvas 2D plus a small WebGL pass for the petal sway, no libraries.
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const stage = $('stage');
  const ctx = stage.getContext('2d');

  const MAX_SIDE = 1000;        // images are downscaled to this before analysis
  const INTRO_MS = 2400;        // length of the "appear" animation
  const params = new URLSearchParams(location.search);
  const EMBED = params.has('embed');   // bare live preview (the intro's specimen panel): flower only, no UI

  // The flowers on offer. Each is a transparent WebP cut-out in samples/, listed in samples/flowers.js.
  const FLOWERS = window.FLOWERS || [];
  // ?embed&src=<cut-out>: the home page's 3D scene shows its own bouquet with the fibre effect.
  // Only plain relative paths to an image are accepted.
  const customSrc = EMBED && params.get('src');
  if (customSrc && /^[\w./-]+\.(webp|png)$/.test(customSrc) && !customSrc.includes('//')) {
    FLOWERS.unshift({ id: 'custom', name: 'Bouquet', src: customSrc });
  }
  const CLEAR = EMBED && params.has('transparent');   // no black backdrop, for overlaying on a page
  let current = -1;             // index into FLOWERS of the flower on screen

  const settings = { fuzz: 0.65, sway: 0.6, glow: 0.45 };
  let S = null;                 // the prepared flower (null until an image is loaded)
  let view = { s: 1, tx: 0, ty: 0 };
  let dpr = 1;
  let pointer = null;           // pointer position in image coordinates

  // Small offscreen canvases used for a cheap bloom/glow (downscale, then upscale smoothly).
  const g1 = document.createElement('canvas'), g1c = g1.getContext('2d');
  const g2 = document.createElement('canvas'), g2c = g2.getContext('2d');

  // ---------------------------------------------------------------- UI

  let toastTimer = 0;
  function toast(msg, ms = 5000) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    if (ms > 0) toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }
  const hideToast = () => { clearTimeout(toastTimer); $('toast').hidden = true; };

  // Flower picker on the intro: one tile per flower. The live preview shows the first one.
  if ($('preview-name') && FLOWERS[0]) $('preview-name').textContent = `Live · ${FLOWERS[0].name}`;
  const grid = $('flower-grid');
  if (grid) {
    FLOWERS.forEach((f, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'flower-tile';
      b.innerHTML = `<span class="flower-thumb"><img src="${f.thumb}" alt="" width="96" height="96" loading="lazy" decoding="async"></span><span class="flower-name">${f.name}</span>`;
      b.addEventListener('click', () => showFlower(i));
      grid.appendChild(b);
    });
  }
  $('prev').addEventListener('click', () => showFlower((current - 1 + FLOWERS.length) % FLOWERS.length));
  $('next').addEventListener('click', () => showFlower((current + 1) % FLOWERS.length));
  $('all').addEventListener('click', showIntro);
  window.addEventListener('keydown', (e) => {
    if (EMBED || !$('intro').hidden || e.target.closest('input')) return;
    if (e.key === 'ArrowRight') $('next').click();
    else if (e.key === 'ArrowLeft') $('prev').click();
    else if (e.key === 'Escape') showIntro();
  });

  for (const key of ['fuzz', 'sway', 'glow']) {
    const el = $(key);
    const sync = () => { settings[key] = el.value / 100; };
    el.addEventListener('input', sync);
    sync();
  }

  stage.addEventListener('pointermove', (e) => {
    pointer = { x: (e.clientX - view.tx) / view.s, y: (e.clientY - view.ty) / view.s };
  });
  stage.addEventListener('pointerleave', () => { pointer = null; });

  // ---------------------------------------------------------------- loading

  function showFlower(i) {
    const f = FLOWERS[i];
    if (!f) return;
    current = i;
    hideToast();
    if (!EMBED) {
      $('flower-label').textContent = f.name;
      const url = new URL(location.href);
      url.searchParams.set('flower', f.id);
      history.replaceState(null, '', url);
    }
    const img = new Image();
    img.onload = () => i === current && prepare(img).catch((err) => { console.error(err); toast('Something went wrong drawing that flower.'); });
    img.onerror = () => toast(`Couldn't load the ${f.name.toLowerCase()} image.`);
    img.src = f.src;
  }

  // Back to the picker: stop drawing the flower and bring the live preview back.
  function showIntro() {
    if (recorder) stopRec();
    $('intro').hidden = false;
    $('bar').hidden = true;
    const url = new URL(location.href);
    url.searchParams.delete('flower');
    history.replaceState(null, '', url);
    startPreview();
  }

  // The intro's specimen panel is this same page in ?embed mode. It is only loaded here, never
  // inside the embedded copy itself, so the iframe can't nest.
  function startPreview() {
    const frame = $('preview');
    if (frame && !frame.getAttribute('src')) frame.src = frame.dataset.src;
  }
  function stopPreview() {
    const frame = $('preview');
    if (!frame || !frame.getAttribute('src')) return;
    const fresh = frame.cloneNode();
    fresh.removeAttribute('src');
    frame.replaceWith(fresh);
  }

  function smoothstep(a, b, x) {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }

  // Separable box blur on a Float32Array (radius r), used to get smooth edge normals.
  function boxBlur(src, W, H, r) {
    const tmp = new Float32Array(W * H), out = new Float32Array(W * H);
    const n = 2 * r + 1;
    for (let y = 0; y < H; y++) {
      let acc = 0;
      const row = y * W;
      for (let x = -r; x <= r; x++) acc += src[row + Math.min(W - 1, Math.max(0, x))];
      for (let x = 0; x < W; x++) {
        tmp[row + x] = acc / n;
        acc += src[row + Math.min(W - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < W; x++) {
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += tmp[Math.min(H - 1, Math.max(0, y)) * W + x];
      for (let y = 0; y < H; y++) {
        out[y * W + x] = acc / n;
        acc += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x];
      }
    }
    return out;
  }

  // Distance (px) from each foreground pixel to the nearest background pixel (chamfer 1/√2).
  function insideDistance(mask, W, H) {
    const d = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) d[i] = mask[i] >= 0.5 ? 1e9 : 0;
    const D = Math.SQRT2;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let v = d[i];
      if (!v) continue;
      if (x > 0) v = Math.min(v, d[i - 1] + 1);
      if (y > 0) {
        v = Math.min(v, d[i - W] + 1);
        if (x > 0) v = Math.min(v, d[i - W - 1] + D);
        if (x < W - 1) v = Math.min(v, d[i - W + 1] + D);
      }
      d[i] = v;
    }
    for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
      const i = y * W + x;
      let v = d[i];
      if (!v) continue;
      if (x < W - 1) v = Math.min(v, d[i + 1] + 1);
      if (y < H - 1) {
        v = Math.min(v, d[i + W] + 1);
        if (x < W - 1) v = Math.min(v, d[i + W + 1] + D);
        if (x > 0) v = Math.min(v, d[i + W - 1] + D);
      }
      d[i] = v;
    }
    for (let i = 0; i < W * H; i++) if (d[i] >= 1e9) d[i] = 0;
    return d;
  }

  // ---------------------------------------------------------------- sway (petal motion)

  // Smooth displacement field. The same formula runs in the WebGL shader below (for the
  // image) and in drawFibres (for the fibres), so fibres stay attached to their petals.
  const swayX = (x, y, t, k) => Math.sin(y * k * 0.9 + x * k * 0.3 + t * 1.3) + 0.5 * Math.sin(x * k * 1.7 - t * 2.1);
  const swayY = (x, y, t, k) => Math.sin(x * k * 0.8 + t * 1.1 + 1.7) + 0.5 * Math.sin(y * k * 1.5 + t * 1.9 + 0.5);

  const WARP_VS = `attribute vec2 pos; varying vec2 vUv;
    void main() { vUv = pos * 0.5 + 0.5; gl_Position = vec4(pos, 0.0, 1.0); }`;
  const WARP_FS = `precision highp float;
    varying vec2 vUv;
    uniform sampler2D img, wmap;
    uniform vec2 size;
    uniform float t, amp, k;
    void main() {
      vec2 p = vec2(vUv.x, 1.0 - vUv.y) * size;          // image pixels, y down
      float w = texture2D(wmap, p / size).r;
      vec2 d = vec2(
        sin(p.y * k * 0.9 + p.x * k * 0.3 + t * 1.3) + 0.5 * sin(p.x * k * 1.7 - t * 2.1),
        sin(p.x * k * 0.8 + t * 1.1 + 1.7) + 0.5 * sin(p.y * k * 1.5 + t * 1.9 + 0.5));
      gl_FragColor = texture2D(img, (p - amp * w * d) / size);
    }`;

  // Renders the cut-out with the sway applied, into a W×H WebGL canvas. Returns null without WebGL.
  function createWarp(cut, swayMap, W, H) {
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const gl = canvas.getContext('webgl', { premultipliedAlpha: true, preserveDrawingBuffer: true });
    if (!gl) return null;
    const shader = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      return sh;
    };
    try {
      const prog = gl.createProgram();
      gl.attachShader(prog, shader(gl.VERTEX_SHADER, WARP_VS));
      gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, WARP_FS));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      gl.useProgram(prog);

      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, 'pos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

      const texture = (unit) => {
        const tex = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      };
      texture(0);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cut);
      texture(1);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      const w8 = new Uint8Array(W * H);
      for (let i = 0; i < W * H; i++) w8[i] = Math.round(Math.min(1, swayMap[i]) * 255);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, W, H, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, w8);

      gl.uniform1i(gl.getUniformLocation(prog, 'img'), 0);
      gl.uniform1i(gl.getUniformLocation(prog, 'wmap'), 1);
      gl.uniform2f(gl.getUniformLocation(prog, 'size'), W, H);
      const uT = gl.getUniformLocation(prog, 't');
      const uAmp = gl.getUniformLocation(prog, 'amp');
      const uK = gl.getUniformLocation(prog, 'k');
      gl.viewport(0, 0, W, H);
      return {
        canvas,
        render(t, amp, k) {
          gl.uniform1f(uT, t); gl.uniform1f(uAmp, amp); gl.uniform1f(uK, k);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        },
        dispose() { const ext = gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); },
      };
    } catch (err) {
      console.warn('Petal sway unavailable (WebGL):', err);
      return null;
    }
  }

  async function prepare(img) {
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const W = Math.max(1, Math.round(img.naturalWidth * scale));
    const H = Math.max(1, Math.round(img.naturalHeight * scale));
    const cut = document.createElement('canvas');
    cut.width = W; cut.height = H;
    const cc = cut.getContext('2d', { willReadFrequently: true });
    cc.drawImage(img, 0, 0, W, H);
    const id = cc.getImageData(0, 0, W, H);
    const d = id.data;
    const N = W * H;
    const mask = new Float32Array(N);

    // 1) Foreground mask: the cut-out's own transparency.
    for (let i = 0; i < N; i++) mask[i] = d[i * 4 + 3] / 255;

    // 2) Bounding box of the flower.
    let fg = 0, x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (mask[y * W + x] < 0.5) continue;
      fg++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (fg < N * 0.005 || fg > N * 0.95) {
      toast("Couldn't find a flower in that image.");
      return;
    }

    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const unit = Math.max(bw, bh) / 700;   // fibre lengths scale with the flower's size

    // 3) Edge points with outward normals from the gradient of a blurred mask.
    const blurred = boxBlur(mask, W, H, Math.max(2, Math.round(3 * unit)));
    const edges = [];
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (mask[i] < 0.5) continue;
      if (mask[i - 1] >= 0.5 && mask[i + 1] >= 0.5 && mask[i - W] >= 0.5 && mask[i + W] >= 0.5) continue;
      const gx = blurred[i + 1] - blurred[i - 1];
      const gy = blurred[i + W] - blurred[i - W];
      const g = Math.hypot(gx, gy);
      if (g < 1e-4) continue;
      edges.push(x, y, -gx / g, -gy / g);
    }
    const edgeCount = edges.length / 4;
    if (edgeCount < 20) { toast("Couldn't find the flower's outline in that image."); return; }

    // 3b) Sway weights: thin parts (petals, leaves, stem tips) move, thick flower centres stay put.
    const depth = insideDistance(mask, W, H);
    let dmax = 1;
    for (let i = 0; i < N; i++) if (depth[i] > dmax) dmax = depth[i];
    const wraw = new Float32Array(N);
    for (let i = 0; i < N; i++) wraw[i] = mask[i] < 0.5 ? 1 : 1 - smoothstep(0, dmax * 0.6, depth[i]);
    const br = Math.max(3, Math.round(10 * unit));
    const swayMap = boxBlur(boxBlur(wraw, W, H, br), W, H, br);
    const swayAtPx = (x, y) => swayMap[Math.min(H - 1, Math.max(0, Math.round(y))) * W + Math.min(W - 1, Math.max(0, Math.round(x)))];

    // Reference colours come from the original (un-masked) pixels.
    const src = d;
    const colourAt = (x, y) => {
      const xi = Math.min(W - 1, Math.max(0, Math.round(x)));
      const yi = Math.min(H - 1, Math.max(0, Math.round(y)));
      const j = (yi * W + xi) * 4;
      return [src[j], src[j + 1], src[j + 2], mask[yi * W + xi]];
    };

    // 4) Fibres. Count scales with the screen so phones stay smooth.
    const area = innerWidth * innerHeight;
    const cap = Math.round(Math.min(11000, Math.max(2500, area / 100)));
    const count = Math.min(cap, Math.max(edgeCount, Math.round(edgeCount * 2.5)));

    const tmp = [];
    for (let k = 0; k < count; k++) {
      const e = (Math.random() * edgeCount | 0) * 4;
      const ex = edges[e], ey = edges[e + 1], nx = edges[e + 2], ny = edges[e + 3];
      const inset = (0.5 + Math.random() * 3.5) * unit;
      const sx = ex - nx * inset, sy = ey - ny * inset;
      // Sample colour a little inside the petal to avoid background-blended edge pixels.
      let [r, g, b, m] = colourAt(ex - nx * 4 * unit, ey - ny * 4 * unit);
      if (m < 0.5) [r, g, b] = colourAt(ex, ey);
      const w = 0.3 + Math.random() * 0.5;          // how much the fibre is washed towards white
      r = r + (255 - r) * w; g = g + (255 - g) * w; b = b + (255 - b) * w;
      const q = (v) => Math.min(255, ((v >> 5) << 5) + 16);
      const key = (q(r) << 16) | (q(g) << 8) | q(b);
      const gauss = (Math.random() + Math.random() + Math.random() - 1.5) * 0.9;
      let len = unit * (3 + 18 * Math.pow(Math.random(), 1.7));
      if (Math.random() < 0.07) len *= 2.2;
      tmp.push({
        key, x: sx, y: sy,
        a: Math.atan2(ny, nx) + gauss * 0.55,
        len,
        ph: Math.random() * Math.PI * 2,
        fq: 0.6 + Math.random() * 1.6,
        c: (Math.random() - 0.5) * 0.7,
        keep: Math.random(),
        w: swayAtPx(sx, sy),
      });
    }
    tmp.sort((p, q) => p.key - q.key);
    const F = {
      x: new Float32Array(count), y: new Float32Array(count), a: new Float32Array(count),
      len: new Float32Array(count), ph: new Float32Array(count), fq: new Float32Array(count),
      c: new Float32Array(count), keep: new Float32Array(count), w: new Float32Array(count),
    };
    const buckets = [];
    for (let i = 0; i < count; i++) {
      const f = tmp[i];
      F.x[i] = f.x; F.y[i] = f.y; F.a[i] = f.a; F.len[i] = f.len;
      F.ph[i] = f.ph; F.fq[i] = f.fq; F.c[i] = f.c; F.keep[i] = f.keep; F.w[i] = f.w;
      const last = buckets[buckets.length - 1];
      if (last && last.key === f.key) last.end = i + 1;
      else buckets.push({
        key: f.key, start: i, end: i + 1,
        style: `rgba(${f.key >> 16},${(f.key >> 8) & 255},${f.key & 255},0.62)`,
      });
    }

    if (S && S.warp) S.warp.dispose();
    S = {
      cut, W, H, unit, F, count, buckets,
      box: { x: x0, y: y0, w: bw, h: bh },
      born: performance.now(),
      swayK: (2 * Math.PI) / (0.6 * Math.max(bw, bh)),     // one sway "wave" spans ~60% of the flower
      warp: createWarp(cut, swayMap, W, H),
    };
    if (params.has('debug')) window.__bloom = S;
    layout();
    if (EMBED) return;
    $('intro').hidden = true;
    $('bar').hidden = false;
    stopPreview();                          // the intro's live preview isn't visible now
  }

  // ---------------------------------------------------------------- layout

  function layout() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    stage.width = Math.round(innerWidth * dpr);
    stage.height = Math.round(innerHeight * dpr);
    g1.width = Math.max(1, stage.width >> 2); g1.height = Math.max(1, stage.height >> 2);
    g2.width = Math.max(1, stage.width >> 4); g2.height = Math.max(1, stage.height >> 4);
    if (!S) return;
    const pad = 40 * S.unit;               // room for fibres sticking out
    const bw = S.box.w + pad * 2, bh = S.box.h + pad * 2;
    const reserveBottom = EMBED ? 0 : innerWidth < 600 ? 150 : 90;   // keep the flower clear of the control bar
    const availW = innerWidth * 0.94, availH = (innerHeight - reserveBottom) * 0.96;
    const s = Math.min(availW / bw, availH / bh);
    const cx = S.box.x + S.box.w / 2, cy = S.box.y + S.box.h / 2;
    view = { s, tx: innerWidth / 2 - cx * s, ty: (innerHeight - reserveBottom) / 2 + 8 - cy * s };
  }
  window.addEventListener('resize', layout);

  // ---------------------------------------------------------------- fibres

  function drawFibres(t, grow, amp) {
    const F = S.F;
    const dens = Math.min(1, settings.fuzz / 0.65);
    const lenMul = grow * (0.35 + 0.65 * Math.min(1.6, settings.fuzz / 0.65));
    if (dens <= 0) return;
    const wx = 0.18 * Math.sin(t * 0.55) + 0.07 * Math.sin(t * 1.7 + 1.3);
    const wy = 0.06 * Math.sin(t * 0.8 + 0.4);
    const R = 70 * S.unit, R2 = R * R;
    const px = pointer ? pointer.x : -1e9, py = pointer ? pointer.y : -1e9;
    const k = S.swayK;

    ctx.lineWidth = 0.75 / view.s;
    for (const b of S.buckets) {
      ctx.strokeStyle = b.style;
      ctx.beginPath();
      for (let i = b.start; i < b.end; i++) {
        if (F.keep[i] > dens) continue;
        const fx = F.x[i], fy = F.y[i], aw = amp * F.w[i];
        const x0 = fx + aw * swayX(fx, fy, t, k), y0 = fy + aw * swayY(fx, fy, t, k);
        const ph = F.ph[i], fq = F.fq[i];
        const L = F.len[i] * lenMul * (0.82 + 0.18 * Math.sin(t * 2.3 * fq + ph));
        const a = F.a[i] + 0.2 * Math.sin(t * fq + ph);
        const ca = Math.cos(a), sa = Math.sin(a);
        let x1 = x0 + (ca + wx) * L, y1 = y0 + (sa + wy) * L;
        const dx = x0 - px, dy = y0 - py, dd = dx * dx + dy * dy;
        if (dd < R2) {
          const dist = Math.sqrt(dd) || 1, k = (1 - dist / R) * 1.6;
          x1 += (dx / dist) * k * L; y1 += (dy / dist) * k * L;
        }
        const c = F.c[i] * L;
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo((x0 + x1) / 2 - sa * c, (y0 + y1) / 2 + ca * c, x1, y1);
      }
      ctx.stroke();
    }
  }

  // ---------------------------------------------------------------- main loop

  function frame(now) {
    requestAnimationFrame(frame);
    const t = now / 1000;
    if (!S || (!EMBED && !$('intro').hidden)) return;   // nothing to draw, or hidden behind the picker

    const p = Math.min(1, (now - S.born) / INTRO_MS);
    const ease = 1 - Math.pow(1 - p, 3);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    if (CLEAR) ctx.clearRect(0, 0, stage.width, stage.height);
    else { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, stage.width, stage.height); }

    ctx.setTransform(dpr * view.s, 0, 0, dpr * view.s, dpr * view.tx, dpr * view.ty);
    // Whole bouquet rocks gently around the bottom of the stems, like a breeze.
    const rock = settings.sway * (0.03 * Math.sin(t * 0.6) + 0.01 * Math.sin(t * 1.4 + 0.8));
    const pivX = S.box.x + S.box.w / 2, pivY = S.box.y + S.box.h;
    ctx.translate(pivX, pivY); ctx.rotate(rock); ctx.translate(-pivX, -pivY);

    const amp = 9 * S.unit * settings.sway;     // petal sway, in image pixels
    let img = S.cut;
    if (S.warp && amp > 0) { S.warp.render(t, amp, S.swayK); img = S.warp.canvas; }
    ctx.globalAlpha = 0.15 + 0.85 * ease;
    ctx.drawImage(img, 0, 0);
    ctx.globalAlpha = 1;

    drawFibres(t, 0.05 + 0.95 * ease, amp);

    // Glow: blur by shrinking the frame and adding it back on top.
    if (settings.glow > 0) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      g1c.drawImage(stage, 0, 0, g1.width, g1.height);
      g2c.drawImage(g1, 0, 0, g2.width, g2.height);
      ctx.globalCompositeOperation = 'lighter';
      ctx.imageSmoothingEnabled = true;
      ctx.globalAlpha = settings.glow * 0.55;
      ctx.drawImage(g2, 0, 0, stage.width, stage.height);
      ctx.globalAlpha = settings.glow * 0.3;
      ctx.drawImage(g1, 0, 0, stage.width, stage.height);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
  }
  layout();
  requestAnimationFrame(frame);
  const startAt = Math.max(0, FLOWERS.findIndex((f) => f.id === params.get('flower')));
  if (EMBED) {
    document.body.classList.add('embed');
    showFlower(startAt);
  } else if (params.has('flower')) {
    showFlower(startAt);                    // a shared link straight to one flower
  } else {
    startPreview();
  }

  // ---------------------------------------------------------------- recording

  let recorder = null, chunks = [], recStart = 0, recTimer = 0;
  const recBtn = $('rec');
  recBtn.addEventListener('click', () => (recorder ? stopRec() : startRec()));

  function pickMime() {
    if (!window.MediaRecorder || !stage.captureStream) return null;
    const types = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    return types.find((ty) => MediaRecorder.isTypeSupported(ty)) || null;
  }

  function startRec() {
    const mime = pickMime();
    if (!mime) { toast("This browser can't record video. Try Chrome or Edge."); return; }
    chunks = [];
    recorder = new MediaRecorder(stage.captureStream(30), { mimeType: mime, videoBitsPerSecond: 10_000_000 });
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
      const blob = new Blob(chunks, { type: mime.split(';')[0] });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `fuzzy-bloom.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      toast(ext === 'mp4'
        ? 'Saved fuzzy-bloom.mp4'
        : 'Saved fuzzy-bloom.webm. Instagram needs MP4: convert it with any video converter, or record in Chrome/Edge for MP4.', 9000);
    };
    recorder.start(250);
    recStart = performance.now();
    recBtn.classList.add('rec-on');
    const tick = () => {
      const s = Math.floor((performance.now() - recStart) / 1000);
      recBtn.textContent = `Stop ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    };
    tick();
    recTimer = setInterval(tick, 500);
  }

  function stopRec() {
    clearInterval(recTimer);
    recorder.stop();
    recorder = null;
    recBtn.classList.remove('rec-on');
    recBtn.textContent = 'Record';
  }
})();
