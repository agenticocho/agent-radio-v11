"""Is the residual error blur, or is it the format?

Two measurements:
  1. the intensity separation between dark and light cells at the sampled centres — a clean read is
     strongly bimodal, blur pulls both populations toward the middle
  2. a controlled experiment: resample the pristine sheet the way a fullscreen image viewer does
     (bicubic upscale to screen size) and re-run the same decode path. If that alone reproduces the
     observed error rate, the photo measured the display, not the format.
"""
import importlib.util, json, os, sys
import numpy as np
import cv2

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("dp", os.path.join(HERE, "decode-photo.py"))
dp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dp)

D = os.path.expanduser("~/HermesWorkspace/backups/gridcal")
man = json.load(open(os.path.join(D, "manifest.json")))


def warp_photo(name, cells):
    e = next(x for x in man if x["cells"] == cells)
    outer = e.get("outer", 0)
    gray = cv2.imread(os.path.join(D, name), cv2.IMREAD_GRAYSCALE)
    q, _ = dp.find_sheet(gray, outer=outer, border=e["border"], px=e["px"])
    if q is None:
        return None, e
    dst = np.array([[outer, outer], [e["px"] - 1 - outer, outer],
                    [e["px"] - 1 - outer, e["px"] - 1 - outer], [outer, e["px"] - 1 - outer]], dtype=np.float32)
    M = cv2.getPerspectiveTransform(dp.order_quad(q), dst)
    return cv2.warpPerspective(gray, M, (e["px"], e["px"]), flags=cv2.INTER_CUBIC), e


def centres(w, e, cells):
    inner = e["px"] - 2 * e.get("outer", 0) - 2 * e["border"] - 2 * e["margin"]
    origin = e.get("outer", 0) + e["border"] + e["margin"]
    step = inner / cells
    ys = (origin + (np.arange(cells) + 0.5) * step).astype(int)
    xs = ys
    return w[np.ix_(ys, xs)].astype(float)


print("  1. intensity separation at cell centres (255 = white, 0 = black)")
for name, cells in (("phone250.jpg", 250), ("phone360.jpeg", 360), ("phone500.jpeg", 500)):
    w, e = warp_photo(name, cells)
    if w is None:
        print(f"    {name}: no frame"); continue
    v = centres(w, e, cells).ravel()
    lo, hi = np.percentile(v, 10), np.percentile(v, 90)
    mid = np.mean((v > 90) & (v < 165))
    print(f"    {name:16s} p10 {lo:5.1f} · p90 {hi:5.1f} · separation {hi-lo:5.1f} "
          f"· cells stuck mid-grey {mid*100:4.1f}%")

print()
print("  2. what a fullscreen image viewer does: bicubic upscale of the pristine sheet")
for cells in (250, 360, 500):
    sheet = cv2.imread(os.path.join(D, f"sheet-{cells}.png"), cv2.IMREAD_GRAYSCALE)
    for factor, label in ((1.29, "matched to the phone photo (1.29x)"), (1.00, "1:1, no scaling")):
        up = cv2.resize(sheet, None, fx=factor, fy=factor, interpolation=cv2.INTER_CUBIC)
        cv2.imwrite("/tmp/scaled.png", up)
        r = os.popen(f'"{sys.executable}" "{os.path.join(HERE, "decode-photo.py")}" /tmp/scaled.png '
                     f'--sheet "{D}" --cells {cells} 2>/dev/null').read()
        refined = [ln.split()[1] for ln in r.splitlines() if "refined" in ln]
        print(f"    {cells} cells · {label:32s} -> refined BER {refined[0] if refined else 'n/a'}")
