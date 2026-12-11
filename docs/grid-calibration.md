# Grid calibration — measured on a real phone photo

Three sheets displayed on a laptop screen and photographed with a phone. The point was to test the
camera-and-registration half of the dense-grid format on real optics.

## Result

| sheet | cells | px/cell on sheet | 4-corner homography | fine local registration |
|---|---|---|---|---|
| 250 | 250² | 5.68 | 12.13% | **0.08%** |
| 360 | 360² | 3.94 | 19.49% | **2.08%** |
| 500 | 500² | 2.84 | 28.86% | **7.82%** |

"Fine local registration" is a 25-cell block search at ±6 px — i.e. what a dense fiducial lattice buys.
**The format reads; four corners were never enough.**

The residual shift field across a photo is **±5 px, a spread of 1.4 cells at 250² and 2.5 cells at 500²**.
That is phone lens distortion, and it is why a single homography fails: it can only model a plane, and a
lens does not project one. The earlier prediction — "registration accuracy must be ≲ 1/4 cell" — is
confirmed and quantified.

## Four bugs found before the photo was worth shooting

1. **A black frame on a dark background is invisible.** The detector returned the image border, and every
   BER read ~50%. The sheet now carries a white margin outside the frame.
2. **Finding the sheet by area is wrong.** A dark frame inside a dark room is *nested*, so `RETR_EXTERNAL`
   never sees it. Candidates are now scored on the direction of contrast: the frame has a white margin
   outside and black at its edge, while the sheet's own edge has the room outside and white at its edge.
   That single change took the real photo from 49.6% to 12.1%.
3. **Fullscreen image scaling was a red herring.** Bicubic upscaling the pristine sheet by 1.29× — what a
   viewer does — still decodes at **0.00%**, so the display path was never the problem.
4. **Blur was a red herring too.** Dark/light separation at the cell centres is 213 levels (p10 23, p90
   236), yet 12.1% of cells land mid-grey — *exactly* the 12.13% BER. Cells caught on a boundary are
   ambiguous regardless of contrast.

## Design consequence

**Corner fiducials alone cannot work.** At 250² density the drift across one sheet is 1.4 cells, and at
500² it is 2.5 — several cells of sampling error between corners. The format needs reference marks every
~25 cells so the distortion can be fitted locally (piecewise homography or a thin-plate spline), or a
decoder that tracks grid phase continuously.

That is a solvable engineering problem with a known shape, not a limit of the medium — and it is now the
first thing to build, before any question of capacity, colour or copy-resistance.

## Tools

```
make-sheets.py        seeded sheets at 250/360/500 cells, white margin outside the frame
decode-photo.py       find frame by contrast direction -> rectify -> sample -> BER vs seed
synthetic-shot.py     prove the decoder on synthetic phone shots before spending a real one
analyse-errors.py     per-region error map, to separate distortion from noise
registration-field.py block-wise ideal registration: the ceiling
fine-registration.py  25-cell blocks at 1 px granularity: the number that matters
blur-or-format.py     intensity separation, and the upscaling control
```
