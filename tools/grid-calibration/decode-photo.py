#!/usr/bin/env python3
"""
Decode a photograph of a calibration sheet and report the bit-error rate.

Pipeline: threshold -> largest quadrilateral contour -> perspective warp to the sheet's own coordinate
system -> sample every cell at its centre -> compare with the pattern regenerated from the seed.

Reports three numbers, because they answer different questions:
  raw BER        what the border detection alone gets you
  refined BER    after a small translation search, i.e. what a fair decoder achieves with fiducial
                 refinement (this is the number that matters for feasibility)
  half-cell BER  the same sampling deliberately offset by half a cell, which is the failure we measured
                 in simulation: if the format is one pixel away from death, say so.

    decode-photo.py PHOTO [--sheet DIR] [--cells N]
"""
import argparse, json, os, sys
import numpy as np
import cv2

def order_quad(p):
    """TL, TR, BR, BL by angle around the centroid — robust to rotation."""
    c = p.mean(axis=0)
    ang = np.arctan2(p[:, 1] - c[1], p[:, 0] - c[0])
    return p[np.argsort(ang)]          # counter-clockwise from image coords


def find_sheet(gray, outer=0, border=40, px=1500, debug=False):
    """Find the black FRAME, not the sheet's outer edge and not the room.

    The discriminator is the direction of contrast across the boundary. The frame has a white margin
    OUTSIDE it and black at its edge; the sheet's own outer edge has the dark room outside and white at
    its edge. Scoring on "outside brightness minus edge brightness" separates the two, where scoring on
    area alone cannot — both candidates are large quadrilaterals.
    """
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    _, th = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    cnts, _ = cv2.findContours(th, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    area_img = gray.shape[0] * gray.shape[1]
    cands = []
    for c in sorted(cnts, key=cv2.contourArea, reverse=True)[:60]:
        if cv2.contourArea(c) < 0.08 * area_img:
            continue
        peri = cv2.arcLength(c, True)
        for eps in (0.01, 0.02, 0.04, 0.06):
            ap = cv2.approxPolyDP(c, eps * peri, True)
            if len(ap) == 4 and cv2.isContourConvex(ap):
                q = ap.reshape(4, 2).astype(np.float32)
                if not any(np.allclose(np.sort(q, 0), np.sort(o, 0), atol=6) for o, _ in cands):
                    cands.append((q, cv2.contourArea(ap) / area_img))
                break

    K = 1.07                                   # expand about the centroid to see what is OUTSIDE
    best, best_score, note, rows = None, -1e9, "none", []
    for q, area_frac in cands:
        c = q.mean(axis=0)
        q_out = ((q - c) * K + c).astype(np.float32)
        M = cv2.getPerspectiveTransform(order_quad(q_out), np.array(
            [[0, 0], [px - 1, 0], [px - 1, px - 1], [0, px - 1]], dtype=np.float32))
        w = cv2.warpPerspective(gray, M, (px, px), flags=cv2.INTER_CUBIC)
        inset = int(px * (1 - 1 / K) / 2)       # where the candidate itself lands in this warp
        outside = np.concatenate([w[:max(1, inset - 3), :].ravel(), w[-max(1, inset - 3):, :].ravel(),
                                  w[:, :max(1, inset - 3)].ravel(), w[:, -max(1, inset - 3):].ravel()])
        band = w[inset:inset + 14, inset:inset + 14]
        edge = float(np.mean(band))
        out_mean = float(np.mean(outside))
        score = out_mean - edge                 # frame: bright outside, dark edge -> strongly positive
        rows.append((area_frac, out_mean, edge, score))
        if score > best_score:
            best, best_score = q, score
            note = f"area {area_frac*100:.1f}% · outside {out_mean:.0f} vs edge {edge:.0f} · score {score:+.0f}"
    if debug:
        for r in sorted(rows, key=lambda r: -r[3])[:6]:
            print(f"      cand area {r[0]*100:5.1f}% outside {r[1]:5.0f} edge {r[2]:5.0f} score {r[3]:+7.0f}")
    if best is None or best_score < 25:
        return None, f"no frame-like quadrilateral (best score {best_score:+.0f}; need >+25)"
    return best, note


def sample_grid(warped, cells, border, margin, px, dx=0.0, dy=0.0, half=False, outer=0):
    inner = px - 2 * outer - 2 * border - 2 * margin
    origin = outer + border + margin
    step = inner / cells
    if half:
        origin += step * 0.5
    g = warped.astype(np.int16)
    ys = np.clip((origin + (np.arange(cells) + 0.5) * step + dy).astype(int), 0, px - 1)
    xs = np.clip((origin + (np.arange(cells) + 0.5) * step + dx).astype(int), 0, px - 1)
    patch = g[np.ix_(ys, xs)]
    return (patch < 128).astype(np.uint8)


def truth(cells, seed):
    rng = np.random.default_rng(seed)
    return rng.integers(0, 2, size=(cells, cells)).astype(np.uint8)


def ber(a, b):
    return float((a != b).mean() * 100.0)


def best_orientation(grid, ref):
    best = (1e9, None, None)
    for k in range(4):
        g = np.rot90(grid, k)
        for f in (False, True):
            gg = np.fliplr(g) if f else g
            v = ber(gg, ref)
            if v < best[0]:
                best = (v, k, f)
    return best


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("photo")
    ap.add_argument("--sheet", default=".", help="directory holding manifest.json and the seeded pattern")
    ap.add_argument("--cells", type=int, default=None)
    a = ap.parse_args()

    man = json.load(open(os.path.join(a.sheet, "manifest.json")))
    entry = next((e for e in man if e["cells"] == a.cells), None) if a.cells else man[0]
    cells, seed, px = entry["cells"], entry["seed"], entry["px"]
    border, margin, outer = entry["border"], entry["margin"], entry.get("outer", 0)

    img = cv2.imread(a.photo, cv2.IMREAD_GRAYSCALE)
    if img is None:
        sys.exit(f"could not read {a.photo}")
    h, w = img.shape
    scale = 3000.0 / max(h, w)
    if scale < 1:
        img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    print(f"  photo     {w}x{h} -> {img.shape[1]}x{img.shape[0]} analysed")

    quad, note = find_sheet(img, outer=outer, border=border, px=px, debug=True)
    print(f"  detect    {note}")
    if quad is None:
        sys.exit("  no sheet found: no quadrilateral matched the expected structure")
    q = order_quad(quad)
    # the detected quad is the black FRAME, which sits `outer` px inside the sheet
    dst = np.array([[outer, outer], [px - 1 - outer, outer],
                    [px - 1 - outer, px - 1 - outer], [outer, px - 1 - outer]], dtype=np.float32)
    M = cv2.getPerspectiveTransform(q, dst)
    warped = cv2.warpPerspective(img, M, (px, px), flags=cv2.INTER_CUBIC)
    print(f"  warp      quad area {cv2.contourArea(quad)/ (img.shape[0]*img.shape[1]) * 100:.1f}% of frame")

    ref = truth(cells, seed)
    grid = sample_grid(warped, cells, border, margin, px, outer=outer)
    raw, k, f = best_orientation(grid, ref)
    ref_o = np.rot90(ref, -k)
    if f:
        ref_o = np.fliplr(ref_o)
    print(f"  orient    rotation {k*90} deg{' + mirror' if f else ''}")
    print(f"  raw BER   {raw:6.2f}%")

    best = (raw, 0, 0)
    for dy in range(-3, 4):
        for dx in range(-3, 4):
            v = ber(sample_grid(warped, cells, border, margin, px, dx, dy, outer=outer), ref_o)
            if v < best[0]:
                best = (v, dx, dy)
    print(f"  refined   {best[0]:6.2f}%  (offset {best[1]:+d},{best[2]:+d} px)")
    print(f"  half-cell {ber(sample_grid(warped, cells, border, margin, px, best[1], best[2], half=True, outer=outer), ref_o):6.2f}%")
    print(f"  cells     {cells}x{cells} · {entry['px_per_cell']:.2f} px per cell on the sheet")
    print(f"  verdict   {'USABLE' if best[0] < 2 else 'marginal' if best[0] < 8 else 'FAILS'}"
          f" (RS 25% parity corrects ~12.5% byte errors)")
