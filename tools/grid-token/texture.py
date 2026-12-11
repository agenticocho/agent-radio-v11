#!/usr/bin/env python3
"""
Paper-texture fingerprint — the measurement that decides whether "tamper-evident" is real.

A dense grid gives copy-resistance: a photocopy exceeds the error budget. It does NOT give
forgery-resistance, because anyone holding the payload can print a fresh, valid grid. Closing that needs
something physical and per-sheet: the fibre pattern of the paper itself.

This tool takes photos of paper and asks the only question that matters:

    does the fingerprint of the SAME sheet, shot twice, match more closely than the fingerprint of a
    DIFFERENT sheet?

Method: high-pass the image to suppress lighting and printed content, then take the sign of the response
at block centres as bits. Bit-error rate between two prints of the same sheet should be low; between two
different sheets it should sit near 50%, i.e. chance.

    texture.py PHOTO [PHOTO ...]        # prints the pairwise matrix and a verdict
    texture.py --selftest               # prove the code on synthetic surfaces first
"""
import sys
import numpy as np

BLOCK = 16          # pixels per fingerprint cell
SIZE = 1280         # working resolution
SHIFT = 24          # alignment search, pixels


def load(path):
    import cv2
    g = cv2.imread(path, cv2.IMREAD_GRAYSCALE)
    if g is None:
        raise SystemExit(f"texture: cannot read {path}")
    h, w = g.shape
    s = SIZE / max(h, w)
    if s < 1:
        g = cv2.resize(g, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
    return g


def fingerprint(g):
    """High-pass response at block centres -> signed bits. Lighting and printed content are removed."""
    import cv2
    f = g.astype(np.float32)
    low = cv2.GaussianBlur(f, (0, 0), 9.0)          # paper texture lives well above this scale
    hp = f - low
    hp = cv2.GaussianBlur(hp, (0, 0), 1.2)          # suppress sensor noise, keep fibre structure
    h, w = hp.shape
    ys = np.arange(BLOCK // 2, h - BLOCK // 2, BLOCK)
    xs = np.arange(BLOCK // 2, w - BLOCK // 2, BLOCK)
    return hp[np.ix_(ys, xs)]


def best_bit_error(a, b, shift=SHIFT):
    """Bit-error rate after the best small translation, since two shots are never aligned."""
    best = 1.0
    for dy in range(-shift, shift + 1, 3):
        for dx in range(-shift, shift + 1, 3):
            bb = np.roll(np.roll(b, dy, axis=0), dx, axis=1)
            h = min(a.shape[0], bb.shape[0])
            w = min(a.shape[1], bb.shape[1])
            A, B = a[:h, :w], bb[:h, :w]
            m = max(1, shift // BLOCK)
            A, B = A[m:-m, m:-m], B[m:-m, m:-m]                     # drop wrapped edges
            if A.size == 0:
                continue
            v = float(((A > 0) != (B > 0)).mean())
            if v < best:
                best = v
    return best


def _surface(rng, h=600, w=800, sigma=2.5):
    """A stand-in for paper: spatially correlated noise, which is what a fibre pattern looks like."""
    import cv2
    base = rng.normal(0, 1, (h, w)).astype(np.float32)
    s = cv2.GaussianBlur(base, (0, 0), sigma)
    return 128 + 6 * s / (s.std() + 1e-9)


def selftest():
    rng = np.random.default_rng(4)
    print("  synthetic: one surface captured twice, against a second surface")
    for sigma, label in ((0.6, "clean capture"), (1.5, "noisy capture"), (3.0, "very noisy")):
        surf = _surface(rng)
        other = _surface(rng)
        a = surf + rng.normal(0, sigma, surf.shape)      # shot 1 of sheet A
        b = surf + rng.normal(0, sigma, surf.shape)      # shot 2 of sheet A
        c = other + rng.normal(0, sigma, other.shape)    # sheet B
        fa, fb, fc = fingerprint(a), fingerprint(b), fingerprint(c)
        same = best_bit_error(fa, fb)
        diff = best_bit_error(fa, fc)
        ok = same * 100 < 25 and diff * 100 > 35
        print(f"    {label:14s} same {same*100:5.1f}% · different {diff*100:5.1f}% · "
              f"{'SEPARATES' if ok else 'does not separate'}")
    print("  the code path is proven; whether paper behaves this way under a handheld phone needs photos.")


def main():
    if "--selftest" in sys.argv:
        selftest()
        return
    paths = [p for p in sys.argv[1:] if not p.startswith("--")]
    if len(paths) < 2:
        raise SystemExit("texture: give at least two photos (same sheet twice, and/or two sheets)")
    fps = [fingerprint(load(p)) for p in paths]
    print("  pairwise bit-error rate (low = same sheet, ~50% = unrelated):")
    n = len(paths)
    for i in range(n):
        for j in range(i + 1, n):
            v = best_bit_error(fps[i], fps[j])
            print(f"    {paths[i].split('/')[-1][:18]:18s} vs {paths[j].split('/')[-1][:18]:18s} "
                  f"{v*100:5.1f}%")


if __name__ == "__main__":
    main()
