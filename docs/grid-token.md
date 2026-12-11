# Grid token — low density, signed, with room for a paper fingerprint

A 40×40 cell square carrying an id, a timestamp, a texture field and an **Ed25519 signature**.

## Why low density

Measured on real phone photos, the phone's lens drifts **0.31% of the sheet width**. Expressed in cells
that is 0.78 cells at 250 cells across — enough to break a four-corner solve — and **0.12 cells at 40**.
At token density the registration problem simply does not arise, so no local-anchor lattice is needed.

The token needs 104 bytes of content. A 40×40 grid holds 186 bytes of Reed-Solomon codeword, so there is
room for 62 bytes of parity (31 correctable byte errors) and a wide margin.

## Payload

| bytes | field |
|---|---|
| 4 | magic `ART1` |
| 1 | version |
| 8 | id, random per token |
| 5 | issued, seconds since 2020-01-01 |
| 8 | texture fingerprint (zero until the PUF test says it is stable) |
| 32 | Ed25519 public key |
| 64 | signature over all of the above |
| 2 | CRC-16/CCITT |

## Measured envelope

Synthetic phone photographs, increasing severity. The reader must rectify, sample, Reed-Solomon decode and
verify the signature:

| case | photo size | result |
|---|---|---|
| clean render | 1600×1600 | verified, 0 byte errors |
| mild | 2088×2088 | verified, 0 |
| moderate | 1392×1392 | verified, 0 |
| heavy | 812×812 | verified, 0 |
| **brutal** | **580×580** | **verified, 0** |
| extreme | 418×418 | no frame found |
| absurd | 278×278 | no frame found |

The envelope is about **14 px per cell** in the photo; below that the frame ring blurs into the margin and
detection fails before decoding does.

## What a valid read proves, and what it does not

- **Proves:** the sheet decoded, the bytes are intact, and the payload was signed by the holder of that key.
- **Does not prove:** that this sheet was made by us. Anyone with a valid payload can print their own grid —
  and it reproduces exactly, which was verified earlier when a scan returned a byte-identical digest.

Closing that gap needs the paper fingerprint. `texture.py` is the instrument: it high-passes the image,
takes the sign of the response at block centres as bits, and reports the best-aligned bit-error rate
between two photos. Low means same sheet, ~50% means unrelated.

Proven on synthetic surfaces before any real paper: **same sheet 0.9–5.9%, different sheet 45–47%**, holding
even at heavy capture noise.

## Bugs this prototype found

1. **Naming the file `token.py` shadows Python's stdlib `token`**, which `inspect` imports, which numpy
   imports — every numpy import then dies with a misleading C-extension error. It is `gridtoken.py`.
2. **Ring topology alone picks the dark room.** On a photo of a sheet in a dark room, the room is also a
   dark ring enclosing the sheet, and it is bigger. Scoring must look at what is *outside*: the frame has a
   white margin, the room does not.
3. **A contrast score is gamed by dense grid cells** ringed with white. The test that works is structural —
   a band that is dark *all the way round* (≥85%) plus a bright margin (≥70%).
4. **Expanding the quad to inspect its surroundings pushed it off the image**, so the "outside" band was
   black padding and the real frame scored 40% bright instead of 98%. Expand by 3%, not 8%, and replicate
   edges.

## Commands

```bash
python3 -m venv .venv-token && .venv-token/bin/pip install numpy opencv-python-headless pillow reedsolo cryptography
.venv-token/bin/python tools/grid-token/gridtoken.py make --out out --key out/key.pem
.venv-token/bin/python tools/grid-token/gridtoken.py read out/token.png --json out/token.json
.venv-token/bin/python tools/grid-token/test-degradation.py
.venv-token/bin/python tools/grid-token/texture.py --selftest
```
