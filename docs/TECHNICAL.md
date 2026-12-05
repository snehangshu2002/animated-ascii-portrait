# Technical guide

Everything you need to run, customise, extend or deploy Breathe. For a plain overview, see the
[README](../README.md).

- [Running it](#running-it)
- [Portrait](#portrait)
  - [Making your portrait permanent](#making-your-portrait-permanent)
  - [Settings](#settings)
  - [Rendering constants](#rendering-constants)
  - [Photo tips](#photo-tips)
  - [How the portrait works](#how-the-portrait-works)
- [The 3D home screen](#the-3d-home-screen)
- [Flower Bloom](#flower-bloom)
  - [How it works](#how-flower-bloom-works)
  - [Adding a new flower](#adding-a-new-flower)
- [Project files](#project-files)
- [Deploying and sharing](#deploying-and-sharing)
- [Privacy and analytics](#privacy-and-analytics)

---

## Running it

Plain HTML, CSS and JavaScript on `<canvas>`. No build step and no package install.

| How you open it | What works |
|---|---|
| Double-click `index.html` (`file://`) | The portrait and its 2D home screen preview |
| Served over http(s) | Everything, including the 3D home screen and Flower Bloom |

To serve it locally, from the project folder:

```bash
python3 -m http.server 5173
```

Then open <http://localhost:5173>. Any static server works (`npx serve`, Vercel, GitHub Pages…).

Flower Bloom needs a server because browsers block reading pixels of images loaded from `file://`.
The 3D home screen needs one because browsers block ES modules from `file://`.

## Portrait

### Making your portrait permanent

Browsers can't read the pixels of a local image file on their own, so a script bakes your photo
into a file the page loads on start. It needs [Node.js](https://nodejs.org) (no packages).

1. Copy your photo into the project folder, e.g. `my-photo.jpg`.
2. Run:
   ```bash
   node tools/embed-photo.js my-photo.jpg
   ```
   This creates `my-portrait.js` (your photo + settings).
3. Open `index.html`, press **`C`** and click your left eye, right eye and the bottom of your chin.
   The page shows an `eyes: … face: …` block and copies it to your clipboard.
4. Open `my-portrait.js` in a text editor, replace the `eyes` and `face` lines at the top with
   that block, save and reload.

`my-portrait.js` and photo files are in `.gitignore`, so they are never committed.

### Settings

All settings live at the top of `my-portrait.js` (or `portrait.js` when there is no photo).
Positions are fractions of the photo: `x` 0 = left edge → 1 = right edge, `y` 0 = top → 1 = bottom.
Press **`D`** to see every setting drawn as green shapes over the photo.

| Setting | What it does | Example |
|---|---|---|
| `eyes` | Eye centres and sizes, for blinking and gaze | set by pressing `C` |
| `face` | Face oval; dark areas outside it are treated as hair | set by pressing `C` |
| `wind` | Direction the hair blows: `x: 1` right, `x: -1` left, `y: -0.2` slightly up | `{ x: 1, y: -0.2 }` |
| `body` | Dark clothing areas, so they breathe instead of blowing like hair | `[[[0.05,0.88],[0.2,0.87],[0.25,1],[0.05,1]]]` |
| `hand` | Outline of a visible hand (polygon) | `[[0.23,0.55],[0.28,0.45],…]` |
| `fingers` | Each finger as a line from knuckle to fingertip | `[[[0.23,0.55],[0.26,0.49],[0.29,0.46]], …]` |

To find coordinates for `body`, `hand` and `fingers`, open the photo in an image viewer that shows
the cursor position and divide by the photo's width and height. Or guess, press `D`, and adjust.
Leave them as `[]` if you don't need them.

### Rendering constants

At the top of `animated-ascii.js`:

| Constant | Default | Effect |
|---|---|---|
| `DOT_PITCH` | `5.5` | Halftone: distance between dots in px. Lower = finer |
| `MAX_DOTS` | `22000` | Halftone: upper limit on dots, to keep 60 fps |
| `CHAR_SIZE` | `8.5` | ASCII: character height in px. Lower = more detail |
| `RAMP` | `"  .:-~=+*?!7%8@0"` | ASCII: characters from lightest to densest |
| `REVEAL_SECONDS` | `3.2` | Length of the ASCII decode reveal |

### Photo tips

- **Formats:** JPG, PNG, WebP, AVIF, GIF, BMP and SVG. Portrait and landscape both fit the
  viewport without cropping.
- **Background:** transparent PNG/WebP cut-outs and flat studio backdrops (in ASCII mode) are
  removed automatically; full-scene photos keep their background with a soft edge feather.
- **Lighting:** an evenly lit subject with clear tonal separation gives the crispest result.
- **Size:** 700–1200 px wide is plenty; bigger photos only make `my-portrait.js` larger.

### How the portrait works

1. The photo is fitted inside the viewport and sampled onto a hidden canvas, using a summed-area
   table for balanced local contrast without halos around dark backgrounds.
2. **Halftone** maps brightness to dot area (`pow(n, 0.62)`) and draws every dot from one
   pre-baked texture atlas. **ASCII** maps tone to the `RAMP` characters and groups cells into
   quantised colour/alpha buckets so each frame needs few draw calls.
3. Transparent borders and flat studio backdrops are flood-filled away; full-scene photos keep
   every pixel with a gentle edge feather.
4. Each frame uses cached gradient layers, a two-step bilinear bloom and delta-time-normalised
   interpolation for breathing, hair sway, gaze, blinking and ripples. "Reduce motion" is respected.

Intro animations: halftone dots sweep into a rotating three-arm vortex and then release into place;
ASCII characters drop in along a diagonal wave, scramble through cipher glyphs and lock into the
image.

## The 3D home screen

When the page is served over http(s), the home screen is one full-screen particle field built with
Three.js (`scene3d.js`). The portrait sits beside the headline with real depth, leans toward the
cursor and ripples where you point. Scrolling (GSAP ScrollTrigger) flies every particle into the
shape and colours of a bouquet, sampled from `assets/scene/bouquet.webp`. At the end of the scroll
the particles dissolve into the same bouquet drawn by Flower Bloom (fibres, glow and sway): an
iframe of `flowers/?embed&transparent&src=…`, positioned every frame over the bouquet's on-screen
footprint and hidden whenever it isn't showing. If the bouquet image can't load, a drawn particle
flower is used instead.

To use a different bouquet, make a cut-out with `tools/make-flower.py` (see
[Adding a new flower](#adding-a-new-flower)) and save it as `assets/scene/bouquet.webp`.

If WebGL is missing, the page is opened from disk, or `scene3d.js` fails to load, an inline script
removes the `has-3d` class and the page falls back to the 2D preview card. `ui.js` adds the ASCII
decode headings and the glass top bar with its scroll-progress line.

Three.js and GSAP are vendored, unmodified, in `vendor/` (versions in `vendor/VERSIONS.txt`), so
there is no CDN dependency.

## Flower Bloom

Lives in `flowers/`. The user picks one of the bundled flowers and it plays full screen.

| Control | Effect |
|---|---|
| Fuzz / Sway / Glow sliders | Fibre density and length, petal movement, bloom strength |
| `←` `→` or the arrow buttons | Previous / next flower |
| `Esc` or **All flowers** | Back to the picker |
| **Record** | Records the canvas to MP4 (or WebM where MP4 isn't supported) |
| `?flower=<id>` in the URL | Opens straight to that flower, e.g. `flowers/?flower=red-rose` |

### How Flower Bloom works

All in `flowers/flowers.js`, plain Canvas 2D plus one small WebGL pass.

1. The flower is a transparent WebP; its alpha channel is the mask.
2. Edge points and outward normals come from the gradient of a blurred mask.
3. A few thousand fibres (scaled to the screen size, so phones stay smooth) are seeded along the
   edges, coloured from the petal just inside each edge and washed towards white.
4. A sway map makes thin parts (petals, leaves, stem tips) move while thick flower centres stay
   put. The same displacement formula runs in a WebGL shader for the image and in JavaScript for
   the fibres, so fibres stay attached to their petals.
5. Glow is a cheap bloom: the frame is shrunk twice and added back on top.

`flowers/?embed` is a bare version (flower only, no UI). The picker's live preview is an iframe of
it, created only by the main page so it can't nest, and removed while a flower plays full screen.
`&transparent` draws without the black backdrop, and `&src=<relative path to a .webp or .png>`
draws that cut-out instead of a bundled flower (the home screen uses both).

### Adding a new flower

The flowers are AI-generated images on a pure black background. The prompts used are in
[`flowers/new/PROMPTS.md`](../flowers/new/PROMPTS.md).

1. **Generate the image.** Reuse a prompt from `PROMPTS.md` and change the flower. What matters:
   - a pure solid black background reaching every edge
   - the whole plant inside the frame; anything touching an edge looks cut off and gets no fibres
   - gaps between petals, leaves and buds (loose sprigs work better than tight heads)
   - mid-to-bright colours; very dark petals blend into the black
2. **Save it** as `flowers/new/<id>.png`, e.g. `flowers/new/tulip.png`. Source PNGs in
   `flowers/new/` are git-ignored.
3. **Make the cut-out** (needs Python 3 with Pillow, NumPy and SciPy):
   ```bash
   pip install pillow numpy scipy
   python3 tools/make-flower.py flowers/new/tulip.png
   ```
   This writes `flowers/samples/tulip.webp` and `tulip-thumb.webp`. It also removes the image
   generator's grey watermark from the bottom-right corner and warns if the background isn't
   plain or the plant touches an edge.
4. **List it** in `flowers/samples/flowers.js`, in the position you want it in the picker:
   ```js
   { id: "tulip", name: "Tulip", src: "samples/tulip.webp", thumb: "samples/tulip-thumb.webp" },
   ```
   The first entry is the one shown in the picker's live preview.
5. Serve the project and open `flowers/?flower=tulip` to check it.

## Project files

| File | What it is |
|---|---|
| `index.html` | The home page (portrait and the Flower Bloom section) |
| `style.css` | Home page layout, welcome screen and messages |
| `animated-ascii.js` | The portrait: photo → dots/characters, animation, interaction |
| `ui.js` | Home screen UI: ASCII decode headings and the glass top bar |
| `scene3d.js` | 3D home screen: portrait particle field that morphs into a flower on scroll |
| `vendor/` | Three.js and GSAP, unmodified copies |
| `portrait.js` | Default settings, no photo (safe to commit) |
| `my-portrait.js` | *Created by you*: your photo + settings (git-ignored) |
| `tools/embed-photo.js` | Bakes a photo into `my-portrait.js` |
| `tools/make-flower.py` | Turns a flower image on black into a Flower Bloom cut-out |
| `flowers/index.html` | Flower Bloom page: picker, player, controls |
| `flowers/flowers.js` | Flower Bloom engine: fibres, sway, glow, recording |
| `flowers/samples/` | Flower cut-outs (WebP) and their list (`flowers.js`) |
| `flowers/new/PROMPTS.md` | Prompts used to generate the flowers |
| `assets/` | Screenshots used in the README |
| `assets/scene/bouquet.webp` | The bouquet the home screen's particles turn into |

## Deploying and sharing

- **Privately:** zip the folder (including `my-portrait.js`) and send it. The receiver opens
  `index.html`. Flower Bloom and the 3D home screen need a local server (see
  [Running it](#running-it)).
- **As a website:** any static host works (Vercel, Netlify, GitHub Pages). For GitHub Pages, go to
  *Settings → Pages* and deploy from the main branch.
- **With your photo public:** only if you're happy for it to be public, remove the
  `my-portrait.js` line from `.gitignore` and commit it before deploying.

## Privacy and analytics

- Photos are processed in the browser and never uploaded.
- The hosted demo loads Vercel Web Analytics (page views only). The script loads only on the
  deployed https site, so local copies send nothing.
