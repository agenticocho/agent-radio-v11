"""How much of the phone error is recoverable with fine local registration?

Blocks of 25 cells, searched at 1-pixel granularity (+/-6 px). If the BER collapses toward zero, the
distortion is a smooth field and a denser fiducial lattice would fix it — the format is sound and our
geometry was too sparse. If it does not, the residual is in the capture itself.
"""
import importlib.util, json, os
import numpy as np
import cv2

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("dp", os.path.join(HERE, "decode-photo.py"))
dp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dp)

D = os.path.expanduser("~/HermesWorkspace/backups/gridcal")
man = json.load(open(os.path.join(D, "manifest.json")))
BLOCK, R = 25, 6


def decode(name, cells):
    e = next(x for x in man if x["cells"] == cells)
    outer = e.get("outer", 0)
    gray = cv2.imread(os.path.join(D, name), cv2.IMREAD_GRAYSCALE)
    q, _ = dp.find_sheet(gray, outer=outer, border=e["border"], px=e["px"])
    dst = np.array([[outer, outer], [e["px"] - 1 - outer, outer],
                    [e["px"] - 1 - outer, e["px"] - 1 - outer], [outer, e["px"] - 1 - outer]], dtype=np.float32)
    M = cv2.getPerspectiveTransform(dp.order_quad(q), dst)
    w = cv2.warpPerspective(gray, M, (e["px"], e["px"]), flags=cv2.INTER_CUBIC)
    ref = dp.truth(cells, e["seed"])
    g = dp.sample_grid(w, cells, e["border"], e["margin"], e["px"], outer=outer)
    _, k, f = dp.best_orientation(g, ref)
    ref_o = np.fliplr(np.rot90(ref, -k)) if f else np.rot90(ref, -k)

    inner = e["px"] - 2 * outer - 2 * e["border"] - 2 * e["margin"]
    origin = outer + e["border"] + e["margin"]
    step = inner / cells

    err_total, n_total, shifts = 0, 0, []
    for r0 in range(0, cells, BLOCK):
        for c0 in range(0, cells, BLOCK):
            r1, c1 = min(cells, r0 + BLOCK), min(cells, c0 + BLOCK)
            sub = ref_o[r0:r1, c0:c1]
            ys = (origin + (np.arange(r0, r1) + 0.5) * step).astype(int)
            xs = (origin + (np.arange(c0, c1) + 0.5) * step).astype(int)
            best = (1e9, 0, 0)
            for dy in range(-R, R + 1):
                yy = np.clip(ys + dy, 0, e["px"] - 1)
                for dx in range(-R, R + 1):
                    xx = np.clip(xs + dx, 0, e["px"] - 1)
                    v = float(((w[np.ix_(yy, xx)] < 128).astype(np.uint8) != sub).mean())
                    if v < best[0]:
                        best = (v, dx, dy)
            err_total += best[0] * sub.size
            n_total += sub.size
            shifts.append((r0, c0, best[1], best[2]))
    return float((g != ref_o).mean() * 100), err_total / n_total * 100, shifts, step


for name, cells in (("phone250.jpg", 250), ("phone360.jpeg", 360), ("phone500.jpeg", 500)):
    raw, fine, shifts, step = decode(name, cells)
    xs = [s[2] for s in shifts]; ys = [s[3] for s in shifts]
    print(f"  {name}  {cells} cells · {step:.2f} px per cell on the sheet")
    print(f"    global homography        {raw:5.2f}%")
    print(f"    fine local registration  {fine:5.2f}%   ({BLOCK} cells/block, +/-{R} px)")
    print(f"    shift field  x {min(xs):+d}..{max(xs):+d} px · y {min(ys):+d}..{max(ys):+d} px "
          f"· spread {max(xs)-min(xs)}x{max(ys)-min(ys)} px ({((max(xs)-min(xs))/step):.1f} cells)")
