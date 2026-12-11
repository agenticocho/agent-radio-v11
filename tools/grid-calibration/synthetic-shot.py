"""Simulate a phone photograph of a screen showing a calibration sheet, then report what the decoder makes
of it. This proves the decode path before any real photo exists."""
import os, subprocess, sys, json
import numpy as np
import cv2

OUT = "/tmp/gridcal"
SHEET = OUT


def fake_photo(path, out, tilt=0.06, blur=1.1, noise=6, jpeg=88, scale=0.62):
    img = cv2.imread(path, cv2.IMREAD_GRAYSCALE)
    h, w = img.shape
    # place the sheet on a dark desk-ish background, seen at a slight angle like a handheld shot
    canvas = np.full((int(h * 1.5), int(w * 1.5)), 28, dtype=np.uint8)
    ox, oy = int(w * 0.25), int(h * 0.25)
    src = np.array([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]], dtype=np.float32)
    jitter = tilt * w
    dst = np.array([[ox + jitter, oy], [ox + w - 1 - jitter, oy + jitter * 0.4],
                    [ox + w - 1, oy + h - 1 - jitter * 0.3], [ox + jitter * 0.5, oy + h - 1]],
                   dtype=np.float32)
    M = cv2.getPerspectiveTransform(src, dst)
    warped = cv2.warpPerspective(img, M, (canvas.shape[1], canvas.shape[0]),
                                 flags=cv2.INTER_LINEAR, borderValue=28)
    mask = cv2.warpPerspective(np.full_like(img, 255), M, (canvas.shape[1], canvas.shape[0]))
    canvas = np.where(mask > 0, warped, canvas)
    if blur:
        canvas = cv2.GaussianBlur(canvas, (0, 0), blur)
    if noise:
        canvas = np.clip(canvas.astype(float) + np.random.default_rng(3).normal(0, noise, canvas.shape), 0, 255).astype(np.uint8)
    if scale != 1.0:                      # the phone downsamples to its own resolution
        canvas = cv2.resize(canvas, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    cv2.imwrite(out, canvas, [cv2.IMWRITE_JPEG_QUALITY, jpeg])
    return out


if __name__ == "__main__":
    man = json.load(open(os.path.join(SHEET, "manifest.json")))
    print("  synthetic phone photographs of each sheet:")
    for e in man:
        cells = e["cells"]
        src = os.path.join(SHEET, e["file"])
        photo = os.path.join(SHEET, f"fake-{cells}.jpg")
        fake_photo(src, photo)
        r = subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), "decode-photo.py"),
                            photo, "--sheet", SHEET, "--cells", str(cells)],
                           capture_output=True, text=True)
        lines = [ln for ln in r.stdout.splitlines() if any(k in ln for k in ("raw BER", "refined", "half-cell", "verdict", "warp"))]
        print(f"    {cells} cells ({e['px_per_cell']:.2f} px/cell on sheet)")
        for ln in lines:
            print(f"      {ln.strip()}")
        if r.returncode != 0:
            print("      ERROR:", r.stderr.strip().splitlines()[-1] if r.stderr else "")
