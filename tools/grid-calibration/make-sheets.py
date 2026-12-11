#!/usr/bin/env python3
"""
Generate camera-calibration sheets for the dense-grid format.

Three sheets, three cell counts, one photo each. The point is to measure the camera-and-registration half
of the format on real optics: detect the border, rectify perspective, sample cells, and count bit errors
against a known pattern.

A screen is a harsher substrate than paper — moire from the display's pixel grid, glare, subpixel fringing
— so a pass here is stronger evidence than a pass on paper, and a failure is ambiguous.

    make-sheets.py --out DIR [--px 1500]
"""
import argparse, json, os
import numpy as np
from PIL import Image, ImageDraw, ImageFont

OUTER = 30           # white margin OUTSIDE the frame: on a dark screen background a black edge
                     # merges into the room and the detector finds the image border instead
BORDER = 40          # solid black frame, outside the payload
MARGIN = 20          # white gap between frame and grid
CELL_COUNTS = (250, 360, 500)


def build(cells, px, seed):
    """One sheet: black frame, white margin, seeded bit grid inside."""
    rng = np.random.default_rng(seed)
    bits = rng.integers(0, 2, size=(cells, cells)).astype(np.uint8)

    img = Image.new("L", (px, px), 255)
    d = ImageDraw.Draw(img)
    d.rectangle([OUTER, OUTER, px - 1 - OUTER, px - 1 - OUTER], outline=0, width=BORDER)

    inner = px - 2 * OUTER - 2 * BORDER - 2 * MARGIN
    cell = inner / cells                     # fractional; we round per cell for exact coverage
    origin = OUTER + BORDER + MARGIN
    for r in range(cells):
        y0 = origin + int(round(r * cell))
        y1 = origin + int(round((r + 1) * cell))
        for c in range(cells):
            if not bits[r, c]:
                continue
            x0 = origin + int(round(c * cell))
            x1 = origin + int(round((c + 1) * cell))
            d.rectangle([x0, y0, x1 - 1, y1 - 1], fill=0)

    cap = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 22)
    except Exception:
        font = ImageFont.load_default()
    cap.text((OUTER + BORDER + MARGIN, 6), f"AGENT RADIO · GRID CALIBRATION · {cells} cells · sheet {cells}",
             fill=0, font=font)
    return img, {"cells": cells, "px": px, "seed": seed, "outer": OUTER, "border": BORDER, "margin": MARGIN,
                 "grid_px": inner, "px_per_cell": inner / cells,
                 "bits": bits.ravel().tolist() if cells <= 360 else None}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=".")
    ap.add_argument("--px", type=int, default=1500)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    manifest = []
    for i, cells in enumerate(CELL_COUNTS):
        seed = 1000 + i
        img, meta = build(cells, a.px, seed)
        path = os.path.join(a.out, f"sheet-{cells}.png")
        img.save(path)
        entry = {k: v for k, v in meta.items() if k != "bits"}
        entry["file"] = os.path.basename(path)
        entry["expected_sha_answer"] = None
        if meta["bits"] is not None:
            np.save(os.path.join(a.out, f"bits-{cells}.npy"), np.array(meta["bits"], dtype=np.uint8))
        manifest.append(entry)
        print(f"  {path}  {cells}x{cells} cells · {meta['px_per_cell']:.2f} px per cell · seed {seed}")
    with open(os.path.join(a.out, "manifest.json"), "w") as fh:
        json.dump(manifest, fh, indent=2)
    print(f"  wrote {os.path.join(a.out, 'manifest.json')}")
