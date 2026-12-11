"""Measure the residual distortion field: what BER is left if each block's registration is perfect?

The error map from the real photos is not random — it grows left to right and outward, which is geometry,
not noise. A single global homography from four corners leaves a residual field (lens distortion, corner
localisation error, screen scaling). This measures the ceiling: with ideal LOCAL registration, does the
format read? That separates "the format is unsound" from "our fiducial geometry is too sparse".
"""
import importlib.util, json, os
import numpy as np
import cv2

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("dp", os.path.join(HERE, "decode-photo.py"))
dp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dp)

D = os.path.expanduser("~/HermesWorkspace/backups/gridcal")
CASES = [("phone250.jpg", 250), ("phone360.jpeg", 360), ("phone500.jpeg", 500)]
man = json.load(open(os.path.join(D, "manifest.json")))
BLOCK = 100            # cells per block side when measuring the field
SEARCH = 3             # +/- cells of local shift searched


def block_refined(w, e, cells, ref, outer):
    step = e["px"] if False else None
    nblk = int(np.ceil(cells / BLOCK))
    total_err, total_cells = 0, 0
    shifts = []
    for br in range(nblk):
        for bc in range(nblk):
            r0, c0 = br * BLOCK, bc * BLOCK
            r1, c1 = min(cells, r0 + BLOCK), min(cells, c0 + BLOCK)
            sub_ref = ref[r0:r1, c0:c1]
            best = (1e9, 0, 0)
            for dy in range(-SEARCH, SEARCH + 1):
                for dx in range(-SEARCH, SEARCH + 1):
                    g = sample_sub(w, e, cells, r0, r1, c0, c1, dx, dy, outer)
                    v = float((g != sub_ref).mean())
                    if v < best[0]:
                        best = (v, dx, dy)
            total_err += best[0] * (r1 - r0) * (c1 - c0)
            total_cells += (r1 - r0) * (c1 - c0)
            shifts.append((br, bc, best[1], best[2]))
    return total_err / total_cells * 100, shifts


def sample_sub(w, e, cells, r0, r1, c0, c1, dx, dy, outer):
    inner = e["px"] - 2 * outer - 2 * e["border"] - 2 * e["margin"]
    origin = outer + e["border"] + e["margin"]
    step = inner / cells
    ys = np.clip((origin + (np.arange(r0, r1) + 0.5) * step + dy * step).astype(int), 0, e["px"] - 1)
    xs = np.clip((origin + (np.arange(c0, c1) + 0.5) * step + dx * step).astype(int), 0, e["px"] - 1)
    return (w[np.ix_(ys, xs)] < 128).astype(np.uint8)


for name, cells in CASES:
    e = next(x for x in man if x["cells"] == cells)
    outer = e.get("outer", 0)
    gray = cv2.imread(os.path.join(D, name), cv2.IMREAD_GRAYSCALE)
    q, note = dp.find_sheet(gray, outer=outer, border=e["border"], px=e["px"])
    if q is None:
        print(f"  {name}: no frame"); continue
    dst = np.array([[outer, outer], [e["px"] - 1 - outer, outer],
                    [e["px"] - 1 - outer, e["px"] - 1 - outer], [outer, e["px"] - 1 - outer]], dtype=np.float32)
    M = cv2.getPerspectiveTransform(dp.order_quad(q), dst)
    w = cv2.warpPerspective(gray, M, (e["px"], e["px"]), flags=cv2.INTER_CUBIC)

    ref = dp.truth(cells, e["seed"])
    g = dp.sample_grid(w, cells, e["border"], e["margin"], e["px"], outer=outer)
    raw, k, f = dp.best_orientation(g, ref)
    ref_o = np.fliplr(np.rot90(ref, -k)) if f else np.rot90(ref, -k)

    br_ber, shifts = block_refined(w, e, cells, ref_o, outer)
    sx = np.mean([s[2] for s in shifts]); sy = np.mean([s[3] for s in shifts])
    spread_x = max(s[2] for s in shifts) - min(s[2] for s in shifts)
    spread_y = max(s[3] for s in shifts) - min(s[3] for s in shifts)
    print(f"  {name}  {cells} cells")
    print(f"    global homography BER   {raw:5.2f}%")
    print(f"    ideal local registration {br_ber:5.2f}%   (block-wise, {BLOCK} cells/block, +/-{SEARCH} cells)")
    print(f"    residual shift field     mean {sx:+.2f},{sy:+.2f} cells · range {spread_x}x{spread_y} cells")
    print(f"    verdict  {'the format reads once geometry is right' if br_ber < 2 else 'errors survive even ideal registration'}")
