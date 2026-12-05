# Animated ASCII Portrait

Turn any photo into a **living halftone or ASCII character portrait**: it breathes,
blinks, follows your cursor with its eyes, and lets its hair drift in the wind.

Plain HTML + CSS + JavaScript on a `<canvas>`. No build step, no install, and **your photo
never leaves your computer**. The portrait itself uses no libraries and runs straight from disk;
the 3D home screen uses Three.js and GSAP, saved in `vendor/`, and needs the page to be served
(see [The 3D home screen](#the-3d-home-screen)).

**Live demo: [snehangshu2002.runs-on.dev](https://snehangshu2002.runs-on.dev)**
(the hosted demo counts page views with Vercel Web Analytics; local copies send nothing)

![Animated ASCII Portrait home screen in Halftone Dots mode](assets/home-dots.png)

## Screenshots

| Home screen (ASCII specimen) | Home screen (Paper theme) |
|---|---|
| ![Home screen ASCII specimen](assets/home-ascii.png) | ![Home screen Paper light theme](assets/home-paper.png) |

| Halftone Dots mode | ASCII Characters mode |
|---|---|
| ![Halftone Dots render](assets/halftone-dots.png) | ![ASCII Characters render](assets/ascii-mode.png) |

---

## 1. Try it in 30 seconds

1. Download this repo (**Code → Download ZIP**, then unzip) or `git clone` it.
2. Double-click **`index.html`** to open it in Chrome, Edge, Firefox or Safari.
3. Click **Choose a photo** (or drop a photo onto the page).
4. Press **`C`**, then click **the eye on the left of the screen**, **the eye on the right**, and
   **the bottom of the chin**. Blinking and eye-tracking switch on.

That's the whole portrait, live in your browser. Read on to make it permanent and fine-tune it.

## 2. Make it permanent (so it opens straight to your portrait)

Browsers can't read the pixels of a local image file on their own, so a tiny script bakes
your photo into a file the page can load. It needs [Node.js](https://nodejs.org) (no packages).

1. Copy your photo into this folder, e.g. `my-photo.jpg`.
2. In a terminal, in this folder, run:
   ```bash
   node tools/embed-photo.js my-photo.jpg
   ```
   This creates **`my-portrait.js`** (your photo + settings).
3. Open `index.html`, press **`C`** and click your eyes and chin. The page shows a block of
   `eyes: … face: …` settings (it's also copied to your clipboard).
4. Open `my-portrait.js` in any text editor and replace the `eyes` and `face` lines at the top
   with that block. Save and reload the page.

> 🔒 `my-portrait.js` and photo files are listed in `.gitignore`, so they are **never committed**.
> Your photo stays private even if you push this repo to GitHub.

## 3. Fine-tune it (optional)

All settings live at the top of `my-portrait.js` (or `portrait.js`). Positions are fractions of
the photo: `x` 0 = left edge → 1 = right edge, `y` 0 = top → 1 = bottom.
Press **`D`** to see every setting drawn as green shapes over your photo.

| Setting | What it does | Example |
|---|---|---|
| `eyes` | Eye centres and sizes, for blinking and gaze | set by pressing `C` |
| `face` | Face oval; dark areas outside it are treated as hair | set by pressing `C` |
| `wind` | Direction the hair blows: `x: 1` right, `x: -1` left, `y: -0.2` slightly up | `{ x: 1, y: -0.2 }` |
| `body` | Dark clothing areas, so they breathe instead of blowing like hair | `[[[0.05,0.88],[0.2,0.87],[0.25,1],[0.05,1]]]` |
| `hand` | Outline of a visible hand (polygon) | `[[0.23,0.55],[0.28,0.45],…]` |
| `fingers` | Each finger as a line from knuckle to fingertip | `[[[0.23,0.55],[0.26,0.49],[0.29,0.46]], …]` |

To find coordinates for `body`, `hand` and `fingers`: open your photo in any image viewer that
shows the cursor position, and divide by the photo's width/height. Or guess, press `D`, adjust.
Leave them as `[]` if you don't need them.

In `animated-ascii.js` you can also change:

| Constant | Default | Effect |
|---|---|---|
| `DOT_PITCH` | `5.5` | Halftone style: distance between dots in px. Lower = finer |
| `MAX_DOTS` | `22000` | Halftone style: upper limit on dots, so animation stays 60fps smooth |
| `CHAR_SIZE` | `8.5` | Character height in px. Lower = more detail, higher = chunkier |
| `RAMP` | `"  .:-~=+*?!7%8@0"` | Characters from lightest to densest |
| `REVEAL_SECONDS` | `3.2` | Length of the ASCII kinetic decode reveal |

## Tips for the best result

- **Image formats & framing:** Supports JPG, PNG, WebP, AVIF, GIF, BMP, and SVG. Both portrait
  and landscape aspect ratios fit cleanly inside the viewport without cropping.
- **Background:** Transparent PNG/WebP cutouts and genuinely uniform flat studio backdrops (in
  ASCII mode) are removed automatically; full-scene photos (bokeh, landscapes, nature) preserve
  all background details with a gentle edge feather.
- **Lighting:** An evenly lit subject with clear tonal separation gives the crispest dot and
  character detail.
- **Size:** Around 700–1200 px wide is plenty; bigger photos just make `my-portrait.js` larger.

## Controls

| Do this | What happens |
|---|---|
| Move the mouse | Gentle ripples and a soft spotlight follow the cursor; the eyes follow you |
| Click / tap | A ripple spreads through the portrait |
| `C` | Set-up: click eyes and chin |
| `D` | Show the photo and all settings as green shapes |
| `T` | Switch between dark (colour on black) and paper (colour ink on white) |
| `M` | Switch style: halftone dots (default) or ASCII characters |
| `P` | Cycle colour grades: Natural (your photo's own colours), Aurora, Ember, Ice, Phosphor, Rose |
| `S` | Save the current frame as a PNG |
| `R` | Replay the intro |
| Drop a photo | Load a different photo instantly |

**On a phone or tablet:** no keyboard needed. The shortcut chips on the home screen are buttons,
and once a photo is open a toolbar at the bottom has **Eyes** (set-up; it turns into **Cancel**
while you tap the eyes and chin), **Style**, **Palette**, **Theme**, **Save** (opens the share
sheet, so you can save straight to Photos) and **New photo**. The toolbar also appears in narrow
desktop windows.

## What's alive

- **Interactive home screen specimen**: live studio portrait preview in a Graphite darkroom layout
  with a `Dots` / `ASCII` switcher, blinking, gaze tracking, and cursor ripples before you pick a photo
- **Two styles** (press `M`): perceptual **halftone dots** sized from shadow pinpoints to bold
  highlights, or classic **ASCII characters**
- **Orbital vortex intro** (halftone): dots sweep inward into a rotating 3-arm ring, then release
  radially outward into place with smooth angular deceleration
- **Kinetic cipher-decode reveal** (ASCII): characters drop in along a diagonal/radial wave,
  scramble through cipher glyphs, flash at the decoding wavefront, and lock into the image
- **Smooth 60fps rendering**: single GPU dot texture atlas, pre-baked backdrop glyph atlas,
  two-step bilinear bloom, cached radial background/vignette layers, and frame-rate-independent
  cursor/gaze smoothing
- **Breathing**: the lower body rises, widens slightly and sways
- **Hair in the wind**: when calibrated as a portrait (`C`), wind-catching strands and flyaways
  sway naturally in the `wind` direction
- **Blinking** and **eyes that follow** your cursor
- **Fingers**: each finger gets a bright core, a dark gap from its neighbour and a glint
- **Shimmer**, dust, cursor ripples and click ripples; respects "reduce motion"

## Share your portrait

- **Privately:** zip the folder (including `my-portrait.js`) and send it. The receiver just
  double-clicks `index.html`.
- **As a public web page (GitHub Pages):** only if you're happy for your photo to be public,
  delete the `my-portrait.js` line from `.gitignore`, commit it, push to GitHub, then go to
  *Settings → Pages* and deploy from the main branch.

## Files

| File | What it is |
|---|---|
| `index.html` | The page |
| `style.css` | Layout, welcome screen and messages |
| `animated-ascii.js` | Everything else: photo → characters, animation, interaction (commented) |
| `ui.js` | Home screen UI: the ASCII decode headline animation and the glass top bar |
| `scene3d.js` | Home screen 3D: the portrait as a Three.js particle field that morphs into a flower as you scroll (GSAP ScrollTrigger) |
| `vendor/` | Three.js and GSAP, unmodified copies (versions in `vendor/VERSIONS.txt`), so there's no CDN and no build step |
| `portrait.js` | Default settings, no photo (safe to commit) |
| `my-portrait.js` | *Created by you*: your photo + settings (git-ignored) |
| `tools/embed-photo.js` | Bakes a photo into `my-portrait.js` |
| `flowers/` | Flower Bloom: pick one of 16 flowers and watch it sway in glowing fibres (`flowers.js`) |
| `flowers/samples/` | The flower cut-outs (WebP) and their list (`flowers.js`) |
| `flowers/new/PROMPTS.md` | The prompts used to generate the flowers (the source PNGs are git-ignored) |

## The 3D home screen

When the page is served over http(s) (the live demo, `python3 -m http.server`, Vercel…), the home
screen is one full-screen 3D particle field: the portrait sits beside the headline with real depth,
leans toward your cursor and ripples where you point. Scroll down and every particle flies into a 3D
flower behind the Flower Bloom section. Opened straight from disk (`file://`), browsers block the
ES modules it needs, so you get the original 2D preview card instead; everything else works the same.

## How it works

1. The image is fit cleanly inside the viewport and sampled onto a hidden canvas using a fast
   summed-area table for balanced local contrast without haloing dark backgrounds.
2. **Halftone dots** map brightness to dot area (`pow(n, 0.62)`) and blit from a single pre-baked
   GPU texture atlas; **ASCII mode** maps tone to `"  .:-~=+*?!7%8@0"` and groups cells into
   quantized color/alpha buckets.
3. Transparent borders and uniform flat studio backdrops (in ASCII mode) are flood-filled cleanly,
   while full-scene photos keep every pixel with a gentle edge feather.
4. Every frame uses cached gradient layers, two-step bilinear bloom, and delta-time-normalized
   interpolation for breathing, hair sway, gaze tracking, blinking, and ripples.

## License

[MIT](LICENSE): free to use, change and share.
