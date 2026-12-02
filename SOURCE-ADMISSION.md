# Source admission record

Generated: 20260921T044300Z
Manifest regenerated: 20261202T020616Z (see Manifest)

## Manifest

`SOURCE-ADMISSION.sha256` lists every file this baseline ships, one SHA-256 per line. It is generated from the tree by `tools/admission-manifest.mjs` and must be the last thing generated before a commit: this document is itself listed, so editing it afterwards invalidates the record.

The 20260921T044300Z manifest did not describe the committed tree. It was generated from the staging candidate named below, the admitted files were then edited, and it was never re-run. At `f978586` four of its 34 entries did not match the committed bytes, and two tracked files were never listed at all:

- `./app/agent-radio-relay-v11.2.js` — the recorded hash is the candidate's relay, not the admitted one; the admitted file was changed after the hash was taken (sanitization).
- `./tests/tests-station-triage.cjs` — the recorded hash is the candidate copy; the admitted copy replaced a hard `assert.equal(count,8)` with a reported count.
- `./app/agent-radio-v11.2.html` — the recorded hash equals the admitted baseline exactly, so this is separate, later drift: commit `f978586` ("SomaFM: link out instead of proxying") changed the file without regenerating the manifest.
- `./SOURCE-ADMISSION.md` — the recorded hash matches no surviving copy. The document was edited after its own hash was taken, which is the self-reference trap described above.
- `LICENSE` (added in `1ac6798`) and `SOURCE-ADMISSION.sha256` itself were never listed, so the record never covered the whole tree.

Measured: checking the same manifest against a checkout of `ee9443f` passes 31 of 34 entries, including the `agent-radio-v11.2.html` entry — which is what separates the baseline drift from the SomaFM commit's drift.

This regeneration covers every tracked file (72 entries, `LICENSE` included); `SOURCE-ADMISSION.sha256` remains the one unlisted file, because a manifest cannot contain its own hash.

Verify with `node tools/admission-manifest.mjs --check`, `sha256sum -c SOURCE-ADMISSION.sha256` (GNU/Linux) or `shasum -a 256 -c SOURCE-ADMISSION.sha256` (macOS). `tests/tests-admission-manifest.cjs` fails the suite on any drift.

## Source reference

- Local candidate: `<operator home>/Aether/AgentDJ/Agent-Radio-v11.2-staging/phase5_3/candidates/a5_3r23_orb_strategy_20260921T032955Z`
- Candidate manifest verified: `A5.3R23-MANIFEST.sha256.txt`
- Admission policy: explicit allowlist only
- Deliberately excluded: catalogs, model integrations, credentials, logs, PIDs, telemetry, candidate/rehearsal evidence, historic manifests, rollback/deploy scripts, and predecessor copies. Additionally excluded in this admission: third-party images (`art/exclusive/` 86 files, `art/stations/` 324 files), the station-catalog JSON (`agent-radio-stations-v11.2-projected.json`), the native authorization helper binary (`native/bin/agent-radio-auth-helper`), the favicon/art build scripts (see Fixtures provenance), and the voice model weights (`kokoro-v1.0.int8.onnx`, `voices-v1.0.bin` — a per-user download, see the Voice note). Also excluded: `app/agent-radio-v11.2.html`, which is an artefact of the source of truth — `tools/gen-app-from-docs.mjs` generates it from `docs/index.html`, and `tests/tests-gen-app-from-docs.cjs` asserts that regeneration. A digest taken from the same working tree the page sits in would record the tree, not the page; equality with `transform(docs/index.html)` is a check that can fail.
- Runtime and service controls are **enumerated here rather than excluded as a category**, because the category contradicted this record in both directions: it named files the tree ships as excluded, and its inline exception named only one of them. **In:** `linux/systemd/*.service`, `*.timer`, `*.path` (the unit files themselves); `linux/install-units.sh`, which installs and *prints* the `systemctl --user enable --now` commands instead of running them; `linux/runtime-controller/agent-radio-runtime-controller.cjs` and `linux/RUNTIME-CONTROLLER-CONTRACT.md`, the consumer that stops and starts the voice unit; and `app/agent-radio-runtime-controller-browser-v1.js`, the browser-side release client described under *Runtime-release note*. **Out:** the state those controls act on and the route they act by — in-flight requests and their single-use nonces, PIDs, open ports, unit overrides and drop-ins created on a reference host, operator credentials, and the native authorization helper binary above. **A unit file is not a deployment: admission installs and enables nothing.**
- **Opt-in Agent provisioning** (`install-agent.sh`, `uninstall-agent.sh`, `tests/tests-install-agent.cjs`) is admitted, and it is the one script pair that *does* start units — on the operator's own command, in the same invocation, and never at boot (`systemctl --user start`, no `enable`, no `--now`). What it may fetch is enumerated by pinned digest inside the script: two model weights (Spark-X2.6 Q4_K_M, NeuTTS-2E Q8_0) and a llama.cpp release binary. **The weights are not admitted to this repository** — they are gitignored, the licence is per-file, and the script verifies each against a sha256 constant that is part of the admitted source. Tier 1 (`./run.sh`) does not import any of it.

## Manifest history

`SOURCE-ADMISSION.sha256` lists every file this baseline ships, one SHA-256 per line. It is generated from the tree by `tools/admission-manifest.mjs`, and it must be the last thing generated before a commit: this document is itself listed, so editing it afterwards invalidates the record.

The 20260921T044300Z manifest did not survive admission. It was generated from the staging candidate above, the admitted files were then edited, and it was never re-run. At commit `f978586` four of its 34 entries did not match the committed bytes, and two tracked files were never listed at all:

- `./app/agent-radio-relay-v11.2.js` — the recorded hash is the candidate's relay, not the admitted one (sanitization changed the file after hashing).
- `./app/agent-radio-v11.2.html` — the recorded hash matched the admitted baseline, then the SomaFM link-out commit changed the file without regenerating the manifest.
- `./tests/tests-station-triage.cjs` — the recorded hash is the candidate copy; the admitted copy replaced a hard `assert.equal(count,8)` with a reported count.
- `./SOURCE-ADMISSION.md` — the recorded hash matches no surviving copy. The document was edited after its own hash was taken, which is the self-reference trap described above.
- `LICENSE` and `SOURCE-ADMISSION.sha256` were untracked at generation time and were never added; the manifest never covered the whole tree.

Verify with `node tools/admission-manifest.mjs --check`, `sha256sum -c SOURCE-ADMISSION.sha256` (GNU/Linux) or `shasum -a 256 -c SOURCE-ADMISSION.sha256` (macOS). `tests/tests-admission-manifest.cjs` fails the suite on any drift.

## Application files

- `app/agent-radio-v11.2.html` — **generated**, not admitted: produced from `docs/index.html` by `tools/gen-app-from-docs.mjs` and checked by `tests/tests-gen-app-from-docs.cjs`
- `app/agent-radio-relay-v11.2.js`
- `app/agent-radio-llm-bridge-v11.2.js`
- `app/agent-radio-analysis-engine-v1.1.js`
- `app/agent-radio-analysis-musical-vocab-v1.js`
- `app/agent-radio-analysis-provenance-v1.js`
- `app/agent-radio-analysis-pure-math-v1.js`
- `app/agent-radio-artist-identity-v1.cjs`
- `app/agent-radio-grounded-story-v1.js`
- `app/agent-radio-live-native-adapter.js`
- `app/agent-radio-musical-affect.js`
- `app/agent-radio-narration-output-guard-v1.js`
- `app/agent-radio-narration-telemetry-v1.js`
- `app/agent-radio-narrative-foundation-v1.js`
- `app/agent-radio-narrative-ui-v1.js`
- `app/agent-radio-native-card-bridge.js`
- `app/agent-radio-native-card-browser.js`
- `app/agent-radio-native-card-demo.js`
- `app/agent-radio-native-card-engine.source.cjs`
- `app/agent-radio-native-card-ui.js`
- `app/agent-radio-story-packet-v1.js`
- `app/agent-radio-taxonomy-v1.js`
- `app/centroids.js`
- `app/leaflet.css`
- `app/leaflet.js`

## Tooling

- `tools/admission-manifest.mjs` — regenerate or `--check` `SOURCE-ADMISSION.sha256`
- `tools/gen-app-from-docs.mjs` — generate `app/agent-radio-v11.2.html` from `docs/index.html` (the source of truth) through a declared rule table; `--check` compares the result with the committed page, `--list` prints the rules and their reasons
- `tools/build-catalog.mjs` — build `app/agent-radio-stations.json` locally from radio-browser.info
- `tools/build-art-exclusive.mjs` — rebuild `app/art/exclusive/` locally from the broadcaster's public station directory
- `tools/build-art-stations.mjs` — rebuild `app/art/stations/` locally from each station's own homepage
- `tools/build-static.mjs` — emit the relay-free bundle (`dist/`): inlined catalog, bundled artwork, direct playback
- `tools/static-seams.mjs` — the page seams the static build rewrites, shared with its test
- `tools/zip-writer.mjs` — dependency-free ZIP writer used by `--zip`
- `run.sh` — one-command launcher for a fresh download: checks Node, builds the catalog if missing, starts the relay, optionally installs a per-user desktop entry (`--install-desktop`)
- `linux/systemd/*.service`, `linux/systemd/*.timer`, `linux/systemd/*.path` — user units mapping the reference host's six launchd jobs
- `linux/systemd/agent-radio-runtime-controller.timer` — re-trigger for the bounded drain
- `linux/systemd/agent-radio-runtime-controller.path` — activation: `DirectoryNotEmpty=` on the relay's `requests/`
- `linux/runtime-controller/agent-radio-runtime-controller.cjs` — the consumer; its verb stops and starts the voice unit
- `linux/tts-server/agent-radio-tts-server` — the command the voice unit runs (interpreter resolver)
- `linux/tts-server/agent-radio-tts-server.py` — the voice server: `/health`, whole-utterance `/synthesize`
- `linux/tts-server/check-pronunciation.py` — duration check for the narration strings that hit a phonemizer
- `linux/tts-server/README.md` — engine, model acquisition and hashes, routes, the non-streaming contract
- `linux/install-units.sh` — installs the units that are ready; never enables or starts anything
- `linux/README.md` — the launchd→systemd mapping and the three non-obvious cases
- `assets/agent-radio.svg` — the launcher icon, authored here; no third-party image and no external reference
- `assets/screenshot.png` — a capture of this build's own page, taken here for the README; no third-party
  image in it beyond the station logos the page renders, which are the same ones a visitor sees
- `.gitignore`, `LICENSE`, `README.md`, `SOURCE-ADMISSION.md` — repository files, listed in the manifest

## Hosted copy (`docs/`)

`docs/` is the GitHub Pages deployment: the page plus its companion scripts, committed so Pages can
serve it without a build step. **Its code is admitted. Its artwork is not.**

- **Admitted:** `docs/index.html`, `docs/*.js`, `docs/*.webmanifest`, `docs/.nojekyll` — first-party
  files, the same ones `app/` holds.
- **Excluded: `docs/art/` (364 files, 14.7 MB — 86 `exclusive/` artist photos and 278 `stations/`
  favicons).** These are the third-party images the album-art ruling already refused to publish. They
  arrived here through a different door — a Pages push rather than an art commit — and the ruling is
  about the images, not about the path they travel. They are ignored and untracked; the file names
  ship in the catalog either way, so the hosted page is byte-for-byte unchanged and falls back to its
  monogram for every station whose image is absent, which is exactly what the page does on a clone
  without `app/art/`.
- **Why not "fix" it by keeping the images:** publishing them buys a visitor nothing — the page draws
  the station's initials when the file is missing — and costs the project the licensing exposure the
  ruling was made to avoid. The derived, rebuildable half (both builders under *Tooling*) is what
  ships, and it ships for both platforms.

## Runtime-release note

`app/agent-radio-runtime-controller-browser-v1.js` is admitted, which reverses an earlier exclusion. **The reason is that the runtime-release dialog had no half to talk to, so it could only ever report "no local controller connected in this build" — a control that cannot act.** **This reversal is a maintainer's judgement about the artifact, and it is not a statement of the principal's intent; no authority is attributed to the operator here.** The client performs no process, port, PID, unit or credential operation — it asks the relay for a single-use nonce, POSTs one verb, and reports one of the seven states the page already understands. Every effect stays behind the relay and the local controller, which is what actually stops a unit and confirms it by the port closing.

`app/agent-radio-v11.2.html` embeds a runtime-release UI (the "No DJ releases the shared runtime" interaction) and an inline runtime-controller wrapper. That UI is admitted verbatim as part of the HTML. Its companion browser client, `agent-radio-runtime-controller-browser-v1.js`, **is admitted as of this revision** (see above); the HTML still constructs its controller with a null backend unless the script is present, so the baseline continues to degrade cleanly on a tree where the client has not been built in.

## Catalog

The station catalog stays out of this record, as excluded above. `tools/build-catalog.mjs` closes the packaging gap without admitting one: it builds `app/agent-radio-stations.json` from radio-browser.info (public-domain metadata, <https://www.radio-browser.info/>), and the output is git-ignored so it cannot enter the manifest. Without it the relay starts with an empty catalog, `/catalog.json` reports `totalRecords=0`, and `/stream/:id` answers 400. With it `/stream/:id` is exercisable end to end, including the SomaFM link-out refusal added at `f978586`: that host is refused with `403 link-out-only` and the player URL, by rule in the relay, never by the catalog.

## Album art

Same shape as the catalog: `app/art/` is not shipped, so a fresh clone serves no local artwork. The relay resolves every image at `/favicon/:id` from either an upstream `http(s)` favicon or a file under `app/art/` (`ART_ROOTS`); a missing file is answered with a generated initial-and-hue SVG at **HTTP 200** and `X-Agent-Radio-Fallback: local-art-missing`, which means the client cannot distinguish generated art from real art. Measure coverage from the catalog against the files on disk, never from the rendered page. README carries the resolution table and the reference counts (324 `art/stations/` files against 278 references, 86 `art/exclusive/` against 86).

The images themselves stay unadmitted — they are third-party station favicons and artist photos — but the tree is reproducible without them, and without any particular machine: `tools/build-art-exclusive.mjs` rebuilds `art/exclusive/` from the broadcaster's public directory and `tools/build-art-stations.mjs` rebuilds `art/stations/` from each station's own homepage. `app/art/` is git-ignored like the catalog, so a rebuild cannot enter this record. Measured on the authentic catalog: 359 of 364 local-art references rebuild from public sources; the other 5 have no reachable icon at origin. A further 219 records carry no artwork reference at all in the catalog itself, which no builder can resolve.

## Fixtures

- `fixtures/favicon-backfill-manifest.csv`

Provenance (reproducibility only — the build scripts themselves are NOT admitted; both write candidate directories and fall under the excluded build/deploy category):

- `phase5_3/builders/r24-favicon-backfill.sh` — SHA-256 `a562ea3550997e41f6556bb27fd5b3b2c10765b70e2bba444ef019190df5dcd1` — produces candidate `a5_3r24_favicon_backfill_20260921T031018Z`
- `phase5_3/builders/r25-localart-stations.sh` — SHA-256 `c7a08e9f31a51c8c5cf3a75d3da2e74d54ce59416721eca46df7369358ddf4ba` — produces candidate `a5_3r25_localart_stations_20260921T031903Z`

The manifest CSV is admitted from the live candidate named above, with SHA-256 `80a0f6da9c647837689c78467e6d5b694264b639a938e3bbc4692b97b14b0875`.

## Tests

- `tests/tests-layout-contract.cjs`
- `tests/tests-tab-exclusive.cjs`
- `tests/tests-favorites-order.cjs`
- `tests/tests-station-triage.cjs`
- `tests/tests-launcher-contract.cjs`
- `tests/tests-static-build.cjs`
- `tests/tests-systemd-units.cjs`
- `tests/tests-runtime-controller.cjs`
- `tests/tests-tts-server.cjs`
- `tests/tests-narration-subject.cjs`
- `tests/tests-admission-manifest.cjs`
- `tests/tests-hosted-copy.cjs` — the docs/ invariants that four drifts were each found by grepping for:
  no build stamp, the link-out branch present, no tracked image under `docs/art/`, and no link-out station
  recorded as anything but `link-out` in the published snapshot

## Voice (TTS) note

The Linux voice layer is admitted as **code only**. The engine is Kokoro-82M exported to int8 ONNX
and served by `onnxruntime` with espeak-ng bundled through `espeakng-loader` — no PyTorch, no CUDA
wheel, in any install path — and its weights are **deliberately not in this record**: 92,361,271 B
of model plus 28,214,398 B of voices under a per-user directory
(`~/.local/share/agent-radio/tts/`), rebuilt from a public release rather than committed.
`linux/tts-server/README.md` carries the two download URLs and the SHA-256 each file had on the box
that measured them, so a downloader can tell whether they hold the same export the RTF figure came
from. A tree without those files is a normal tree: the server exits non-zero naming both paths it
looked for, and `tests/tests-tts-server.cjs` skips its live half with a note instead of failing.
