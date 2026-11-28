# Agent Radio

Sanitized source baseline derived from the local Agent Radio v11.2 JANG narration canary.

## Scope

This repository is a source-control baseline for reviewable application changes. It does not contain production service controls, model files, credentials, runtime state, telemetry, rehearsal artifacts, or the production station catalog.

## Catalog

The relay reads `app/agent-radio-stations.json` (then `app/agent-radio-stations-v11.2-projected.json`). Neither file is committed: the catalog is third-party station data that ages, and it is excluded from the admission record. Build one locally before starting the relay:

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

Rebuilding `app/art/` needs both the images and the builders that fetched them. The Exclusive Radio artist photos can be rebuilt without the images being published: `node tools/build-art-exclusive.mjs` reads the broadcaster's public station directory, matches each Exclusive record by its stream path (`/er/<artist>/`), and writes the logo under `app/art/exclusive/` at the filename the catalog expects, converting to JPEG when the source is not. The output is git-ignored, like the catalog. The station favicons under `art/stations/` have no equivalent builder yet.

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
