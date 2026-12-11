"""Where is the ceiling? Run the same mel -> Griffin-Lim path with NO quantisation.

If the unquantised round trip also scores poorly on STOI, the sticker's bits are not the bottleneck and
no amount of extra capacity will fix it: the synthesis is. If it scores well, the quantiser is the limit
and the sweep above is meaningful.
"""
import numpy as np, librosa
from pystoi import stoi

REF = "/tmp/spectro/ref.wav"
SR = 16000
y, _ = librosa.load(REF, sr=SR, mono=True)


def roundtrip(bands, fps, bits=None, rng=40.0, n_iter=128):
    hop = int(round(SR / fps))
    mel = librosa.feature.melspectrogram(y=y, sr=SR, n_fft=1024, hop_length=hop, n_mels=bands,
                                         fmin=60, fmax=SR // 2 - 100, power=2.0)
    db = librosa.power_to_db(mel, ref=np.max, top_db=80)
    frame_max = db.max(axis=0, keepdims=True)
    rel = db - frame_max
    if bits:                                     # quantise the shape and the gain, as the sticker does
        levels = 2 ** bits
        rel = np.clip(((rel + rng) / rng * levels).astype(int), 0, levels - 1)
        rel = -rng + (rel + 0.5) / levels * rng
    m = librosa.db_to_power(rel)                 # shape only, absolute level applied below
    m = m / m.max() * 10 ** (frame_max.max() / 10)   # restore a sane overall level
    stft_mag = librosa.feature.inverse.mel_to_stft(m, sr=SR, n_fft=1024, power=2.0)
    out = librosa.griffinlim(np.sqrt(np.maximum(stft_mag, 0)), hop_length=hop, n_fft=1024,
                             n_iter=n_iter, random_state=0)
    n = min(len(y), len(out))
    return stoi(y[:n], out[:n], SR, extended=False), out[:n]


print("  STOI for the same synthesis path, with and without quantisation")
print(f"  {'config':>26} {'exact mel':>10} {'quantised':>10}")
for bands in (20, 32, 64):
    for fps in (25, 50):
        s_exact, _ = roundtrip(bands, fps, bits=None)
        s_q, _ = roundtrip(bands, fps, bits=3)
        print(f"  {bands:>3} bands {fps:>3} fps {3:>6}bit {s_exact:10.3f} {s_q:10.3f}")

print()
print("  and the same with more Griffin-Lim iterations, to see if phase is the limit")
for it in (128, 512):
    s, _ = roundtrip(32, 25, bits=None, n_iter=it)
    print(f"    exact mel, 32 bands 25 fps, {it:3d} iterations -> STOI {s:.3f}")
