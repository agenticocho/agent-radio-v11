# Agent Radio

**1,320 live radio stations in your web browser.** Search them, browse a map, save the ones you
like.

![The Agent Radio window: a station list on the left, the chosen station in the middle, what is
playing on the right, and the player along the bottom.](assets/screenshot.png)

No account. No adverts. Nothing to install, and nothing sent anywhere except the audio you choose to
hear.

**What you need:** a computer with a web browser, and an internet connection. That is all.

---

# Part 1 — listening to the radio

## Two ways to start

**Just want to listen?** Unzip the folder and double-click `index.html`. Nothing to install.

**Comfortable with a terminal?** Run `./run.sh`.

Neither one is better than the other. They are for different people.

There is also a hosted copy at <https://agenticocho.github.io/agent-radio-v11/> — no download, no
Node, and it is the only version that works on a phone. Each of the three has its own README, written
for whoever is using that one:

| | README |
| --- | --- |
| the hosted page | [`docs/README.md`](docs/README.md) |
| this app on a Mac | [`mac/README.md`](mac/README.md) |
| the same server on Linux, as a service | [`linux/README.md`](linux/README.md) |

### The easy way: nothing to install

1. Get `dist.zip` and unzip it — your Desktop is fine.
2. Double-click **index.html**. It opens like any web page.
3. Click a station. Press play.

The station list and the pictures are inside the folder, so that part works offline and from a USB
stick. The music itself comes from the stations' own servers over the internet.

### The terminal way

You need **Node 18 or newer** — type `node --version` to check — and internet the first time you run
it. Nothing else gets installed; there are no packages to fetch.

```sh
./run.sh
```

It checks Node, spends about two seconds building the station list, starts a small local server and
opens the player at `http://127.0.0.1:4211/`. Leave the window open while you listen. Ctrl-C stops
it.

```sh
./run.sh --install-desktop     # put "Agent Radio" in your app menu
./run.sh --stations 300        # a shorter list (default is all 1,320)
./run.sh --rebuild             # rebuild the list even if you already have one
./run.sh --help
```

The app-menu entry is per-user and one-time: it writes a launcher inside your own home folder and
uses the bundled icon. No administrator password, nothing changed outside your home folder.

## What is on the screen

Look back at the picture at the top. There are four parts.

**On the left**, the station list. Search it, filter it by genre or country, or press the heart on
any station to keep it in your favourites. The two lists at the top of the left column — favourites
and recently played — start empty and fill up as you use it.

**In the middle**, the station you have picked. Press the big play button on its card.

**On the right**, what is playing right now.

**Along the bottom**, the player: play and pause, next and previous, and the volume.

Two symbols look like nothing in words and are easy to miss: a small **A⁺** button (the spoken-intro
feature, which says `offline` until you install it) and a **⏻** power symbol (only appears when the
announcer is switched off; it stops the spoken-intro engines).

Some stations show a coloured square with a letter instead of a logo. That is on purpose: the station
has no usable picture, so the page draws a letter rather than inventing a logo for it.

## If something is not right

Five things actually happen. Here is what each one really means.

**"No stations loaded yet."**
The station list has not been built yet. It is not included in the download, because it goes out of
date. Run the terminal way once and let it build — about two seconds. An empty list is a missing
file, never a broken download.

**A station will not play.**
Almost always that station, not Agent Radio. Stations go offline, move address, or refuse to play
outside their own country. Try three or four others before deciding anything is broken. A few
(SomaFM is one) deliberately send you to their own player instead.

**Some stations have no picture.**
Normal. Pictures are collected when the folder is built, and about 925 of the 1,320 have one. The
rest show the letter tile. Nothing to fix.

**The `A+` badge says `offline`.**
The spoken DJ intros are an extra that is not installed. Everything else works without them. If you
want them, see below.

**The ⏻ button says "unknown" or "unavailable".**
That button stops the spoken-intro engines, and there are none running to stop — so it refuses
rather than pretending it did something. Once the intros are installed and running, the same button
stops them; the details are in Part 2.

## Spoken DJ intros (optional)

A voice that introduces the station you are about to hear. Off by default, and everything above
works without it.

```sh
./install-agent.sh            # set up, start, check, and open the player
./install-agent.sh --dry-run  # say what it would do, without doing it
```

**It is a big download — about 6 GB — and it checks you have room before it starts.** If something
it needs is missing it tells you the exact command to install that, and changes nothing else.

**One step needs you.** The voice model is behind a free account wall: the installer prints a link,
you click *Agree* on that page and log in once, then run it again. It will not fake its way around
that, and it will not quietly swap in a copy from somewhere else — a copy from an unknown place is
not the model anyone checked.

Running it twice is safe, and `./uninstall-agent.sh` removes everything it added. Sizes, the
technical reasons, and the measured speeds are in Part 2.

---

# Part 2 — for maintainers

Nothing below is needed to listen to the radio.

## Scope

Sanitized source baseline derived from the local Agent Radio v11.2 JANG narration canary. This
repository is a source-control baseline for reviewable application changes. It does not contain
production service controls, model files, credentials, runtime state, telemetry, rehearsal
artifacts, or the production station catalog.

## Drive it by hand

The two steps `run.sh` performs:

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

## Spoken intros: the technical detail

What `install-agent.sh` provisions, and what it costs:

| piece | where | size |
| --- | --- | --- |
| virtualenv (CPU torch, llama-cpp-python, neutts) | `~/.local/share/agent-radio/venv` | 2.1 GB (measured; CUDA torch would make it 6.5) |
| Spark-X2.6-4B Q4_K_M (script engine) | `~/models/spark-x2.6/` | 3.3 GB |
| NeuTTS-2E Q8_0 (voice) | `~/models/neutts-2e-gguf/` | 346 MB |
| llama.cpp `llama-server` (text engine) | `~/.local/share/agent-radio/llama/` | 22 MB |

About 6 GB in total. The preflight wants 9 GB free (pip builds one wheel on the way) and 8 GB RAM,
and prints the exact `apt` line for whatever is missing; a failed preflight changes nothing at all.
Then the catalog, the user units **started now and never enabled at boot**, a health check on
`:4211`, `:8091` and `:19081` — against the units, not only the ports, because another process can
hold a port and answer `/health` — and only then the page. The last step narrates one station end to
end and prints the split: script seconds, voice seconds, audio seconds.

**The one step that cannot be mindless.** `neuphonic/neutts-2e-q8-gguf` is gated: click *Agree* on
the repo page, create a read token, `huggingface-cli login`, re-run. The installer prints exactly
that with the URL, and exits — it does not pretend to automate the gate, and it does not fall back
to a mirror, because an unaffiliated mirror trades a documented condition for an undocumented
provenance.

Re-running is safe: a verified file is never fetched twice, an interrupted one resumes (`curl -C -`),
and a file whose sha256 does not match the pinned digest is **refused by name** — a server started
on a corrupt model answers nothing, which looks like a network fault and wastes an afternoon.

`./uninstall-agent.sh` removes the venv, the two models and the six units, and lists what it left
alone (the checkout, the catalog, album art, the relay's state directory). `./run.sh` still works
afterwards.

### Why the text engine is a native binary, not the Python binding

One venv serving both engines is the obvious simplification, and it was measured rather than
assumed:

| engine | Spark-X2.6 loads | decode |
| --- | --- | --- |
| `llama_cpp.server`, llama-cpp-python 0.3.38 built from source | yes | **0.16 tok/s** |
| llama-cpp-python 0.3.19, the project's prebuilt Linux wheel | *cannot import* — every cp3xx Linux wheel it publishes is musl-linked (`libc.musl-x86_64.so.1`), which glibc cannot load | — |
| llama.cpp b12846 prebuilt release binary | yes | 10–13 tok/s |
| llama.cpp b10931 built on this box (`-march=native`) | yes | **94 tok/s** |

The binding can load the model and cannot generate with it at any usable rate; the wheel that would
avoid a build does not even import. So the installer downloads the prebuilt `llama-server` — no
compiler, no build step — and prefers a local build when one is already there, because it is nine
times faster. The voice engine is the opposite case: its backbone is 236M parameters, llama.cpp
serves that at RTF 0.85–0.95 (faster than realtime) even from the slow source build, so the venv
keeps the binding and the text engine gets the binary. `install-agent.sh` still tries the wheel
first and builds from source only when the import proves it necessary, so a machine where the
wheel works never compiles anything.

## Run it as a service (Linux)

```sh
./linux/install-units.sh --dry-run     # what is ready, what is not, and why
./linux/install-units.sh               # copy the ready ones to ~/.config/systemd/user/
systemctl --user enable --now agent-radio-relay.service
```

User units only, no root, and the installer starts nothing — enable and start are printed for you to
run, because that is the operator's decision and not a script's. See
[`linux/README.md`](linux/README.md) for the launchd→systemd mapping, including the three places the
mapping is not one-to-one.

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

Source: [radio-browser.info](https://www.radio-browser.info/) — public-domain station metadata. The
generated file is git-ignored.

Without a catalog the relay still starts; `/catalog.json` is empty and `/stream/:id` answers `400`.
With one, `/stream/:id` proxies audio, and a host with an explicit link-out policy (SomaFM) answers
`403 link-out-only` naming the provider's own player. That rule lives in the relay, not in the
catalog, so the two cannot desync.

## The runtime killswitch

The runtime-release dialog is wired on Linux, end to end, and it acts on **two** units — narration
is a script engine plus a voice engine, so stopping only the voice leaves a 4 GB model generating
text nobody can hear:

```
dialog → app/agent-radio-runtime-controller-browser-v1.js
       → POST /runtime-controller/nonce            (24-byte, 30 s, single use)
       → POST /runtime-controller/request-stop     with x-agent-radio-runtime-nonce
       → requests/req-<16-hex>.json → controller (Type=oneshot, .path activated)
       → systemctl --user stop agent-radio-tts.service   (voice first)
       → systemctl --user stop agent-radio-jang.service  (then text)
       → waits for BOTH 8091 and 19081 to stop answering /health
       → responses/resp-<nonce>.json → relay → dialog
```

The browser half performs no process, port, PID, unit or credential operation — it asks the relay,
and the relay asks the controller, which is the only thing that may act. The relay is read-only in
that transaction and is never stopped or restarted: it is the witness.

Rules that are deliberate rather than incidental:

- **A stop is reported only after every port has closed**, so the dialog cannot say "stopped" while
  audio is still playing. A stop whose effect never lands is `verb_failed` — which claims nothing
  about the world — never `ok`.
- **`status` is pessimistic**: `stopped` only when *every* target port is closed, `running`
  otherwise. Claiming stopped while one engine still serves is the one lie this control cannot tell.
- **A start requires the whole set**; starting half a runtime and reporting success is the defect
  this contract exists to prevent. A stop acts on whatever is installed, because stopping is the
  safety direction.
- **The set is closed and ordered in the contract, never chosen by the caller.** The request schema
  is two fields with "no third field, ever", so a caller cannot name a unit — a caller who could
  name one could name the relay.

Measured on this box with both units installed: `requestStop` → `{ok:true}` in 537 ms with both
ports closed; `status` → `{ok:true, runtime:"stopped"}` in 34 ms; `requestStart` → `{ok:true}` in
24.8 s waiting on both `/health` endpoints. Replaying the same nonce answers `403`.

**If the engines are running outside systemd — hand-started in a terminal — the release answers
`verb_failed`.** That is correct: the controller stops units, then requires the ports to be closed,
and it will not claim a stop that did not happen. Start them as units and the same press works.

The shape is fixed in
[`linux/RUNTIME-CONTROLLER-CONTRACT.md`](linux/RUNTIME-CONTROLLER-CONTRACT.md): three verbs, two
nonce regimes, the request/response schemas, the terminal-state rule, and the two consumer
obligations (drain `requests/`, sweep `processing/`, both lock-governed).
`tests/tests-runtime-controller.cjs` fails if the consumer stops refusing honestly, answers one
request per invocation, writes a response before the verb returns, or orders the pair wrongly.

## Album art

**Licensing, in one line:** no third-party image ships — neither the station favicons nor the
Exclusive Radio artist photos; what ships is the two builders further down. The decision is filed as
`2026-11-28-shipped-is-not-deployed-and-derived-art-ships-as-its-fetch`, and this section is where
it is recorded: the heading says *album art* because that is the word it was filed under, and
**licensing** is the alias, so a search for either lands here.

Artwork is absent from this baseline for the same reason the catalog is: station favicons and the
Exclusive Radio artist photos are third-party images, and they are **decided not to be published** —
the art is derived, so publishing the bytes buys a stranger nothing while buying the project
licensing exposure.

The station page never loads a catalog favicon URL directly. Every image goes through `/favicon/:id`
on the relay, which resolves three ways (`ART_ROOTS`, relay `agent-radio-relay-v11.2.js:1520`):

| Catalog `favicon` | Served from | On a fresh clone |
| --- | --- | --- |
| `http(s)://…` | fetched upstream, SSRF-guarded, proxied | works |
| `art/stations/<file>`, `art/exclusive/<file>` | `app/art/…` beside the relay | file absent → generated SVG |
| absent | — | generated SVG |

The reference deployment holds 324 files in `art/stations/` and 86 in `art/exclusive/`; the live
catalog references 278 and 86 of them, so 46 station files are orphans on that tree. A clone without
`app/art/` is not a broken install, exactly as a clone without a catalog is not: every affected
station gets the relay's generated initial-and-hue SVG, returned as **HTTP 200** with
`X-Agent-Radio-Fallback: local-art-missing`. Because the fallback is a 200, the page cannot
distinguish generated art from real art, so measure art coverage from the catalog against the files
on disk — never from what the page renders.

Two catalog defects reach this path and are not repaired here: some records carry the **string**
`"null"` in `favicon` rather than a null value, and the relay's normalisation at `:1201`
(`typeof s.favicon === 'string' ? s.favicon : null`) passes that string through. The fix belongs in
the builder that wrote it.

Rebuilding `app/art/` needs neither the Mac nor the images being published — both artwork families
are reproducible from public sources on any machine:

```sh
node tools/build-art-exclusive.mjs    # art/exclusive/ — the broadcaster's own station directory
node tools/build-art-stations.mjs     # art/stations/  — each station's own homepage
```

`build-art-exclusive.mjs` matches each Exclusive record by its stream path (`/er/<artist>/`) and
writes the logo the catalog expects, converting to JPEG when the source is PNG.
`build-art-stations.mjs` reads each station's homepage, takes the best icon it declares
(`<link rel="icon">`, apple-touch-icon, og:image, then `/favicon.ico`) and wraps a PNG into a real
ICO container when the target name needs one. Both write to git-ignored paths, so a rebuild cannot
enter the admission record, and both are safe to re-run: a file already on disk is skipped.

Measured on the authentic 1,320-record catalog: **359 of the 364 local-art references rebuild from
public sources.** The 5 that do not are dead or blocked on their own side (no icon at the origin,
404/403/500 at `/favicon.ico`, or a public lookup with nothing cached) — they keep the generated
tile, which is the honest outcome. Separately, **219 records carry no artwork reference at all** in
the catalog (213 absent, 6 the string `"null"`), so no builder can be told what to fetch for them;
that is a catalog-data gap on the reference side, not a hole in this repository.

Without `ffmpeg` the same two commands produce **340 of 364**: 11 icons cannot be re-encoded (a PNG
that must become `.ico` or `.jpg`) and the other 13 are the same unreachable sites as above. Install
`ffmpeg` if you want the last 4%.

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

`--zip` writes a single file beside the folder (`dist.zip`), which is what you actually send
someone: one download, unzip, double-click `index.html`. Verified with `unzip -t` and by extracting
it and comparing hashes — the archive is written by `tools/zip-writer.mjs`, a small dependency-free
ZIP writer, so the build needs nothing beyond Node.

It works because audio does not need the relay. Measured against the authentic catalog, 30 of 32
sampled stations served audio to a plain GET with no custom headers, and the page plays them
directly once five things are rewritten for it:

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

Verified on a desktop browser: every station tried played, with artwork, straight from `file://`
and no relay running. The first build did not — the page's own CSP (`media-src 'self' blob:`)
blocked every direct stream with `MEDIA_ERR_SRC_NOT_SUPPORTED`, which looks identical to a dead
station. If you change the page, run `node tests/tests-static-build.cjs` before shipping a bundle.

## Admission manifest

`SOURCE-ADMISSION.sha256` lists every admitted file with its SHA-256.

```sh
node tools/admission-manifest.mjs --check                     # portable, needs node
shasum -a 256 -c SOURCE-ADMISSION.sha256                      # macOS
sha256sum -c SOURCE-ADMISSION.sha256                          # GNU/Linux
```

Regenerate it as the last step before committing — `node tools/admission-manifest.mjs`. Editing any
admitted file afterwards, including `SOURCE-ADMISSION.md`, invalidates the record;
`tests/tests-admission-manifest.cjs` fails when the manifest and the tree disagree.

**The manifest lists untracked files too.** With another writer's unfinished work in the same tree,
a regeneration admits files that are not in your commit, and a fresh clone of that commit then
fails its own check. Commit by explicit path, and regenerate once the tree holds nothing you are
not committing.

## Safety

No automated process may merge, deploy, start, stop, reconfigure, or probe Agent Radio, JANG,
Ornith, NeuTTS, or other local services from this repository.

## Bootstrap provenance

See `SOURCE-ADMISSION.md` and `SOURCE-ADMISSION.sha256` for the selected source paths and content
hashes.
