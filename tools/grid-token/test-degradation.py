"""How much abuse does the low-density token take before it stops verifying?

Synthetic phone photographs at increasing severity: perspective, lens blur, JPEG, sensor noise, and the
downscale a phone applies. The token is 40x40 cells in a 1600 px render, so ~35 px per cell — the
hypothesis is that it survives far more than the 250-cell calibration sheets, because at this density the
measured 0.31% lens drift is a fifth of a cell.
"""
import json, os, subprocess, sys
import numpy as np
import cv2

HERE = os.path.dirname(os.path.abspath(__file__))
D = "/tmp/token"
CASES = [
    ("mild",      0.04, 1.2, 90, 0.90, 4),
    ("moderate",  0.08, 2.0, 75, 0.60, 8),
    ("heavy",     0.14, 3.2, 55, 0.35, 12),
    ("brutal",    0.20, 5.0, 40, 0.25, 18),
    ("print-like", 0.05, 2.6, 70, 0.50, 6),
    ("extreme",   0.25, 7.0, 35, 0.18, 24),
    ("absurd",    0.30, 10.0, 25, 0.12, 30),
]


def shoot(src, dst, tilt, blur, q, scale, noise):
    img = cv2.imread(src, cv2.IMREAD_GRAYSCALE)
    h, w = img.shape
    canvas = np.full((int(h * 1.45), int(w * 1.45)), 30, dtype=np.uint8)
    ox, oy = int(w * 0.22), int(h * 0.22)
    s = np.array([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]], dtype=np.float32)
    j = tilt * w
    d = np.array([[ox + j, oy], [ox + w - 1 - j * 0.6, oy + j * 0.5],
                  [ox + w - 1, oy + h - 1 - j * 0.4], [ox + j * 0.4, oy + h - 1]], dtype=np.float32)
    M = cv2.getPerspectiveTransform(s, d)
    warped = cv2.warpPerspective(img, M, (canvas.shape[1], canvas.shape[0]), borderValue=30)
    mask = cv2.warpPerspective(np.full_like(img, 255), M, (canvas.shape[1], canvas.shape[0]))
    out = np.where(mask > 0, warped, canvas)
    if blur:
        out = cv2.GaussianBlur(out, (0, 0), blur)
    if noise:
        out = np.clip(out.astype(float) + np.random.default_rng(11).normal(0, noise, out.shape), 0, 255).astype(np.uint8)
    if scale != 1.0:
        out = cv2.resize(out, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    cv2.imwrite(dst, out, [cv2.IMWRITE_JPEG_QUALITY, q])
    return out.shape


if __name__ == "__main__":
    print("  token: 40x40 cells, ~35 px per cell in the render")
    for name, tilt, blur, q, scale, noise in CASES:
        photo = os.path.join(D, f"deg-{name}.jpg")
        shape = shoot(os.path.join(D, "token.png"), photo, tilt, blur, q, scale, noise)
        r = subprocess.run([sys.executable, os.path.join(HERE, "gridtoken.py"), "read", photo,
                            "--json", os.path.join(D, "token.json")], capture_output=True, text=True)
        ok = "signature VALID" in r.stdout
        corr = next((ln.split("corrected")[1].strip() for ln in r.stdout.splitlines() if "corrected" in ln), "n/a")
        err = r.stderr.strip().splitlines()[-1] if r.returncode and r.stderr else ""
        print(f"    {name:11s} tilt {tilt:.2f} blur {blur:3.1f} jpeg {q:3d} scale {scale:.2f} "
              f"noise {noise:2d} → photo {shape[1]}x{shape[0]} · "
              f"{'VERIFIED' if ok else 'FAILED'} · {corr}"
              + (f" · {err[:60]}" if err else ""))
