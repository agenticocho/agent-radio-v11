"""Where do the bit errors live? Edges mean lens distortion; uniform means blur or moire."""
import importlib.util, json, os, sys
import numpy as np
import cv2

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("dp", os.path.join(HERE, "decode-photo.py"))
dp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dp)

D = os.path.expanduser("~/HermesWorkspace/backups/gridcal")
CASES = [("phone250.jpg", 250), ("phone360.jpeg", 360), ("phone500.jpeg", 500)]
man = json.load(open(os.path.join(D, "manifest.json")))

for name, cells in CASES:
    e = next(x for x in man if x["cells"] == cells)
    gray = cv2.imread(os.path.join(D, name), cv2.IMREAD_GRAYSCALE)
    q, note = dp.find_sheet(gray, outer=e.get("outer", 0), border=e["border"], px=e["px"])
    if q is None:
        print(f"  {name}: no frame ({note})")
        continue
    dst = np.array([[e.get("outer", 0), e.get("outer", 0)],
                    [e["px"] - 1 - e.get("outer", 0), e.get("outer", 0)],
                    [e["px"] - 1 - e.get("outer", 0), e["px"] - 1 - e.get("outer", 0)],
                    [e.get("outer", 0), e["px"] - 1 - e.get("outer", 0)]], dtype=np.float32)
    M = cv2.getPerspectiveTransform(dp.order_quad(q), dst)
    w = cv2.warpPerspective(gray, M, (e["px"], e["px"]), flags=cv2.INTER_CUBIC)
    ref = dp.truth(cells, e["seed"])
    grid = dp.sample_grid(w, cells, e["border"], e["margin"], e["px"], outer=e.get("outer", 0))
    raw, k, f = dp.best_orientation(grid, ref)
    ref_o = np.fliplr(np.rot90(ref, -k)) if f else np.rot90(ref, -k)
    grid = np.fliplr(np.rot90(grid, k)) if f else np.rot90(grid, k)

    # widen the offset search: the phone's geometry may be several pixels out
    best = (raw, 0, 0)
    for dy in range(-10, 11):
        for dx in range(-10, 11):
            v = dp.ber(dp.sample_grid(w, cells, e["border"], e["margin"], e["px"], dx, dy,
                                      outer=e.get("outer", 0)), ref_o)
            if v < best[0]:
                best = (v, dx, dy)
    print(f"  {name}: {cells} cells · raw {raw:.2f}% · best offset {best[0]:.2f}% at {best[1]:+d},{best[2]:+d}")
    g = dp.sample_grid(w, cells, e["border"], e["margin"], e["px"], best[1], best[2], outer=e.get("outer", 0))
    err = (g != ref_o)
    print("    error map, 8x8 regions (each cell is % BER):")
    n = cells // 8
    for r in range(8):
        row = []
        for c in range(8):
            block = err[r * n:(r + 1) * n, c * n:(c + 1) * n]
            row.append(f"{block.mean()*100:3.0f}")
        print("      " + " ".join(row))
    print(f"    centre ring: {err[n:n*7, n:n*7].mean()*100:.1f}%   outer ring: "
          f"{(err.sum() - err[n:n*7, n:n*7].sum()) / max(1, err.size - (n*6)**2)*100:.1f}%")
