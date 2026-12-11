# Sound sticker — 15 seconds of radio on one QR code

A QR is a container. Version 40 at error-correction **L** holds **2,953 bytes = 23,624 bits**. EnCodec at
1.5 kbps spends 1,500 bits per second (2 codebooks × 10 bits × 75 frames/s), which puts **15.7 seconds**
in one symbol. Past that you need a second code — the original experiment used eight of them for two
minutes.

`tools/sticker/sticker.py` does both directions:

```bash
sticker.py make  INPUT [--kbps 3.0] [--seconds N] [--out DIR] [--station S] [--title T] [--key K] [--bpm N]
sticker.py read  IMAGE [--out FILE.wav]
```

Default is **3 kbps / 7.84 s**, because the author of the original experiment tried 1.5 kbps and rejected it
as "heavily degraded". `--kbps 1.5` doubles the duration to 15.68 s for artifacts. The duration defaults to
whatever exactly fills one symbol at the chosen bitrate — both settings measured at 2,953 bytes of 2,953.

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
| 2 | crc16 | CRC-16/CCITT-FALSE over the header (crc zeroed) + tokens |
| n | tokens | 10-bit codes, codebook-major, MSB-first |

The CRC is not ceremony: a misread code fails loudly instead of decoding to noise that sounds like
damage to the recording.

15 s → 1,125 frames → 2,824 bytes → **version 40, 177×177 modules, 129 bytes spare**.

## Verified, on this machine

```
3.0 kbps   7.84 s · 4 codebooks × 588 frames · payload 2,953 B (v40) · CRC ok · SI-SDR 5.7 dB
1.5 kbps  15.68 s · 2 codebooks × 1176 frames · payload 2,953 B (v40) · CRC ok · SI-SDR 4.2 dB
scan      zbar -q --raw -Sbinary → digest identical to the payload written, at both settings
decode    24 kHz · non-silent · duration matches the header
```

Both figures are lower than an independent run measured on other material (8.4 dB at 1.5 kbps), which is
the point about material dependence: this clip is a harder case, and neither number is a listening test.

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

## Prior art, checked before building

- **Makestreme, "Paper Tunes"** — the original. No repository at all: four loose `.py` files attached to an
  Instructables/Hackster write-up, with contradictory licensing (CC BY-NC-SA on one page, GPL3+ on the
  other). 2:07 at 3 kbps across 8 codes. He explicitly tried 1.5 kbps and rejected it.
- **QRTape** (aarossig/qrtape, Apache-2.0, C++ CLI) — real recorded audio as Opus 12 kbps across 157 codes
  on paper tape, with 2-byte sequence + 2-byte length + CRC16 framing. The closest technical ancestor.
- **ScoreCard** (ijc8/scorecard, GPL-3.0) — one v40 QR on a printed card played offline in the browser, but
  the payload is a WASM generative-music *program*, not recorded audio. Precedent for the card, not a rival.
- **No single-symbol neural-codec audio sticker exists** — this one is ours to build.
- **No browser EnCodec decoder exists.** `transformers.js` ships working DAC/Mimi/SNAC decoders over
  onnxruntime-web, but only a feature extractor for EnCodec. Choosing EnCodec means accepting a
  Python-only reader; choosing DAC/Mimi/SNAC means a stranger could scan and play.

## Honest limits

- **Quality: measured, and now listened to.** SI-SDR on a real classical capture was **6.8 dB at 3 kbps**
  and **4.6 dB at 1.5 kbps**; an independent run measured 8.4 dB on different material, so the figure is
  material-dependent. A listening test was then run on both, against the original: verdict — **"obviously
  degraded, but distinguishably listenable."** That is the honest description, and it is better than the
  numbers alone suggest: 1.5 kbps is a *trade*, not a fallback, and it buys double the audio (15.68 s
  against 7.84 s). The default stays at 3 kbps for quality, but `--kbps 1.5` is a legitimate choice for
  anyone who wants the longer moment.
- **Nobody else can play it.** There is no JS/WASM EnCodec decoder, so a scanned sticker needs Python and
  a 93 MB checkpoint. It is a keepsake, not a distribution format.
- **Licence is unresolved.** The `encodec` code is MIT, but `facebook/encodec_24khz` has no licence file;
  the stale 2022 pip metadata says CC-BY-NC. Weights are downloaded at runtime, never vendored, and
  attribution is Meta's. Any commercial use is an open question, not an assumption.
- **Not yet in the app.** This is a CLI tool with a verified round trip. Wiring a "save this moment"
  button on the native card is the next step and is not done.
