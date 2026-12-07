# Agent Radio

**1,943 live radio stations in your web browser.** Search them, browse a map of where they
broadcast from, keep the ones you like, and play two at once if you want.

![The Agent Radio window. Down the left: Discover, Favorite stations and Station review queue, then a
column of saved favourites. In the centre: a grid of station cards under the heading "Free stations",
each card carrying a Review station badge. On the right: the Now playing panel — artwork, track, the
Apple Music / Narrate / As the artist buttons, an "Ask the AI about this track" field, an analysis bar
strip, a metadata block and Session history. Along the bottom: the transport bar with the current
track and a volume slider.](assets/screenshot.png)

No account. No adverts. Nothing to install, and nothing sent anywhere except the audio you choose to
hear.

**What you need:** a computer with a web browser, and an internet connection. That is all.

---

# Part 1 — listening to the radio

## Three ways to listen

Pick the one that matches how much you care about the awkward stations.

**1. Just open the website.** <https://agenticocho.github.io/agent-radio-v11/> — nothing to
download, nothing to install, and the only version that works on a phone. Start here.

**2. Download a folder and double-click.** Get `dist.zip`, unzip it anywhere (your Desktop is fine),
double-click **index.html**. It opens like any web page and works from a USB stick.

**3. Run it properly** (needs Node 18+, one step in a terminal):

```sh
./run.sh
```

It checks Node, spends about two seconds building the station list, starts a small local server and
opens the player at `http://127.0.0.1:4211/`. Leave the window open while you listen. Ctrl-C stops
it.

```sh
./run.sh --install-desktop     # put "Agent Radio" in your app menu
./run.sh --stations 300        # a shorter list (default is all 1,943)
./run.sh --rebuild             # rebuild the list even if you already have one
./run.sh --help
```

Each of the three has its own README, written for whoever is using that one:

| | README |
| --- | --- |
| the hosted page | [`docs/README.md`](docs/README.md) |
| this app on a Mac | [`mac/README.md`](mac/README.md) |
| the same server on Linux, as a service | [`linux/README.md`](linux/README.md) |

## What you can do

### Find something to hear

Type in the search box, or just start scrolling. **27 genres** and **225 countries** across 1,406
stations.

The genres are the usual ones — rock, jazz, classical, country, news, and so on — plus a few worth
knowing about:

- **Exclusive** — 103 stations that play one artist each. Pink Floyd, Motörhead, Sade, George Strait,
  Depeche Mode. Nothing else on them.
- **Scanners** — real radio traffic, in four separate groups: **Police, Fire & Rescue** (17),
  **Weather** radio (17), **Aviation** (11 — live tower and ground control from major airports), and
  **Amateur & Repeaters** (3). Two things about these: they are live radio, so **a quiet minute is
  normal** and means nothing is wrong; and most need the local server (see below).

Press **shuffle** for a random station. Press **map** to see where stations actually broadcast
from — the map plots them by country and city.

### Keep what you like

Press the **heart** on any station to keep it in favourites. The favourites list remembers the
**order you put them in** — drag a station to move it — so your morning stations can live at the
top. Two buttons next to the player jump to the next and previous favourite, so you can skip between
your saved stations without going back to the list.

Everything you play lands in **Recently played**, which you can filter, clear, or **export as a CSV**
file to open in a spreadsheet. It stays on your machine.

### While it plays

The right-hand panel shows **what is playing** — artist and track — for the stations that publish it,
with buttons to copy the track name, look it up in Apple Music, or ask for it to be **Narrated**.

### Four ways to read the music

Under the track there are four analysis views of the same station, and they are the part of Agent
Radio that is not like other players. Each is a full-window overlay, opened from the **Analysis**
tab, and each one describes the music rather than the station.

![Four analysis views, clockwise from top left: VOCABULARY with a single serif letter and the tonal
centre; MATHEMATICS with the detected frequency, interval ratio, spectral centroid, Fourier peaks and
chroma distribution; EMOTIONAL with the phrase placed on a valence/arousal plane; MOTION with four
traces over time and the narrative beats.](assets/analysis-quadrants.png)

- **Vocabulary** — the music in words: one letter filling the frame for the tonal centre, with the
  dominant note and its frequency (C5 · 531 Hz), the key and how confident it is (C♯ minor, 75%), the
  interval and how dense the sonority is, plus a plain-language read of dynamics, tempo and harmony
  ("even dynamic plane", "tempo gathering", "mild tension").
- **Mathematics** — the same moment as signal: the detected frequency (f = 221 Hz), the interval
  ratio with its approximation error, the spectral centroid, the strongest components listed as
  sines, a chroma distribution across all twelve pitch classes, and a complexity figure in bits.
- **Emotional** — the phrase placed on a valence/arousal plane, labelled from *darker* to *brighter*
  and *low* to *high arousal*: words like *brooding*, *urgent*, *exalted*, *noble* sit where the
  music lands, with valence, arousal, harmonic tension, flow and evidence coverage as numbers. The
  beat strip underneath says where the phrase is: opening, development, climax, fermata, resolution.
- **Motion** — the shape over time: **opening → arrival → climax**, the number of narrative beats and
  how many candidates were measured, and four traces (arousal, valence, tension, density) plotted on
  a 0–1 scale, with a small valence/arousal inset.

All four are **estimates computed in the browser from the audio itself**, not from the station's
tags, and each says so on its own face: *heuristic labels · major/minor only*. They describe the
music; they are not a review of it, and a station that publishes no track data still gets them.

Along the bottom: play, pause, next and previous favourite, volume, and a mute. There is a **●
record** button that saves the live stream to a file while you listen, a **sleep timer** to stop
after a set time, and a **wake alarm** to start a station at a set time.

### Two stations at once

This is the newest thing here, and it exists because a scanner feed is more interesting with a bed
of music under it.

Play a station, then press **⧉** beside the volume. That station becomes the **overlay** — it keeps
playing while you choose a *second* station for the main player. Each row gets its own volume, and
each row shows which station it is.

Then press **⤓**: while the overlay is carrying actual traffic, the main station automatically gets
quieter, and comes back up when the traffic stops. That is exactly what SomaFM's *SF 10-33* does in a
studio — a bed with real dispatch traffic riding over it — except here you choose both halves.

### The spoken and written half (needs the local server)

Some extra features ask a language model that runs on your own machine, so they need the terminal
way of starting Agent Radio (option 3 above). The hosted page and the downloaded folder do not have
them, and nothing else depends on them.

- **Spoken DJ intros** — a voice introducing the station before it plays. Off until you install it;
  the **A⁺** badge says `offline` until then. See *Spoken DJ intros* below.
- **Four voices and four personas.** The voice is who speaks; the persona is how they speak.
  - Voices: **Emily**, **Paul**, **Sophie**, **Steven**.
  - Personas: **Classic FM announcer**, **Late-night lo-fi host**, **Hype MC**, **Shock Jock
    (unfiltered)** — plus **No DJ**, which switches the whole thing off.
  Both pickers sit at the top of the page, next to your profile, and they apply to the next station
  rather than interrupting the one playing.
- **A written note about the track** — a short paragraph describing what you are hearing.
- **Ask about a track** — a text box under *Now playing*; the answer comes from the model on your own
  machine, not from the internet. There is a microphone button for dictation.
- **A recap of your session** — what you have listened to, and what the diary made of it.

### On your phone

Open the hosted address. It installs to your home screen like an app, keeps working when the screen
locks, and remembers your favourites. The one thing a phone cannot have is the local server — so the
plain-`http` stations, the AI features, and the **⚡ Relay** button are Mac-only.

## What is on the screen

Look back at the picture at the top. There are four parts.

**On the left**, the station list. Search it, filter it by genre or country, or press the heart on
any station to keep it in your favourites. The two lists at the top of the left column — favourites
and recently played — start empty and fill up as you use it. Below them is the **station review
queue**, where you can flag a station that will not play, or hide one you never want to see.

**In the middle**, the station you have picked. Press the big play button on its card.

**On the right**, the station's whole file, in one column — and there is more here than first meets
the eye. From the top:

- the **artwork**, the track title and the artist;
- the **buttons**: Apple Music, **Narrate** (read the intro aloud), and **As the artist** (the DJ
  speaks as the artist rather than about them);
- an **"Ask the AI about this track"** field with an **Ask** button;
- an **analysis strip** — arousal, valence, harmonic tension, flow zone, evidence, and where the
  phrase is (opening, development, climax, fermata, resolution);
- a **metadata block**: display genre, raw genre, codec and bitrate, whether the stream is direct or
  needs the proxy, popularity, location, where the track title came from, whether narration is
  available, where the artwork came from, and a link to the station's own detail page;
- **Session history** — what you have played, with its own filter control;
- **AI listening diary** — the model's notes on what you have been listening to, written as it
  happens, with a button to write more.

Below those, inside the same column, is the **Broadcast origin** map: the station's position on a
world map, so you can see where the signal is actually coming from.

Both the session history and the diary stay on your machine.

**Along the bottom**, the player: play and pause, next and previous favourite, volume, the overlay
and duck buttons, the sleep timer, and the record button.

Three symbols look like nothing in words and are easy to miss: a small **A⁺** button (the
spoken-intro feature, which says `offline` until you install it), a **⏻** power symbol (only appears
when the announcer is switched off; it stops the spoken-intro engines), and **⧉ / ⤓** (the two
stations at once feature, described above).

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
outside their own country. Try three or four others before deciding anything is broken.

If the station streams over plain `http`, the hosted page cannot play it at all — that is what the
**⚡ Relay** button and the terminal way are for, and it is not a small set: **987 of the 1,943**
stream over plain `http`. With the relay running they play like any other station.

**Every station has a picture.**
All 1,943 records carry artwork. The letter tile still exists as the fallback for any record that
arrives without one, and it is generated rather than fetched.

**The `A+` badge says `offline`, or nobody speaks.**
The spoken DJ intros are an optional extra and they are off unless someone switched them on. Silence
is not a failed install and no other feature depends on it. To find out whether the voice server is
up **right now** — rather than what this file remembers — ask it, because an exit code is not a check:

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8091/health
```

`200` means it is running. Anything else — `000` when nothing is listening — means it is not, and
`./install-agent.sh` reports why rather than guessing: it probes this same port against its unit. If
you want the voices, see below.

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
node tools/build-catalog.mjs --limit 1406          # station list → app/agent-radio-stations.json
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
With one, `/stream/:id` proxies audio.

**The link-out policy is currently empty.** SomaFM used to be refused with `403 link-out-only` and
sent to its own player; it now plays through the relay like every other station, and the relay sends
a user-agent the station accepts (named in `UA_BY_HOST`, with a comment saying so). The mechanism is
still implemented — a host listed in `LINK_OUT_HOSTS` is refused rather than proxied, naming the
provider's own player — it simply has no members. That rule lives in the relay, not in the catalog,
so the two cannot desync.

## The runtime killswitch

**The runtime-release dialog is wired on both platforms, and the difference is only which supervisor
it commands: systemd user units on Linux, launchd services on macOS.** Same browser half, same relay
routes, same contract.

It acts on **two** engines on either platform — narration is a script engine plus a voice engine, so
stopping only the voice leaves a 4 GB model generating text nobody can hear:

**On Linux** — end to end through the unit files in `linux/`:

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

**On macOS** — the same four routes on the same relay, commanded by the launchd service
`com.ocho.agent-radio.runtime-controller` (`launchd` has no `systemctl`; the controller stops the
services by label). Measured on this machine, with the engines not loaded:

```
POST /runtime-controller/status   (Origin: the page's own)
→ {"state":"stopped","detail":"runtime is unloaded and the loopback listener is absent"}
```

So the Mac half is not a stub: the controller is installed and running, and the relay answers. **What
this repository has measured on the Mac is `status`**, not a stop — with nothing loaded there is
nothing to stop, so the press has not been exercised here end to end. On Linux the same four routes
are measured through a real stop; if you need the Mac path proved the same way, say so and it can be
tested against a loaded runtime rather than asserted in a README.

Both halves enforce the same two rules before anything acts:

- **same-origin, enforced by the relay** — a request from any other page is refused, so a stray tab
  cannot stop your radio. A `curl` without the page's `Origin` gets `same_origin_required`, which is
  the refusal working, not a broken endpoint.
- **a fresh nonce per action** — 24 bytes, 30 seconds, single use; replay answers `403`.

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

## Two stations at once, and the ducking that makes it a mix

The player holds two `<audio>` elements; the operating system mixes them. Pressing **⧉** promotes
whatever is playing to the overlay, and the main player is then free for a second station. Each
row carries its own volume and its own station name.

The overlay is deliberately outside everything else in the page: it has no analyser, it does not own
the OS media card, and the sleep timer ignores it. Those all belong to the main station, because two
streams cannot share one media session and an overlay that paused whenever the main paused would not
be an overlay.

**Ducking** (the **⤓** button) is what turns two streams into a mix. It measures the overlay's own
waveform on a 100 ms tick and drives the page's existing duck-token machinery
(`beginAudioDuck`/`endAudioDuck`) — the same path that fades music under narration:

| | |
| --- | --- |
| duck threshold | 2 loud frames (~200 ms), ceiling 0.30, 220 ms fade in |
| release | 12 quiet frames (~1.2 s), 600 ms fade out |

Both numbers are hysteresis, not taste: without them the bed pumps between syllables, and it stays
down through the pause between two transmissions.

**A quiet channel never ducks.** The measurement is the overlay's own level, so an idle repeater —
which is most of the time — leaves the music alone.

Two web-platform traps, both of which report success while doing nothing:

- **`requestAnimationFrame` stops in a hidden tab** (measured: 0 ticks in 500 ms). Volume fades were
  rAF-driven, so ducking silently failed whenever the window was not visible — exactly when someone
  is listening without looking at the page. `fadeVolume` now snaps to its target when
  `document.hidden`, and a `visibilitychange` handler lands on the computed level if the tab hides
  mid-fade. Narration ducking had the same dependency and is fixed with it.
- **`createMediaElementSource` on a cross-origin element does not throw.** It succeeds and the
  element goes silent, because the graph is tainted — a `try`/`catch` around it would never fire.
  Ducking is therefore refused *before* the call, by `ovSameOrigin()`. On the hosted page an overlay
  is the station's own URL, so the button answers "Ducking needs the relay" and the overlay keeps
  playing.

## HLS streams — not supported, and here is what that costs

Some stations publish only an `.m3u8` playlist. **None is in the catalog**: every HLS record was
removed rather than hidden, because none has ever played.

Chromium cannot hand an `.m3u8` to an `<audio>` element — it asks for a media file, receives text,
and stalls with no error at all. `hls.js` 1.7.4 is still vendored under `vendor/` (Apache-2.0, with a
NOTICE beside it) and the relay still serves it from an explicit `/hls.min.js` route, but it is
**currently unused**, and the CSP entries its hosts needed are kept for whoever finishes the work.

Two measured facts a fix would have to deal with:

- **hls.js must be tried before native.** Chromium reports
  `canPlayType('application/vnd.apple.mpegurl')` as `"maybe"` and then fails the source with
  `MEDIA_ERR_SRC_NOT_SUPPORTED` (error 4). A truthy `canPlayType` is not evidence; MSE support is.
  Native would be the fallback for iOS Safari, which has no MSE for audio.
- **`connect-src` blocks the playlist fetch** unless the host is named — and the CSP expiry test
  cannot catch it, because that test checks URLs the page literally fetches while station URLs
  arrive at runtime from the catalog. `tests/tests-csp-hosts.cjs` exists to close that gap.

**The fault that would bite a fix first:** even with the playlist reachable, this build parses the
manifest and never buffers audio — the element is unpaused, duration reads `live`, `readyState` stays
0 and `currentTime` stays 0. Solve that before re-adding a single station.

## Genres: the raw style and the parent

Two different fields, and confusing them silently flattens the catalogue:

| field | holds | example |
| --- | --- | --- |
| `genre` in the catalog | the **raw** style the source gave us | `Rock` |
| `taxonomy.genreParent` | the **displayed** genre | `Exclusive` |
| `genre` in the page's inlined `STATIONS` | the **parent** | `Exclusive` |

A bulk edit that writes a raw style into the page's `genre` field would move 1,200 records out of
their genres at once and look like a data loss. Check which field a file uses before editing either.

## Scanner feeds, and how one gets in

Scanner stations are admitted by **listening**, not by name or content type. Every candidate is
sampled with `ffmpeg` — 20–60 s — and scored on dead-air fraction, transmission gaps and
zero-crossing rate. Music never has dead air; dispatch radio is mostly dead air.

That rule exists because names and MIME types lie, repeatedly:

- **`police` in a name is not dispatch.** 警察廣播電臺 (Taiwan's Police Radio Station) is a
  music-and-traffic *network* that happens to be police-operated; nine of its feeds played the same
  song and were removed.
- **`fire` in a name is usually music.** Apostolic Fire Radio, She On Fire, Fire Hott Radio,
  "Free Fire Radio" (libertarian talk).
- **A hosted aggregator can be a wall.** Broadcastify answers `200 audio/mpeg` with a correct
  `icy-name` and then serves **digital silence** (peak −180 dBFS, `icy-pub: 0`). Its feeds cannot be
  carried.

Three rate-limit traps that look exactly like dead feeds — probe with spacing or you will remove
working stations:

| host | behaviour |
| --- | --- |
| `d.liveatc.net` | edge hosts reset connections after a burst; recovers on its own |
| `stream.hobbyscoop.nl` | silences connections after a burst; a single listener is fine |
| `52.73.63.36` | returns digital silence under burst; fine at ≤1 connection at a time |

Two expectations that belong in any UI carrying these:

- **A repeater is idle most of the time.** A quiet minute means it is working. The station records
  say so, because otherwise a listener concludes it is broken.
- **Almost all open scanner feeds are plain `http`**, so they need the relay and cannot play on the
  hosted page directly.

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
all 1,943 stations in the catalog; the monogram is only a fallback for a record with no artwork. Opening it over `file://` needs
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
