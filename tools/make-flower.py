#!/usr/bin/env python3
"""Turn a flower image on a plain black background into a Flower Bloom cut-out.

Usage:
    python3 tools/make-flower.py flowers/new/red-rose.png [more.png ...]

For each image it writes two files into flowers/samples/:
    <name>.webp        transparent cut-out, at most 1000px on its long side
    <name>-thumb.webp  192px thumbnail for the picker
Then add a line for it to flowers/samples/flowers.js.

Needs Python 3 with Pillow, NumPy and SciPy (pip install pillow numpy scipy).
"""
import os
import sys

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage as ndi

OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "flowers", "samples")


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def cut_out(path):
    name = os.path.splitext(os.path.basename(path))[0]
    im = Image.open(path).convert("RGB")
    rgb = np.asarray(im).astype(np.float32)
    H, W = rgb.shape[:2]

    # Background colour = median of a thin ring around the border; warn if it isn't plain.
    ring = max(1, round(min(W, H) * 0.01))
    sides = [rgb[:ring], rgb[-ring:], rgb[:, :ring], rgb[:, -ring:]]
    bg = np.median(np.concatenate([s.reshape(-1, 3) for s in sides]), 0)
    plain = sum((np.linalg.norm(s.reshape(-1, 3) - bg, axis=1) < 40).mean() >= 0.7 for s in sides)
    if plain < 3:
        print(f"  warning: {name} does not have a plain background; the cut-out may be messy")

    # Soft mask from the distance to the background colour.
    mask = smoothstep(24, 70, np.linalg.norm(rgb - bg, axis=2))

    # Drop the image generator's grey watermark in the bottom-right corner
    # (grey, unsaturated pixels only, so petals or leaves reaching that corner stay).
    y0, x0 = int(H * 0.82), int(W * 0.76)
    corner = rgb[y0:, x0:]
    mask[y0:, x0:][(corner.max(2) - corner.min(2)) < 24] = 0

    # Keep the plant (drop specks), fill only tiny pinholes so gaps between petals stay open.
    solid = mask >= 0.5
    labels, n = ndi.label(solid)
    if n == 0:
        print(f"  skipped {name}: no flower found")
        return
    sizes = ndi.sum(solid, labels, range(1, n + 1))
    keep = np.isin(labels, 1 + np.where(sizes >= sizes.max() * 0.03)[0])
    holes, nh = ndi.label(ndi.binary_fill_holes(keep) & ~keep)
    if nh:
        hole_sizes = ndi.sum(np.ones_like(keep), holes, range(1, nh + 1))
        keep |= np.isin(holes, 1 + np.where(hole_sizes < 0.0004 * W * H)[0])
    near = ndi.binary_dilation(keep, iterations=3)
    mask = np.where(keep, 1.0, np.where(near, mask, 0))

    alpha = Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.6))
    out = im.convert("RGBA")
    out.putalpha(alpha)

    # Warn if the plant touches the image edge: cut edges get no fibres.
    edge = np.asarray(alpha) > 128
    if edge[0].any() or edge[:, 0].any() or edge[:, -1].any():
        print(f"  note: {name} touches the top or side edge; that part will look cut off")

    # Crop to the plant with a little margin, then save.
    x0, y0, x1, y1 = alpha.point(lambda v: 255 if v > 24 else 0).getbbox()
    pad = int(0.04 * max(x1 - x0, y1 - y0))
    out = out.crop((max(0, x0 - pad), max(0, y0 - pad), min(W, x1 + pad), min(H, y1 + pad)))
    out.thumbnail((1000, 1000), Image.LANCZOS)
    os.makedirs(OUT_DIR, exist_ok=True)
    out.save(os.path.join(OUT_DIR, f"{name}.webp"), "WEBP", quality=88, method=6)
    thumb = out.copy()
    thumb.thumbnail((192, 192), Image.LANCZOS)
    thumb.save(os.path.join(OUT_DIR, f"{name}-thumb.webp"), "WEBP", quality=85, method=6)
    print(f"  {name}: {out.size[0]}x{out.size[1]} -> flowers/samples/{name}.webp")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    for p in sys.argv[1:]:
        cut_out(p)
