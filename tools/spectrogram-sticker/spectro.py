#!/usr/bin/env python3
"""
Spectrogram sticker — the picture is the sound.

Path B from the design discussion: store a magnitude spectrogram as a printed image and recover audio
from it by inverse STFT. No dual use, so no bits are spent on appearances; what you pay instead is phase,
which is estimated by Griffin-Lim and therefore approximate.

Layout: one cell per (band, frame). 64 bands x 20 frames/s x 2 bits = 2.56 kbps, which puts a 3-minute
vocal in about 44% of a 100 mm square at 600 dpi.

The renderer uses a four-tone palette, so the picture is invertible: the decoder maps each cell back to
the nearest of the same four colours and recovers the exact level. Art is free when it is a palette
choice rather than a competitor for bits.

    spectro.py make INPUT [--out DIR] [--fps 20] [--bands 64] [--bits 2] [--cell 6]
    spectro.py read IMAGE [--out FILE.wav] [--ref REFERENCE.wav]
"""
import argparse, json, math, os, sys

import numpy as np

BANDS_DEFAULT, FPS_DEFAULT, BITS_DEFAULT = 64, 20, 2
SR = 16000

# four tones, dark to bright: a print palette, not a data palette
PALETTE = [(18, 22, 34), (58, 92, 112), (168, 152, 120), (247, 242, 224)]


def die(msg, code=1):
    print(f"spectro: {msg}", file=sys.stderr)
    sys.exit(code)


GAIN_BITS = 6          # per-frame energy, sent separately exactly as a channel vocoder does


def quantise_gain(frame_max_db, bits=GAIN_BITS, rng=70.0):
    levels = 2 ** bits
    return np.clip(((frame_max_db - (-rng)) / rng * levels).astype(int), 0, levels - 1)


def dequantise_gain(idx, bits=GAIN_BITS, rng=70.0):
    levels = 2 ** bits
    return -rng + (idx + 0.5) / levels * rng


def quantise(db, bits, rng):
    # The dynamic range is the real parameter. 2 bits over 80 dB is 20 dB per step, which reduces speech
    # to noise; the useful range is much narrower.
    lo, hi = -float(rng), 0.0
    levels = 2 ** bits
    idx = np.clip(((db - lo) / (hi - lo) * levels).astype(int), 0, levels - 1)
    return idx


def dequantise(idx, bits, rng):
    lo, hi = -float(rng), 0.0
    levels = 2 ** bits
    db = lo + (idx + 0.5) / levels * (hi - lo)
    return db


def cmd_make(a):
    import librosa
    import soundfile as sf
    from PIL import Image

    y, _ = librosa.load(a.input, sr=SR, mono=True)
    hop = max(1, int(round(SR / a.fps)))
    n_fft = 1024
    mel = librosa.feature.melspectrogram(y=y, sr=SR, n_fft=n_fft, hop_length=hop,
                                         n_mels=a.bands, fmin=60, fmax=SR // 2 - 100, power=2.0)
    db = librosa.power_to_db(mel, ref=np.max, top_db=80)
    # Quantise the spectral SHAPE, not absolute level: sending frame energy separately is what keeps
    # quiet syllables from collapsing to digital silence, and it is why more bits previously made
    # intelligibility worse rather than better.
    frame_max = db.max(axis=0, keepdims=True)
    rel = db - frame_max
    idx = quantise(rel, a.bits, a.range)              # (bands, frames)
    gain = quantise_gain(frame_max[0])
    bands, frames = idx.shape

    # render one cell per (band, frame); bands run bottom-up so low frequencies sit at the bottom
    cell = a.cell
    img = np.zeros((bands * cell, frames * cell, 3), dtype=np.uint8)
    for b in range(bands):
        row = (bands - 1 - b) * cell
        for f in range(frames):
            img[row:row + cell, f * cell:(f + 1) * cell] = PALETTE[int(idx[b, f]) % len(PALETTE)]

    os.makedirs(a.out, exist_ok=True)
    png = os.path.join(a.out, "spectro.png")
    Image.fromarray(img).save(png)

    info = {"file": os.path.basename(a.input), "sr": SR, "fps": a.fps, "bands": a.bands, "bits": a.bits, "range": a.range,
            "n_fft": n_fft, "hop": hop, "cell": cell, "frames": int(frames), "seconds": frames / a.fps,
            "palette": PALETTE, "levels": int(idx.max()) + 1,
            "cells": int(bands * frames), "gainBits": GAIN_BITS, "gain": [int(g) for g in gain],
            "bits_total": int(bands * frames * a.bits)}
    with open(os.path.join(a.out, "spectro.json"), "w") as fh:
        json.dump(info, fh)          # compact: a 3-minute vocal is thousands of gain values

    print(f"  source    {len(y)/SR:.2f}s at {SR} Hz")
    total_bits = bands * frames * a.bits + frames * GAIN_BITS
    print(f"  grid      {bands} bands x {frames} frames = {info['cells']:,} cells + {frames} gain values "
          f"({total_bits/8/1024:.1f} KiB, {total_bits/(frames/a.fps):.0f} bps)")
    info["bits_total"] = int(total_bits)
    print(f"  image     {img.shape[1]} x {img.shape[0]} px at {cell} px per cell")
    print(f"  wrote     {png}")
    return 0


def read_cells(path, cell):
    from PIL import Image
    arr = np.array(Image.open(path).convert("RGB")).astype(int)
    h, w, _ = arr.shape
    if h % cell or w % cell:
        die(f"image {w}x{h} is not a whole number of {cell} px cells")
    bands, frames = h // cell, w // cell
    pal = np.array(PALETTE, dtype=int)
    out = np.zeros((bands, frames), dtype=int)
    for b in range(bands):
        y = b * cell + cell // 2
        for f in range(frames):
            x = f * cell + cell // 2
            px = arr[y, x]
            out[bands - 1 - b, f] = int(np.argmin(((pal - px) ** 2).sum(axis=1)))
    return out


def cmd_read(a):
    import librosa
    import soundfile as sf

    with open(os.path.join(os.path.dirname(a.image), "spectro.json")) as fh:
        info = json.load(fh)
    idx = read_cells(a.image, info["cell"])
    bands, frames = idx.shape
    print(f"  cells     {bands} x {frames} read back")

    db = dequantise(idx, info["bits"], info.get("range", 55))
    g = np.array(info["gain"], dtype=float)
    db = db + dequantise_gain(g, info.get("gainBits", GAIN_BITS))[None, :info["frames"]]
    mel = librosa.db_to_power(db)
    # mel -> linear magnitude -> Griffin-Lim: phase is gone, so it is estimated, not recovered
    # power=2.0 because db_to_power returns a power spectrogram, matching how mel_to_stft expects it
    stft_mag = librosa.feature.inverse.mel_to_stft(mel, sr=info["sr"], n_fft=info["n_fft"], power=2.0)
    audio = librosa.griffinlim(np.sqrt(np.maximum(stft_mag, 0)), hop_length=info["hop"],
                               n_fft=info["n_fft"], n_iter=128, random_state=0)

    dest = a.out or os.path.join(os.path.dirname(a.image), "recovered.wav")
    sf.write(dest, audio, info["sr"])
    print(f"  audio     {len(audio)/info['sr']:.2f}s -> {dest}")

    if a.ref:
        try:
            from pystoi import stoi
            ref, _ = librosa.load(a.ref, sr=info["sr"], mono=True)
            n = min(len(ref), len(audio))
            score = stoi(ref[:n], audio[:n], info["sr"], extended=False)
            # SI-SDR with the best global gain, no delay search (Griffin-Lim preserves frame timing)
            r, e = ref[:n], audio[:n]
            alpha = float(np.dot(e, r) / max(np.dot(e, e), 1e-12))
            err = alpha * e - r
            sdr = 10 * math.log10(float(np.sum(r ** 2) / max(np.sum(err ** 2), 1e-12)))
            print(f"  STOI      {score:.3f}   (0..1; >0.75 intelligible, >0.85 good, >0.95 excellent)")
            print(f"  SI-SDR    {sdr:.1f} dB")
        except ImportError:
            print("  STOI not available in this interpreter")
    return 0


def main():
    p = argparse.ArgumentParser(description="store audio as a printed spectrogram")
    sub = p.add_subparsers(dest="cmd", required=True)
    m = sub.add_parser("make")
    m.add_argument("input")
    m.add_argument("--out", default=".")
    m.add_argument("--fps", type=int, default=FPS_DEFAULT)
    m.add_argument("--bands", type=int, default=BANDS_DEFAULT)
    m.add_argument("--bits", type=int, default=BITS_DEFAULT)
    m.add_argument("--range", type=int, default=55, help="dB range quantised; narrow is coarser but clearer")
    m.add_argument("--cell", type=int, default=6)
    m.set_defaults(fn=cmd_make)
    r = sub.add_parser("read")
    r.add_argument("image")
    r.add_argument("--out")
    r.add_argument("--ref")
    r.set_defaults(fn=cmd_read)
    a = p.parse_args()
    sys.exit(a.fn(a))


if __name__ == "__main__":
    main()
