# Agent Radio

Sanitized source baseline derived from the local Agent Radio v11.2 JANG narration canary.

## Scope

This repository is a source-control baseline for reviewable application changes. It does not contain production service controls, model files, credentials, runtime state, telemetry, rehearsal artifacts, or the production station catalog.

## Quick start

Requires **Node 18 or newer** (`node --version`). Optional: **`ffmpeg`**, needed only when a
downloaded logo has to be re-encoded (a PNG that must become JPEG, or any icon that must become a
real `.ico`). Nothing else is installed — there are no npm dependencies.

```sh
git clone <this repository> agent-radio && cd agent-radio
node tools/build-catalog.mjs --limit 1320          # station list → app/agent-radio-stations.json
node app/agent-radio-relay-v11.2.js                # serves http://127.0.0.1:4211/ and opens it
```

Stop it with Ctrl-C. `AGENT_RADIO_PORT=8080` moves it, `AGENT_RADIO_NO_OPEN=1` stops the browser
launch.

Two things worth knowing before the first run:

- **Artwork needs no build step for a catalog you build yourself.** `build-catalog.mjs` writes
  remote `http(s)` favicon URLs, which the relay fetches and proxies on demand. The
  `tools/build-art-*.mjs` builders only matter for a catalog that references local
  `art/stations/` and `art/exclusive/` files — that is, the reference deployment's.
- **The default catalog is 120 stations, not the reference deployment's 1,320.** Pass
  `--limit 1320` (as above) for the full set; it takes about two seconds.

## Catalog

The relay reads `app/agent-radio-stations-v11.2-projected.json` first (the favicon-backfilled
catalog), then `app/agent-radio-stations.json`. Neither file is committed: the catalog is
third-party station data that ages, and it is excluded from the admission record. Build one
locally before starting the relay:

```sh
node tools/build-catalog.mjs                                  # 120 most-clicked stations
node tools/build-catalog.mjs --limit 300 --country US         # or scope it
node tools/build-catalog.mjs --out /tmp/agent-radio-stations.json
```

Source: [radio-browser.info](https://www.radio-browser.info/) — public-domain station metadata. The generated file is git-ignored.

Without a catalog the relay still starts; `/catalog.json` is empty and `/stream/:id` answers `400`. With one, `/stream/:id` proxies audio, and a host with an explicit link-out policy (SomaFM) answers `403 link-out-only` naming the provider's own player. That rule lives in the relay, not in the catalog, so the two cannot desync.

## Album art

Artwork is absent from this baseline for the same reason the catalog is: station favicons and the Exclusive Radio artist photos are third-party images, and whether they may be published is undecided.

The station page never loads a catalog favicon URL directly. Every image goes through `/favicon/:id` on the relay, which resolves three ways (`ART_ROOTS`, relay `agent-radio-relay-v11.2.js:1520`):

| Catalog `favicon` | Served from | On a fresh clone |
| --- | --- | --- |
| `http(s)://…` | fetched upstream, SSRF-guarded, proxied | works |
| `art/stations/<file>`, `art/exclusive/<file>` | `app/art/…` beside the relay | file absent → generated SVG |
| absent | — | generated SVG |

The reference deployment holds 324 files in `art/stations/` and 86 in `art/exclusive/`; the live catalog references 278 and 86 of them, so 46 station files are orphans on that tree. A clone without `app/art/` is not a broken install, exactly as a clone without a catalog is not: every affected station gets the relay's generated initial-and-hue SVG, returned as **HTTP 200** with `X-Agent-Radio-Fallback: local-art-missing`. Because the fallback is a 200, the page cannot distinguish generated art from real art, so measure art coverage from the catalog against the files on disk — never from what the page renders.

Two catalog defects reach this path and are not repaired here: some records carry the **string** `"null"` in `favicon` rather than a null value, and the relay's normalisation at `:1201` (`typeof s.favicon === 'string' ? s.favicon : null`) passes that string through. The fix belongs in the builder that wrote it.

Rebuilding `app/art/` needs neither the Mac nor the images being published — both artwork families are reproducible from public sources on any machine:

```sh
node tools/build-art-exclusive.mjs    # art/exclusive/ — the broadcaster's own station directory
node tools/build-art-stations.mjs     # art/stations/  — each station's own homepage
```

`build-art-exclusive.mjs` matches each Exclusive record by its stream path (`/er/<artist>/`) and writes the logo the catalog expects, converting to JPEG when the source is PNG. `build-art-stations.mjs` reads each station's homepage, takes the best icon it declares (`<link rel="icon">`, apple-touch-icon, og:image, then `/favicon.ico`) and wraps a PNG into a real ICO container when the target name needs one. Both write to git-ignored paths, so a rebuild cannot enter the admission record, and both are safe to re-run: a file already on disk is skipped.

Measured on the authentic 1,320-record catalog: **359 of the 364 local-art references rebuild from public sources.** The 5 that do not are dead or blocked on their own side (no icon at the origin, 404/403/500 at `/favicon.ico`, or a public lookup with nothing cached) — they keep the generated tile, which is the honest outcome. Separately, **219 records carry no artwork reference at all** in the catalog (213 absent, 6 the string `"null"`), so no builder can be told what to fetch for them; that is a catalog-data gap on the reference side, not a hole in this repository.

Without `ffmpeg` the same two commands produce **340 of 364**: 11 icons cannot be re-encoded (a PNG that must become `.ico` or `.jpg`) and the other 13 are the same unreachable sites as above. Install `ffmpeg` if you want the last 4%.

## Admission manifest

`SOURCE-ADMISSION.sha256` lists every admitted file with its SHA-256.

```sh
node tools/admission-manifest.mjs --check                     # portable, needs node
shasum -a 256 -c SOURCE-ADMISSION.sha256                      # macOS
sha256sum -c SOURCE-ADMISSION.sha256                          # GNU/Linux
```

Regenerate it as the last step before committing — `node tools/admission-manifest.mjs`. Editing any admitted file afterwards, including `SOURCE-ADMISSION.md`, invalidates the record; `tests/tests-admission-manifest.cjs` fails when the manifest and the tree disagree.

## Safety

No automated process may merge, deploy, start, stop, reconfigure, or probe Agent Radio, JANG, Ornith, NeuTTS, or other local services from this repository.

## Bootstrap provenance

See `SOURCE-ADMISSION.md` and `SOURCE-ADMISSION.sha256` for the selected source paths and content hashes.
