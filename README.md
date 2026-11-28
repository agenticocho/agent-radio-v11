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
