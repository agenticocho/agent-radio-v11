# Spectrogram sticker — a negative result, measured

**Question:** can a printed magnitude spectrogram of a voice be decoded back to intelligible speech — the
"the picture is the payload" idea, where a human sees the voice and a machine recovers it?

**Answer: no, not at any capacity we can print.** The image holds the *shape* of a voice, not its words.

`tools/spectrogram-sticker/spectro.py` implements it honestly: `make` renders one cell per (band, frame)
through a four-tone palette, `read` samples the cells back, dequantises, and reconstructs with
Griffin–Lim. `sweep.py` searches the parameter space; `ceiling.py` separates the cost of quantisation from
the cost of synthesis.

## The measurement that matters

STOI (0..1; ~0.75 is where speech becomes reliably intelligible, >0.85 good):

| config | exact mel (no quantisation) | 3-bit quantised |
|---|---|---|
| 20 bands, 25 fps | 0.528 | 0.511 |
| 20 bands, 50 fps | **0.603** | 0.572 |
| 32 bands, 25 fps | 0.533 | 0.508 |
| 64 bands, 25 fps | 0.522 | 0.477 |

- **Quantisation costs ~0.03 STOI.** The sticker's bit budget is almost free.
- **The ceiling is the synthesis.** Even with perfect, unquantised data the path tops out near 0.60.
- **More Griffin–Lim iterations do not help:** 128 → 0.533, 512 → 0.539.
- **More bits do not help, and at low frame rates they hurt** — before per-frame gain was added, adding
  bits made it *worse*, because absolute-level quantisation collapsed quiet syllables to silence.

## Why it fails

Magnitude-only reconstruction throws phase away, and Griffin–Lim cannot recover it well enough for speech.
The good mel-spectrogram vocoders that do work are neural (HiFi-GAN and relatives) — a ~50 MB model, which
destroys the portability that was the entire point of putting audio on paper.

## Why it also fails as art

The rendered strip is 64 bands × 684 frames — a 10.7:1 ribbon of hard-edged cells. Each band spans ~125 Hz,
which is too coarse to show vowel formants (they need roughly 25 Hz), and the blocky 3-bit cells erase the
smooth formant tracks that make a spectrogram readable. A viewer with no context sees a barcode. Measured
by eye as well as by metric: **it reads as a data ribbon, not as speech.**

## What this leaves

- The spectrogram picture is **not** a viable speech carrier. Do not rebuild it expecting intelligibility.
- Audio on paper still works — but through a neural codec on a dense grid, which was already measured
  listenable ("obviously degraded, but distinguishably listenable" at 1.5–3 kbps EnCodec).
- The spectrogram panel survives only as decoration, and a decorative element that claims to carry the
  sound while it cannot is worse than no decoration.

## Commands

```bash
python3 -m venv .venv-spectro && .venv-spectro/bin/pip install numpy scipy librosa soundfile pystoi pillow
.venv-spectro/bin/python tools/spectrogram-sticker/spectro.py make ref.wav --out out --fps 25 --bands 32 --bits 3
.venv-spectro/bin/python tools/spectrogram-sticker/spectro.py read out/spectro.png --ref ref.wav
.venv-spectro/bin/python tools/spectrogram-sticker/sweep.py     # parameter search
.venv-spectro/bin/python tools/spectrogram-sticker/ceiling.py   # quantisation vs synthesis
```
