# Sound sticker — 15 seconds of radio on one QR code

A QR is a container. Version 40 at error-correction **L** holds **2,953 bytes = 23,624 bits**. EnCodec at
1.5 kbps spends 1,500 bits per second (2 codebooks × 10 bits × 75 frames/s), which puts **15.7 seconds**
in one symbol. Past that you need a second code — the original experiment used eight of them for two
minutes.

`tools/sticker/sticker.py` does both directions:

```bash
sticker.py make  INPUT [--seconds 15] [--out DIR] [--station S] [--title T] [--key K] [--bpm N]
sticker.py read  IMAGE [--out FILE.wav]
```

`make` writes `sticker.png` (the bare code), `card.png` (a printable card with station, time, key and the
code) and `sticker.json` (the payload digest, so the round trip can be checked byte for byte rather than
by ear).

## Setup

```bash
python3.14 -m venv .venv-sticker && .venv-sticker/bin/pip install encodec soundfile qrcode pillow
brew install zbar            # for reading; qrencode is optional
```

Measured on this machine: `encodec 0.1.1` builds from sdist on Python 3.14 with no compiler trouble and
pulls torch 2.15. The venv is ~1.4 GB, which is the real cost of the experiment.

## Payload format

All little-endian, 11-byte header:

| bytes | field | value |
|---|---|---|
| 4 | magic | `ARS1` |
| 1 | version | 1 |
| 1 | sample rate | kHz, 24 |
| 1 | codebooks | 2 |
| 2 | frames | 75 per second |
| 1 | flags | bit 0 = mono |
| 1 | reserved | 0 |
| n | tokens | 10-bit codes, codebook-major, MSB-first |

15 s → 1,125 frames → 2,824 bytes → **version 40, 177×177 modules, 129 bytes spare**.

## Verified, on this machine

```
make    15.0 s @ 1.5 kbps · 2 codebooks × 1125 frames · payload 2,824 B of 2,953 (v40)
scan    zbar -q --raw -Sbinary → 2,824 B → sha256 identical to the payload written
decode  15.00 s · 24 kHz · rms 0.18 (not silence)
```

Survival under camera-like degradation (rotate → Gaussian blur → JPEG):

| condition | result |
|---|---|
| clean JPEG q95 | decoded, bytes identical |
| 1.5° rotation + blur σ1.0 + q85 | decoded, bytes identical |
| 3° + blur σ1.6 + q70 | **failed** |
| 6° + blur σ1.6 + q60 | **failed** |

So: print it square and large. A v40 symbol at 1,850 px is 0.34 mm per module, which is the edge of what
a camera resolves cleanly. **Print at ≥ 8 cm** (≥ 0.4 mm per module) and scan straight on.

## Two traps, both measured

**zbar must be told the payload is binary.** Without `-Sbinary` zbar hands back the data as *text*, so
every byte ≥ 0x80 arrives UTF-8 expanded (`0x99 → C2 99`) — 2,824 bytes of payload came back as 4,289 and
no longer matched. `-Sbinary` returns it byte-exact.

**OpenCV cannot read this.** `cv2.QRCodeDetector` returns a `str` and truncates at the first NUL byte,
which silently destroys a binary payload: measured 470 of 2,953 bytes surviving at version 40. Use zbar.

**The PyPI API is the old one.** `model.encode(x)` takes one argument (set the bitrate with
`set_target_bandwidth()` first), and `model.decode()` wants a list of `(codes, scale)` pairs — a bare
tensor raises `not enough values to unpack`, which reads like a shape bug and is not.

## Honest limits

- **Quality is rough.** Measured **SI-SDR 4.2 dB** on the test clip — recognisable, not pleasant. An
  earlier independent run measured 8.4 dB on different material; the figure is material-dependent and
  both are far below what anyone would call good audio.
- **Nobody else can play it.** There is no JS/WASM EnCodec decoder, so a scanned sticker needs Python and
  a 93 MB checkpoint. It is a keepsake, not a distribution format.
- **Licence is unresolved.** The `encodec` code is MIT, but `facebook/encodec_24khz` has no licence file;
  the stale 2022 pip metadata says CC-BY-NC. Weights are downloaded at runtime, never vendored, and
  attribution is Meta's. Any commercial use is an open question, not an assumption.
- **Not yet in the app.** This is a CLI tool with a verified round trip. Wiring a "save this moment"
  button on the native card is the next step and is not done.
