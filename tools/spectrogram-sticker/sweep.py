"""Sweep the spectrogram-sticker parameter space and report STOI for each.

The design discussion assumed 64 bands x 2 bits was a reasonable operating point. It is not: 2 bits over
an 80 dB range is 20 dB per step, which flattens speech into noise. Classic channel vocoders used ~20
bands at 4-5 bits over a compressed range, so the sweep spans that region as well as the original one.
"""
import subprocess, sys, os, json, itertools
import numpy as np

VENV = sys.executable
TOOL = os.path.join(os.path.dirname(__file__), "..", "..", "tools", "spectrogram-sticker", "spectro.py")
WORK = "/tmp/spectro-sweep"
REF = "/tmp/spectro/ref.wav"

import librosa, soundfile as sf
from pystoi import stoi


def run(cfg):
    out = os.path.join(WORK, f"b{cfg['bands']}_q{cfg['bits']}_f{cfg['fps']}_r{cfg['rng']}")
    os.makedirs(out, exist_ok=True)
    env = dict(os.environ)
    r = subprocess.run([VENV, TOOL, "make", REF, "--out", out, "--fps", str(cfg["fps"]),
                        "--bands", str(cfg["bands"]), "--bits", str(cfg["bits"]),
                        "--range", str(cfg["rng"]), "--cell", "4"],
                       capture_output=True, text=True, env=env)
    if r.returncode != 0:
        return None, r.stderr[-200:]
    r = subprocess.run([VENV, TOOL, "read", os.path.join(out, "spectro.png"), "--out",
                        os.path.join(out, "rec.wav")], capture_output=True, text=True, env=env)
    if r.returncode != 0:
        return None, r.stderr[-200:]
    ref, sr = librosa.load(REF, sr=16000, mono=True)
    est, _ = librosa.load(os.path.join(out, "rec.wav"), sr=16000, mono=True)
    n = min(len(ref), len(est))
    s = stoi(ref[:n], est[:n], sr, extended=False)
    bps = (cfg["bands"] * cfg["bits"] + 6) * cfg["fps"]
    return (s, bps, bps * 180 / 8 / 1024), None


if __name__ == "__main__":
    cfgs = []
    for bands, bits, fps, rng in itertools.product((16, 20, 32), (3, 4), (25, 33), (40, 55)):
        cfgs.append({"bands": bands, "bits": bits, "fps": fps, "rng": rng})
    rows = []
    for c in cfgs:
        try:
            res, err = run(c)
        except Exception as e:
            res, err = None, str(e)[-120:]
        if res is None:
            print(f"  {c} FAILED {err}")
            continue
        s, bps, kb3min = res
        rows.append((s, c, bps, kb3min))
        print(f"  bands {c['bands']:2d} bits {c['bits']} fps {c['fps']} range {c['rng']:2d}dB -> "
              f"STOI {s:.3f}  {bps/1000:.2f} kbps  {kb3min:5.1f} kB per 3 min")
    rows.sort(reverse=True)
    print("\n  BEST BY INTELLIGIBILITY")
    for s, c, bps, kb in rows[:6]:
        print(f"    STOI {s:.3f}  bands {c['bands']} bits {c['bits']} fps {c['fps']} range {c['rng']}dB"
              f"  {bps/1000:.2f} kbps  {kb:.1f} kB/3min")
    print("\n  BEST PER KILOBYTE (STOI >= 0.60)")
    ok = [r for r in rows if r[0] >= 0.60]
    for s, c, bps, kb in sorted(ok, key=lambda r: r[3])[:5]:
        print(f"    {kb:5.1f} kB/3min  STOI {s:.3f}  bands {c['bands']} bits {c['bits']} fps {c['fps']} range {c['rng']}dB")
