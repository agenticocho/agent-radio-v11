# Agent Radio

Sanitized source baseline derived from the local Agent Radio v11.2 JANG narration canary.

## Scope

This repository is a source-control baseline for reviewable application changes. It does not contain production service controls, model files, credentials, runtime state, telemetry, rehearsal artifacts, or the production station catalog.

## Quick start

Requires **Node 18 or newer** (`node --version`) and internet access on the first run. Optional:
**`ffmpeg`**, which only improves artwork coverage by about 4%. Nothing else is installed — there
are no npm dependencies.

**Download the folder, then run one command:**

```sh
./run.sh
```

That checks Node, builds the station catalog if this is a fresh download (about two seconds),
starts the relay and opens `http://127.0.0.1:4211/`. Leave the window open while you listen;
Ctrl-C stops it.

```sh
./run.sh --install-desktop     # add "Agent Radio" to the app menu / desktop launcher
./run.sh --stations 300        # smaller catalog (default 1320)
./run.sh --rebuild             # rebuild the catalog even if one exists
./run.sh --help
```

The desktop entry is a one-time, per-user install: it writes
`~/.local/share/applications/agent-radio.desktop`, points `Exec` at this folder's `run.sh`, and
uses `assets/agent-radio.svg` as its icon. No root, nothing outside your home directory.

If you prefer to drive it by hand, the two steps `run.sh` performs are:

```sh
node tools/build-catalog.mjs --limit 1320          # station list → app/agent-radio-stations.json
node app/agent-radio-relay-v11.2.js                # serves http://127.0.0.1:4211/ and opens it
```

`AGENT_RADIO_PORT=8080` moves it, `AGENT_RADIO_NO_OPEN=1` stops the browser launch.

Two things worth knowing before the first run:

- **Artwork needs no build step for a catalog you build yourself.** `build-catalog.mjs` writes
  remote `http(s)` favicon URLs, which the relay fetches and proxies on demand. The
  `tools/build-art-*.mjs` builders only matter for a catalog that references local
  `art/stations/` and `art/exclusive/` files — that is, the reference deployment's.
- **A relay with no catalog says so.** It serves the page with a banner naming the command that
  fixes it, and prints the same thing in the terminal, instead of showing an empty list that
  looks like a broken install.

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

## The runtime killswitch

The runtime-release dialog is now wired on Linux, end to end:

```
dialog → app/agent-radio-runtime-controller-browser-v1.js
       → POST /runtime-controller/nonce            (24-byte, 30 s, single use)
       → POST /runtime-controller/request-stop     with x-agent-radio-runtime-nonce
       → requests/req-<16-hex>.json → controller (Type=oneshot, .path activated)
       → systemctl --user stop agent-radio-tts.service
       → waits for 127.0.0.1:<voice port> to stop answering /health
       → responses/resp-<nonce>.json → relay → dialog
```

The browser half performs no process, port, PID, unit or credential operation — it asks the relay,
and the relay asks the controller, which is the only thing that may act. A stop is reported
`stopped` only after the port has closed, so the dialog cannot say "stopped" while audio is still
playing; a stop whose effect never lands is reported `unknown`, never `stopped`. The relay is
read-only in that transaction and is never stopped or restarted.

Measured on this box with the units installed: `status()` → `{state:'stopped'}`,
`requestStop()` → `{ok:true, state:'stopped'}`, and replaying the same nonce → `403`. With no voice
unit installed the honest answer is `unavailable — no voice unit is installed on this host`, which
is a refusal, not a failure.

Two halves are still per-host: the voice unit (its `ExecStart` is the host's own server) and the
`.path`/`.timer` activation. Nothing here stops anything that is not named `agent-radio-tts`.

## Run it as a service (Linux)


```sh
./linux/install-units.sh --dry-run     # what is ready, what is not, and why
./linux/install-units.sh               # copy the ready ones to ~/.config/systemd/user/
systemctl --user enable --now agent-radio-relay.service
```

User units only, no root, and the installer starts nothing — enable and start are printed for you
to run, because that is the operator's decision and not a script's. The relay unit is ready today;
the voice server, narration engine, runtime controller and refresh job carry a `TODO_UNRESOLVED`
block naming the fact their launchd summary does not contain, so they are skipped rather than
installed half-guessed. See [`linux/README.md`](linux/README.md) for the launchd→systemd mapping,
including the three places the mapping is not one-to-one.

The runtime controller is specified separately, because its shape is a contract rather than a
command line: [`linux/RUNTIME-CONTROLLER-CONTRACT.md`](linux/RUNTIME-CONTROLLER-CONTRACT.md) fixes
the three verbs, the two nonce regimes, the request/response schemas, the terminal-state rule and
the two consumer obligations (drain `requests/`, sweep `processing/`). The consumer skeleton beside
it refuses every verb on Linux today, because there is no voice to stop yet — and
`tests/tests-runtime-controller.cjs` fails if it stops refusing honestly, answers one request per
invocation, or writes a response before the verb returns.

## Album art

**Licensing, in one line:** no third-party image ships — neither the station favicons nor the Exclusive Radio artist photos; what ships is the two builders further down. The decision is filed as `2026-11-28-shipped-is-not-deployed-and-derived-art-ships-as-its-fetch`, and this section is where it is recorded: the heading says *album art* because that is the word it was filed under, and **licensing** is the alias, so a search for either lands here.

Artwork is absent from this baseline for the same reason the catalog is: station favicons and the Exclusive Radio artist photos are third-party images, and they are **decided not to be published** — the art is derived, so publishing the bytes buys a stranger nothing while buying the project licensing exposure.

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

## Static bundle (no runtime at all)

```sh
node tools/build-static.mjs --zip      # → dist/ plus dist.zip to hand over
node tools/build-static.mjs            # folder only
```

The build also ships the page's thirteen companion scripts and rewrites their tags from absolute
(`/name.js`) to relative (`name.js`), because a static copy has no web root and `file://` resolves
`/name.js` to `file:///name.js`. Three of them are **aliased** under the relay — the page asks for
`agent-radio-llm-bridge.js` and the relay serves `agent-radio-llm-bridge-v11.2.js`, likewise the
narration telemetry and output-guard scripts — so the alias is resolved at build time from the same
table. A missing script fails the build by name rather than producing a bundle that silently 404s
thirteen tags.

```sh
```

`--zip` writes a single file beside the folder (`dist.zip`), which is what you actually send
someone: one download, unzip, double-click `index.html`. Verified with `unzip -t` and by
extracting it and comparing hashes — the archive is written by `tools/zip-writer.mjs`, a small
dependency-free ZIP writer, so the build needs nothing beyond Node.

This emits a folder you unzip and double-click: `index.html` plus bundled artwork. No Node, no
terminal, no server, no permissions.

Two products, not a choice — describe them by who the person is, never by which is better:

```
TRY IT   this bundle — double-click, no Node, no server, no permissions
RUN IT   run.sh, or the six units in linux/ — serves, refreshes, stays current
```

A box that double-clicks a bundle needs no unit; a box that must stay current needs one. Neither
is a fallback for the other, and shipping both costs nothing now the units exist.

It works because audio does not need the relay. Measured against the authentic catalog, 30 of 32
sampled stations served audio to a plain GET with no custom headers, and the page plays them
directly once three things are rewritten for it:

| what the relay did | what the bundle does instead |
| --- | --- |
| served `/catalog.json` | catalog inlined into the page (only the fields the page renders) |
| proxied `/favicon/:id` | artwork bundled beside the page — remote favicons are downloaded at build time, because the page's own CSP and hotlink protection block linking them |
| proxied `/stream/:id` | the station's own URL, played directly |
| injected no policy | `media-src` and `img-src` widened to allow station origins (the shipped page keeps `media-src 'self' blob:` — only this copy is widened) |
| analyser over the local pipe | Web Audio analysis disabled, because analysing a cross-origin element silences it |

`tools/static-seams.mjs` holds the rewrite list and `tests/tests-static-build.cjs` asserts every one
of those seams still appears exactly once in the shipped page, so editing the page fails the suite
instead of silently producing a broken bundle.

**What a static copy gives up:** live track titles (ICY metadata needs a process), relay-side
retries and playlist resolution, and a station list that refreshes itself. Artwork resolves for
about 925 of 1,320 stations; the rest show the generated monogram. Opening it over `file://` needs
no server.

Verified on a desktop browser: every station tried played, with artwork, straight from
`file://` and no relay running. The first build did not — the page's own CSP (`media-src 'self'
blob:`) blocked every direct stream with `MEDIA_ERR_SRC_NOT_SUPPORTED`, which looks identical to
a dead station. If you change the page, run `node tests/tests-static-build.cjs` before shipping a
bundle.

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
