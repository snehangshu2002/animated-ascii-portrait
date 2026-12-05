// Fuzzy Bloom: turns an uploaded flower image into an animated, fuzzy, glitching light drawing.
// Plain Canvas 2D, no libraries. The image is read locally and never uploaded anywhere.
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const stage = $('stage');
  const ctx = stage.getContext('2d');
  const fileInput = $('file');

  const MAX_SIDE = 1000;        // images are downscaled to this before analysis
  const INTRO_MS = 2400;        // length of the "appear" animation
  const params = new URLSearchParams(location.search);
  const EMBED = params.has('embed');   // live preview on the home page: sample only, no UI

  // AI background removal, used only for photos whose background isn't plain.
  // The library and model are fetched from public CDNs the first time they're needed;
  // the image itself is processed in the browser and never uploaded.
  const TRANSFORMERS_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/+esm';
  // ormbg (Apache-2.0, ~44 MB quantized) runs on the CPU via WebAssembly in every browser.
  const BG_MODEL = { id: 'onnx-community/ormbg-ONNX', dtype: 'q8', device: 'wasm' };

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
  const busy = (msg) => toast(msg, 0);          // stays until replaced or hidden
  const hideToast = () => { clearTimeout(toastTimer); $('toast').hidden = true; };

  $('pick').addEventListener('click', () => fileInput.click());
  $('again').addEventListener('click', () => fileInput.click());
  $('sample').addEventListener('click', () => makeSampleFlower().then(handleFile));
  fileInput.addEventListener('change', () => {
    handleFile(fileInput.files && fileInput.files[0]);
    fileInput.value = '';
  });

  // Drag and drop anywhere on the page.
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('veil').hidden = false; });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('veil').hidden = true; } });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('veil').hidden = true;
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    handleFile(f);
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

  function handleFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) { toast('That is not an image. Please choose a PNG or JPG.'); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      prepare(img).catch((err) => { console.error(err); toast('Something went wrong reading that image.'); });
    };
    img.onerror = () => { URL.revokeObjectURL(url); toast("Couldn't open that image."); };
    img.src = url;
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

  // ---------------------------------------------------------------- AI cut-out

  let segmenter = null;     // Promise of { T, seg }, created on first use
  function loadSegmenter() {
    if (!segmenter) {
      segmenter = (async () => {
        const T = await import(TRANSFORMERS_URL);
        const files = {};
        const seg = await T.pipeline('background-removal', BG_MODEL.id, {
          dtype: BG_MODEL.dtype,
          device: BG_MODEL.device,
          progress_callback: (e) => {
            if (e.status !== 'progress' || !e.total) return;
            files[e.file] = [e.loaded, e.total];
            let loaded = 0, total = 0;
            for (const [l, t] of Object.values(files)) { loaded += l; total += t; }
            if (total > 2e6) {
              busy(`Downloading the AI cut-out model (first time only): ${Math.round(100 * loaded / total)}% of ${Math.round(total / 1e6)} MB`);
            }
          },
        });
        return { T, seg };
      })();
      segmenter.catch(() => { segmenter = null; });   // allow a retry (e.g. after going online)
    }
    return segmenter;
  }

  // Returns a Float32Array foreground mask (0..1) of size W×H, or null if the model can't run.
  async function aiMask(canvas, W, H) {
    try {
      busy('Loading the AI cut-out…');
      const t0 = performance.now();
      const { T, seg } = await loadSegmenter();
      busy('Cutting the flower out of the photo…');
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));   // let the message paint
      const result = await seg(T.RawImage.fromCanvas(canvas));
      let out = Array.isArray(result) ? result[0] : result;
      if (out.width !== W || out.height !== H) out = await out.resize(W, H);
      const ch = out.channels, data = out.data;
      const m = new Float32Array(W * H);
      for (let i = 0; i < W * H; i++) m[i] = data[i * ch + ch - 1] / 255;
      if (params.has('debug')) console.log(`[bloom] cut-out took ${Math.round(performance.now() - t0)} ms (incl. load)`);
      hideToast();
      return m;
    } catch (err) {
      console.error('AI cut-out failed:', err);
      return null;
    }
  }

  let loadToken = 0;
  async function prepare(img) {
    const token = ++loadToken;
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

    // 1) Foreground mask: real transparency if present, otherwise distance from the border colour.
    let transparent = 0;
    for (let i = 0; i < N; i++) if (d[i * 4 + 3] < 250) transparent++;

    if (transparent > N * 0.01) {
      for (let i = 0; i < N; i++) mask[i] = d[i * 4 + 3] / 255;
    } else {
      const rs = [], gs = [], bs = [], side = [];
      const ring = Math.max(1, Math.round(Math.min(W, H) * 0.01));
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (x >= ring && x < W - ring && y >= ring && y < H - ring) continue;
        const i = (y * W + x) * 4;
        rs.push(d[i]); gs.push(d[i + 1]); bs.push(d[i + 2]);
        side.push(y < ring ? 0 : y >= H - ring ? 1 : x < ring ? 2 : 3);
      }
      const med = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
      const bg = [med(rs.slice()), med(gs.slice()), med(bs.slice())];
      // Each side of the image is checked on its own: a stem may touch one edge,
      // but a photo background (bokeh, leaves, a table) shows up on several.
      const hit = [0, 0, 0, 0], tot = [0, 0, 0, 0];
      for (let k = 0; k < rs.length; k++) {
        tot[side[k]]++;
        if (Math.hypot(rs[k] - bg[0], gs[k] - bg[1], bs[k] - bg[2]) < 40) hit[side[k]]++;
      }
      const plainSides = hit.filter((h, s) => h >= tot[s] * 0.7).length;
      if (plainSides >= 3) {
        for (let i = 0; i < N; i++) {
          const j = i * 4;
          mask[i] = smoothstep(24, 70, Math.hypot(d[j] - bg[0], d[j + 1] - bg[1], d[j + 2] - bg[2]));
        }
      } else {
        // A real photo background: let the AI model find the flower.
        const m = await aiMask(cut, W, H);
        if (token !== loadToken) return;          // another image was chosen meanwhile
        if (!m) {
          toast("Couldn't load the AI cut-out (are you offline?). Remove the photo's background first, or use a flower on plain black or white.", 9000);
          return;
        }
        mask.set(m);
      }
      for (let i = 0; i < N; i++) d[i * 4 + 3] = Math.round(mask[i] * 255);
      cc.putImageData(id, 0, 0);
    }

    // 2) Bounding box of the flower.
    let fg = 0, x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (mask[y * W + x] < 0.5) continue;
      fg++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (fg < N * 0.005 || fg > N * 0.95) {
      toast("Couldn't find a flower in that image. Try a PNG cut-out, or a flower on a plain black or white background.", 8000);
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
    $('intro').hidden = true;
    $('bar').hidden = false;
    const preview = $('preview');           // the intro's live sample; stop it once a real flower plays
    if (preview) preview.remove();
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
    if (!S) return;

    const p = Math.min(1, (now - S.born) / INTRO_MS);
    const ease = 1 - Math.pow(1 - p, 3);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, stage.width, stage.height);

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
  if (EMBED) {
    document.body.classList.add('embed');
    makeSampleFlower().then(handleFile);
  } else {
    // Load the intro's live preview (this same page in ?embed mode) only here, never inside
    // the embedded copy itself, so the iframe can't nest.
    const preview = $('preview');
    if (preview) preview.src = preview.dataset.src;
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

  // ---------------------------------------------------------------- sample flower

  // Draws a small bouquet of lilies on a transparent canvas and returns it as a PNG File,
  // so "Try a sample" goes through exactly the same path as an uploaded image.
  function makeSampleFlower() {
    const W = 1000, H = 1150;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

    function stem(x0, y0, x1, y1, bend) {
      g.strokeStyle = '#2f7d34'; g.lineWidth = 9; g.lineCap = 'round';
      g.beginPath(); g.moveTo(x0, y0); g.quadraticCurveTo((x0 + x1) / 2 + bend, (y0 + y1) / 2, x1, y1); g.stroke();
      g.strokeStyle = '#4fae4a'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(x0 - 2, y0); g.quadraticCurveTo((x0 + x1) / 2 + bend - 2, (y0 + y1) / 2, x1 - 2, y1); g.stroke();
    }

    function petal(len, wid, curl, pal) {
      const tipX = wid * 0.35 * curl;
      g.beginPath();
      g.moveTo(0, 0);
      g.bezierCurveTo(wid * 0.95, len * 0.2, wid * 0.8, len * 0.72, tipX, len);
      g.bezierCurveTo(-wid * 0.6, len * 0.75, -wid * 0.95, len * 0.22, 0, 0);
      const grad = g.createRadialGradient(0, 0, 0, 0, 0, len);
      grad.addColorStop(0, pal[0]); grad.addColorStop(0.16, pal[1]);
      grad.addColorStop(0.45, pal[2]); grad.addColorStop(0.85, pal[3]); grad.addColorStop(1, pal[4]);
      g.fillStyle = grad;
      g.fill();
      g.save();
      g.clip();
      // veins
      g.strokeStyle = 'rgba(255,220,235,0.35)'; g.lineWidth = 1.4;
      for (let v = -2; v <= 2; v++) {
        g.beginPath(); g.moveTo(0, 0);
        g.quadraticCurveTo(v * wid * 0.25, len * 0.5, tipX + v * wid * 0.12, len); g.stroke();
      }
      // speckles
      g.fillStyle = pal[5];
      for (let s = 0; s < 34; s++) {
        const r = len * (0.12 + rnd() * 0.45), a = (rnd() - 0.5) * 0.9;
        g.beginPath(); g.ellipse(Math.sin(a) * r * 0.5, r, 1.5 + rnd() * 3, 2 + rnd() * 4, 0, 0, Math.PI * 2); g.fill();
      }
      g.restore();
    }

    function lily(x, y, size, rot, tilt, pal) {
      g.save();
      g.translate(x, y); g.rotate(rot); g.scale(1, tilt);
      for (let k = 0; k < 6; k++) {
        g.save();
        const back = k % 2 === 0;
        g.rotate((k / 6) * Math.PI * 2 + (rnd() - 0.5) * 0.25);
        petal(size * (back ? 1 : 0.92), size * (back ? 0.34 : 0.28), (rnd() - 0.5) * 2, pal);
        g.restore();
      }
      // stamens
      for (let k = 0; k < 7; k++) {
        const a = (k / 7) * Math.PI * 2 + rnd() * 0.4, r = size * (0.45 + rnd() * 0.25);
        const ex = Math.cos(a) * r, ey = Math.sin(a) * r;
        g.strokeStyle = k === 6 ? '#c7e27a' : '#e8f08a'; g.lineWidth = 2.2;
        g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(ex * 0.5 + 10, ey * 0.5 - 10, ex, ey); g.stroke();
        g.fillStyle = k === 6 ? '#d6ef8f' : '#b5471b';
        g.beginPath(); g.ellipse(ex, ey, 9, 3.5, a + Math.PI / 2, 0, Math.PI * 2); g.fill();
      }
      g.restore();
    }

    const red = ['#ffe04a', '#ff6a2a', '#e3103e', '#ff2a62', '#ff86a6', 'rgba(120,0,20,0.55)'];
    const gold = ['#fff3a0', '#ffd23a', '#f4b21f', '#e88a1a', '#ffc07a', 'rgba(150,60,0,0.4)'];

    stem(520, 1150, 560, 330, -60);
    stem(510, 1150, 300, 700, 40);
    stem(530, 1150, 760, 800, 30);
    g.fillStyle = '#3d9440';
    g.beginPath(); g.ellipse(470, 980, 22, 90, -0.5, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.ellipse(590, 1010, 18, 80, 0.6, 0, Math.PI * 2); g.fill();

    lily(560, 330, 230, 0.3, 0.85, red);
    lily(300, 700, 200, -0.6, 0.75, red);
    lily(760, 800, 150, 0.9, 0.7, gold);

    return new Promise((resolve) => c.toBlob((blob) => resolve(new File([blob], 'sample-lilies.png', { type: 'image/png' })), 'image/png'));
  }
})();
