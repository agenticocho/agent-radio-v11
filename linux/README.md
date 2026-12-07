# Agent Radio on Linux

The Linux half of Agent Radio: the same page and the same relay, run as **user services** instead of a
Mac's launchd tree — plus the voice server and the request-activated controller that stops and starts it.

![Agent Radio, main screen](../assets/screenshot.png)

**That picture is the Mac's capture, not this box's.** `assets/screenshot.png` is shared asset material
and nothing in this tree was captured on Linux — there is no Linux screenshot. Read it as the layout the
page renders (the HTML is the same page, `app/agent-radio-v11.2.html`), not as evidence about how this
half looks when it runs. A capture that implies a platform it was not taken on is worse than no capture,
so it is labelled rather than replaced; Mike has flagged the capture itself as poor and it is being
replaced on the Mac side.

**What you need:** Node 18 or newer (this box measures v22.22.1) and a browser. That is the whole list
for the page and the relay. Spoken intros additionally need two model files — sizes and the one manual
step are in [Optional: spoken intros](#optional-spoken-intros).

## Three ways to use it

- **Try it** — `node tools/build-static.mjs --zip` bakes the page and catalogue into `dist/` and a
  `dist.zip` beside it: unzip, double-click `index.html`. No Node, no server, no permissions.
- **Run it** — `node app/agent-radio-relay-v11.2.js`, then open `http://127.0.0.1:4211/`. The relay
  serves the page, proxies the streams the browser cannot fetch directly, and answers `/health`.
- **Service it** — `./linux/install-units.sh` copies the units to `~/.config/systemd/user/` and starts
  nothing; you enable what you want.

**Does this work on my phone?** No. The relay pins `HOST = '127.0.0.1'` in its source, so there is no
LAN listener to point a phone at — loopback is the authorization boundary here, not a default that
someone forgot to change. The static bundle is the only artifact that needs no server, and nothing in
this tree has been measured on a phone; treat that as untested rather than as a feature.

## What you can do

Grouped by what you are doing, not by what the files contain. Every item below is in
`app/agent-radio-v11.2.html`, the page this half serves.

- **Find something to hear** — search, browse by genre family and country/language, four scanner
  families (weather, police/fire/rescue, aviation, amateur), shuffle, and the map view.
- **Keep what you like** — hearts, drag-to-order, recently played, and CSV export of the list.
- **While it plays** — track info and the analyser, sleep timer, wake alarm, and recording.
- **Two stations at once** — the second (`overlay`) player, with the first station ducked while the
  overlay has traffic; the overlay is deliberately invisible to the analyser.
- **The AI half** — now-playing commentary and spoken intros. It needs a local server; with nothing
  running on the two ports it does nothing, and it says so instead of failing quietly.

## What is on the screen

Keyed to the screenshot above, and naming the symbols a picture cannot explain:

| what you see | what it is |
| --- | --- |
| `⧉` on the now-playing card | **Copy** the artist / title to the clipboard |
| `⤓` in the volume stack | **Duck**: drop the main station's volume while the overlay player has traffic |
| `⏻` beside the DJ selector | **Local AI Runtime** panel — visible while no DJ is selected |
| `A⁺` (markup `A<sup>+</sup>`, `#aiBadge.ai-badge`) | **Local AI status** — the AI half's own state. The name is the element's `title`. It is a separate control from `⏻`, which is why a reader sees two symbols and one caption would misdescribe them |
| `×` on the overlay strip | Stop the overlay player |
| the analyser strip under the player | Level / dynamic readout of what is currently playing |

### What this page does not have (stated, not omitted)

The Mac's page and this one are the same HTML, but not the same feature set, and a reader should not
have to infer that. Measured against `app/agent-radio-v11.2.html` in this tree:

- **No full-window analysis overlays.** The Mac page has four under "AGENT RADIO · MUSICAL VOCABULARY"
  (tabs VOCABULARY / MATHEMATICS / EMOTIONAL / MOTION: a framing letter with tonic and confidence,
  frequencies and interval ratios with a chroma distribution, an emotional plane with words placed in
  it, beat structure across a track). None of those strings or views exist in this page.
- **No stories panel.** The right-hand panel on this page carries Now playing, Session history,
  Broadcast origin (a map), and the AI listening diary — four named sections, not the four the Mac's
  README lists, and not the eight Mike counted on the Mac page. There is no stories section here.
- **Four voices and four personas, plus "No DJ".** The voices are the TTS speakers (`emily`, `paul`,
  `sophie`, `steven`), documented in the contract below. The personas are a *style* key the Mac's
  narration engine consumes; this half accepts the field and ignores it, because there is no style
  engine here — see [the request shape](#narration) rather than assuming parity. "No DJ" is the
  narration-off state, and off is the default: the voice server and the script writer install, but
  nothing starts them until someone does.
- **SomaFM plays like any other station.** It used to be refused by policy and offered as a link-out;
  that is retired. SomaFM now gates on the `User-Agent` a client introduces itself with, so the relay
  carries a per-host table (`UA_BY_HOST`) and sends a player UA **only** to their hosts — measured,
  `VLC/3.0.20 LibVLC` answers 200 where `AgentRadio/10.0` answers 403. Every other host keeps the
  default string, which exists because other stations gate on a player UA too. Track titles come from
  their published `somafm.com/songs/<channel>.json` feed.
- **No phone.** See above: the relay is loopback-only by construction.

## If something is not right

Five things that actually happen, each with what it really means.

1. **A station is silent.** A quiet channel is **idle, not broken** — scanner feeds and most plain-http
   stations carry long silences by design. Test the origin, not the page:
   `curl -s -o /dev/null -w '%{http_code}\n' '<stream_url from the catalogue>'`. Most open scanner feeds
   are `http`, so they only play through the relay; with the relay down they are silent while an
   `https` station still plays.
2. **The page says "No stations loaded yet."** The relay started without a catalogue. The banner names
   the command (`node tools/build-catalog.mjs --limit 2000 --floor 6`); run it, then restart the relay.
3. **The page reports "no relay" while the relay is running.** A page and a relay that disagree about the
   port report no-relay, not broken-relay. The unit pins `AGENT_RADIO_PORT=4211`; the reference
   deployment runs 18183. Ask the unit: `systemctl --user show agent-radio-relay.service -p Environment`.
4. **A restart said it worked and the old page is still served.** `systemctl --user restart` returning 0
   is not a check. Compare the pid and ask the relay for its own answer:
   `systemctl --user show -p MainPID --value agent-radio-relay.service`, then
   `curl -s 127.0.0.1:4211/health`. This has a Mac twin: `launchctl kickstart -k` reported success while
   the old process kept serving a catalogue from before the edit.
5. **Narration is silent.** That is the default, not a failed install:
   `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8091/health` → `200` means up, `000` means
   nothing is listening. Use this check rather than inventing one — it is the same path
   `install-agent.sh` probes, and a second check would only be a second thing to keep in sync.

## Optional: spoken intros

**Narration is off until it is installed and enabled. Silence is the default state, not a failed
install** — on both halves, not just this one (the Mac's narration service has been disabled since
2026-12-01; Jarvis's correction to this README, and the reason there is no Mac/Linux difference to
explain).

Two model files, measured on this box:

| file | bytes | what it does |
| --- | --- | --- |
| `Spark-X2.6-4B-Q4_K_M.gguf` | `3,543,441,312` | writes the script (port 19081) |
| `neutts-2e-Q8_0.gguf` | `362,936,736` | speaks it (port 8091) |

**The one manual step:** `neuphonic/neutts-2e-q8-gguf` is a gated repository, so the download needs an
access request granted by a human once — until then `huggingface-cli download` answers `403`:

```sh
huggingface-cli download neuphonic/neutts-2e-q8-gguf neutts-2e-Q8_0.gguf --local-dir ~/models/neutts-2e-gguf
```

Kokoro, the alternative voice engine, fetches from plain GitHub release URLs and needs no request.
Mirroring the Q8 file behind a plain URL is how both properties are had.

---

## Part 2 — maintainer detail

Everything below is for whoever maintains this tree. A normal reader can stop here.

```
linux/systemd/                       user units (never system-wide)
linux/install-units.sh               copies them to ~/.config/systemd/user/, starts nothing
linux/RUNTIME-CONTROLLER-CONTRACT.md  the runtime control contract: verbs, nonces, schemas, obligations
linux/runtime-controller/             the consumer the controller unit runs; its verb stops the voice
linux/tts-server/                     the voice server the tts unit runs (NeuTTS-2E Q8_0 GGUF)
tests/tests-runtime-controller.cjs    drain, sweep, terminal state, and the stop/start transitions
tests/tests-tts-server.cjs            the voice server: /health, whole-utterance synthesis, loud failure
```

### Mapping

| launchd unit (Mac) | Linux unit | state |
| --- | --- | --- |
| `com.ocho.agent-radio.relay-r13r9` | `agent-radio-relay.service` | **ready** — same command the launcher runs |
| `com.ocho.agent-radio.tts-warmup` | `agent-radio-tts-warmup.service` | shape ready, command unknown |
| `com.ocho.agent-radio.tts` | `agent-radio-tts.service` | **ready** — NeuTTS-2E Q8_0 GGUF on `127.0.0.1:8091` |
| `com.ocho.agent-radio.jang19081` | `agent-radio-jang.service` | **ready** — Spark-X2.6-4B Q4_K_M via `linux/narration/spark-server.sh` on 19081 |
| `com.ocho.agent-radio.runtime-controller` | `agent-radio-runtime-controller.service` + `.path` | **ready** — stops/starts the tts unit and nothing else |
| `com.ocho.agentradio.refresh` | `agent-radio-refresh.service` + `agent-radio-refresh.timer` | shape ready, command unknown |
| `com.ocho.agent-dj-optiq-swap-proxy` | **none, deliberately** | belongs to a different project; Jarvis flagged the double-count himself |

"Shape ready" means the unit is installed-shaped and correct in its dependencies, but carries a
`TODO_UNRESOLVED` block naming the facts the launchd summary does not contain: the executable, the
model path, the port. `install-units.sh` skips those and prints what each one needs, so nothing is
half-installed and nothing silently points at a made-up path. Measured on this tree,
`bash linux/install-units.sh --dry-run` ends `installed=6 skipped=3`. The three skipped are
`agent-radio-refresh.service`, `agent-radio-refresh.timer` (it drives the service) and
`agent-radio-tts-warmup.service`. The voice warm-up is the open decision: the new server pays its own
load cost at start, so what a separate warm-up job should do here has not been decided.

### Three mappings that are not one-to-one

1. **`tts-warmup` is not a daemon.** Jarvis was explicit: it exists to pay the model-load cost
   before the first request. launchd runs it as a one-shot job; here it is `Type=oneshot` with
   `After=` and `Requires=` on `agent-radio-tts.service`, which is the same guarantee in systemd's
   vocabulary.
2. **`refresh` becomes a timer plus a oneshot.** launchd's `StartInterval` has no direct analogue
   in a service; the systemd idiom is `agent-radio-refresh.timer` (`OnCalendar`, `Persistent=true`)
   driving `agent-radio-refresh.service`. The cadence lives in the timer, the work stays a command.
3. **`runtime-controller` is neither a daemon nor an `ExecStartPost=`.** Measured on the installed
   Mac controller: launchd activates it per request from a queue directory, it holds no PID, and its
   status 0 is the absence of a process rather than a supervision hook. The Linux mapping is
   `agent-radio-runtime-controller.path` (`DirectoryNotEmpty=`) activating a `Type=oneshot` service.
   `ExecStartPost=` would fire once per relay start, which is a different control entirely. The
   consumer that unit runs lives in `linux/runtime-controller/`, and the agreement between it and
   the relay is [`RUNTIME-CONTROLLER-CONTRACT.md`](RUNTIME-CONTROLLER-CONTRACT.md). Its verb stops
   `agent-radio-tts.service` and starts it again; the relay is never in the transaction.

### Binding

The relay pins `HOST` to `127.0.0.1` in the source, so there is no `ListenStream=` to configure and
nothing to firewall off from the local network. The unit pins `AGENT_RADIO_PORT=4211` deliberately:
the default in the source is 4211 but the reference deployment runs on 18183, and a service that
silently disagrees with the documented port is a support call waiting to happen. Change it in the
unit, not in the environment, so `systemctl --user show` answers the question.

The voice server binds `127.0.0.1:8091` from inside its own source — the loopback address is the
authorization boundary and is not configurable; the unit pins `AGENT_RADIO_NEUTTS_PORT=8091` so the
filesystem-driven controller and the unit agree on one number rather than two defaults.

`AGENT_RADIO_NO_OPEN=1` is set because a service has no terminal to open a browser in and must
never try.

### Catalogue numbers in the README are measured, not remembered

The figures in this file's front half come from the catalogue the relay loads, `catalog.json` —
the tracked file. `app/agent-radio-stations-v11.2-projected.json` is a gitignored build artifact
carrying the same bytes, so a fresh clone has no copy at that path:

```sh
jq 'length'                                     catalog.json   # 1943
jq '[.[].taxonomy.genreParent]|unique|length'    catalog.json   # 26
jq '[.[].country]|unique|length'                 catalog.json   # 222
jq '[.[]|select(.favicon!=null and .favicon!="")]|length'       # 1943
jq '[.[]|select(.stream_url|startswith("http://"))]|length'     # 987
```

**Measured 2026-12-07 at `ceb76ff`; the 2,069 figures further down are the previous build.**
The tracked catalogue is now 1,943 records, none of whose `taxonomy.genreParent` is
`Religious & Spiritual`, and 103 are `Exclusive`. The deployment step is the part that bites:
`app/agent-radio-stations-v11.2-projected.json` on this box was a 2026-12-06 build carrying 2,069
records, 55 of them still `Religious & Spiritual` and 97 `Exclusive`, because the tracked
catalogue and the file the relay actually loads are two different artefacts. Copy the tracked one
over the projected path after every pull, then read the relay's own `totalRecords=` line at start
rather than assuming the copy landed.

**Two different numbers, both honest: the catalogue and the served page.** Measured on this box
they happen to be equal — catalogue 2069 records, the relay answering `"registeredStations":2069`,
and the published page carrying 2,069 inlined records — but equality is a property of *this* build,
not of pages in general, so a count should always name its artefact. What does not vanish is
playability: **1,040 of the 2,069 stream over plain `http`**. Behind the relay
(`http://127.0.0.1:4211/`) all 2,069 are in reach, because the page hands playback to `/stream/:id`
on the same origin. The published copy at `agenticocho.github.io` lists all 2,069 and marks the
1,040 `http only`; an `https` page cannot load `http` media, so on that copy the playable set is
1,029. Both counts are honest and they answer different questions. The discriminating check is the
size of the gap: a page that dropped plain-`http` feeds would lose about a thousand records, so an
eleven-record catalogue-versus-page difference is something else and should be measured rather than
attributed to mixed content.

Re-run them before editing any of those numbers. The count is 2069 because the catalogue now
applies an exclusion **rule**, not because four records were deleted once: Israel and Israeli
stations are excluded in `tools/build-catalog.mjs` on country code, on country name, and on
unambiguous city/region names for records whose country field is missing — the last signal exists
because the Mac's four carried no country code at all, so a code-only filter would miss half of
them. The rule fails closed (a positive match is required), and it is the only durable form of the
removal: a hand edit to the JSON comes back on the next build. With those four gone the country
count moves, which is the exclusion visible in a number.

**Scotland is its own country slot, and the record count is not the station count.** 45 records
carry country `Scotland` and they hold 44 distinct station names — one name has two front doors, so
publishing either figure without saying which it is invites the other to be read as an error. The
rule lives in `tools/country-rules.mjs` and is applied at record time: a place field decides, and the
station's own name is only consulted when it carries no place at all — `Celtica Radio` (region
Wales) is United Kingdom on that rule, `Celtic Music Radio` (Glasgow) is Scotland. `country_code`
stays `gb` for both, because Scotland has no ISO code and every lookup keyed on the code breaks if
one is invented.

A copied number is a lie with a citation, and so is a difference that is a revision: the 1,410 /
1,191 / 823 once attributed here to "the Mac's README" were an older copy of **this same file**, not
a platform difference — measured against `origin/main`'s `catalog.json` (sha256 `0399a687…`, 1412
records, pre-exclusion) those figures reproduced exactly. Our tracked file is now sha256 `0b4662beea94`.
Note also that this is the file's count, not necessarily the served count: the relay's verification
gate drops records it rejects and publishes `catalog.dropped` on `/health`, so read that when the
relay is up.

### Narration

Mac narration is served by JANG. On Linux the same seam is stood up from two local servers, and
`linux/narration/narrate-station.py` proves it end to end:

| half | engine | port | notes |
| --- | --- | --- | --- |
| text | **Spark-X2.6-4B Q4_K_M** via `llama-server`, OpenAI-compatible | 19081 | the port the shipped page's bridge expects |
| voice | NeuTTS-2E Q8_0 (`agent-radio-neutts-server.py`) | 8091 | the port the shipped page's client expects |

Under systemd these are `agent-radio-jang.service` and `agent-radio-tts.service`. Not enabled by
default, on purpose: a model loader that starts at boot spends RAM on most boots and answers nobody.

```sh
llama-server -m ~/models/spark-x2.6/Spark-X2.6-4B-Q4_K_M.gguf --host 127.0.0.1 --port 19081 -c 4096 -t 10 --jinja
linux/tts-server/agent-radio-neutts-server.py --port 8091
linux/narration/narrate-station.py --station "Black Sabbath - War Pigs" --station-genre metal --out out.wav
```

Measured on this box, CPU only: Spark generates at **90 tok/s** (771 prompt t/s), a 21-token script in
0.30 s, and NeuTTS speaks 5.18 s of audio in 4.06 s — **4.36 s wall for 5.18 s of speech**, so the
whole narration is faster than realtime. Output verified as real audio: 24 kHz mono, peak 0.80, RMS
−21.3 dBFS.

**Serve Q4_K_M, not Q8_0** — measured on this box, same prompt, same seed, CPU only:

| quant | size | generation | prompt |
| --- | --- | --- | --- |
| **Q4_K_M** | 3.4 GB | **93.3 tok/s** | 168.9 tok/s |
| Q8_0 | 4.1 GB | 10.7 tok/s | 66.6 tok/s |

Q8_0 is **nine times slower** — not the modest trade the label suggests, and enough to put a narration
behind the music instead of in front of it. Q4_K_M is what the narration server runs. Q8_0 stays on
disk only as a quality reference; no quality evaluation was done beyond reading both outputs, so the
choice here rests on latency, not on a measured quality difference.

**Two facts about Spark-X2.6 that cost time to find:**

1. **`spark2_5` needs llama.cpp build ≥ b10828.** This host has 10931 and loads it; `llama-cpp-python`
   0.3.38 bundles an older build and is not a safe bet for this architecture.
2. **It reasons before it answers, and the reasoning eats the whole token budget.** With the default
   template, `content` comes back **empty** and the reasoning sits in `reasoning_content` — a failure
   that looks like a broken model and is a broken request. Send
   `chat_template_kwargs: {"enable_thinking": false}`. `reasoning_effort` accepts only `high` or
   `low`; `none` is rejected by the template with a 400.

#### One shape on the wire, the page's four keys accepted on the way in

The shipped page does not send `{text, voice, emotion}`. It sends **four** keys
(`app/agent-radio-v11.2.html`, `speakWithNeuTTS`):

```js
JSON.stringify({ text, tone: toneLabel, persona: personaKey, speaker: speakerKey })
```

Each one is a different thing, and treating any two as aliases of each other is wrong:

| page field | what it is | what this server does |
| --- | --- | --- |
| `speaker` | the voice: emily, paul, sophie, steven | accepted as an alias of `voice` |
| `tone` | **free text** from the language model — "friendly and engaging" | **mapped** onto the seven emotions, not rejected |
| `persona` | a **style** key (`classicfm`), not a speaker | accepted and ignored: Linux has no style engine |
| `text` | the script | spoken |

The response is one shape and does not vary: `GET /health` →
`{status, model, voices, emotions, rtf_last}`. `rtf_last` is optional for a caller; it is published
because it is the field that showed Q8 at 3.2× the torch release.

**Why `tone` is mapped rather than aliased.** The contract field is free text; the engine takes one of
seven enumerated emotions. Key-renaming alone turns a working call into a 400 — measured,
`tone: "friendly and engaging"` → `unknown_emotion`, and the same audio with
`emotion: "neutral"` → 200. So `tone` is resolved through a word table to the nearest emotion, the
choice is logged, and only genuinely unrecognised text falls back to `neutral`. Verified after the
change: `{tone: "friendly and engaging", persona: "classicfm"}` → 200, 2.22 s of audio.

**A correction to an earlier claim in this file.** It said "`persona` maps to voice because a persona
is who speaks". That was wrong, and the page's own call signature is what disproves it: it passes
`persona` and `speaker` **separately**, so they cannot be the same field. The mapping was corrected
by a second writer working in this tree and is recorded here with the evidence rather than quietly
replaced.

#### Two engine properties worth knowing before building on them

**NeuTTS-2E is non-deterministic per request.** The library constructs the engine with `seed=None`,
so each call draws a fresh seed. Verified here on three identical requests (same text, same voice,
same emotion — three different `sha256`, durations 3.04 / 2.58 / 2.56 s), and independently by the
Chair on a different text. Two consequences:

- a narration **cache keyed on `(text, voice, emotion)` can never hit** — the output differs every
  time, so a naive cache is a file that grows and never serves;
- a **duration budget derived from text length is an estimate**, not a prediction, and any test that
  asserts byte-identical audio from identical input is asserting something the engine does not do.

**The ONNX codec is gated in practice.** `neuphonic/neucodec-onnx-decoder` reports `gated: auto` and
still answers `403 — not in the authorized list` for files, while `neuphonic/neucodec` (the codec this
server actually loads) resolves `206`. So the torch/GGUF codec path is the available one; an ONNX-only
deployment would need an access request first, exactly like the GGUF backbone did.

#### Fixed speakers, and a cloning path that is deliberately unused

**The operator's decision, confirmed to the Local Chair on 2026-11-29: fixed speakers only. No cloning layer is built, on either platform.** (It reached this tree as a relay from the peer Chair, which is why the chain is written out rather than compressed — an attributed decision is worth the extra clause.) The reasoning outlives the answer and belongs beside the code it constrains:

- **Cloning was tried and abandoned for a cause that has not changed** — none of the four cloning engines could hold an accent while changing delivery. NeuTTS-2E separates identity (a pre-encoded speech-code prefix) from delivery (one emotion token) by construction, and that separation *is* the capability this satellite uses.
- **A cloning layer buys a consent regime.** No clone of a named person ships without recorded consent; fixed speakers are synthetic by construction, so that obligation never arises. A cloning layer would convert a solved problem into a permanent compliance obligation in exchange for a feature nothing here calls.

**The artifact we build on is the same family in fixed-speaker mode.** NeuTTS-Air Q4 GGUF is the candidate because Q4 for 2E is unreachable; Air's cloning path **exists in the weights and is not exercised, tested or supported here**. Do not document it as a feature and do not quietly remove it: a later reader who finds the cloning path must find this paragraph beside it.

### Voice servers

Two implementations of the same contract, so an engine can be swapped without touching the
controller, the units or the probe:

| file | engine | port | needs |
| --- | --- | --- | --- |
| `linux/tts-server/agent-radio-neutts-server.py` | NeuTTS-2E Q8_0 GGUF (llama.cpp + NeuCodec) | **8091** under the unit (`Environment=AGENT_RADIO_NEUTTS_PORT=8091`); its source default is 8092 | `neutts[llama,onnx]`, `neutts-2e-Q8_0.gguf` in `~/models/neutts-2e-gguf` |
| `linux/tts-server/agent-radio-tts-server.py` | Kokoro (int8 ONNX) | 8091 by default — the same port as the NeuTTS server under the unit, so only one of the two can run at a time. This is the alternative engine; `agent-radio-tts.service` does not execute it | `kokoro-onnx`, model + voices in `~/.local/share/agent-radio/tts` |

Both answer `GET /health → {status,model,voices,rtf_last}` and `POST /synthesize → audio/wav` with
`X-Agent-Radio-*` headers, bind loopback only, and refuse to start when their model is absent
rather than binding a port and answering 500.

The NeuTTS server also serves a hand-test page at `GET /`: a text box, the four voices, the seven
emotions, and a player that shows audio-seconds against wall time. It exists because a bare JSON
404 at the root tells a visitor nothing, and because "does the voice sound right" is not a question
`curl` answers.

**Measured on this box, CPU only**, same sentence, same voice, through the contract. Three
backbones were built and measured; **only Q8 is supported**:

| backbone | load | RTF (HTTP) | status |
| --- | --- | --- | --- |
| torch BF16 (`model.safetensors`) | 79.3 s | 2.58 | **retired** — 2.6× slower than realtime |
| **GGUF Q8_0** | **11.4 s** | **0.85** | **the supported path** — faster than realtime |
| GGUF Q4_0 | 11.3 s | 0.80–0.93 | **retired** — within noise of Q8, lower-quality quant |

Q8 is kept on the quality-per-megabyte argument and because one supported path lets the refusal
message name exactly one file to fetch instead of describing a matrix. The server scans its model
directory for `*q8*.gguf`; `AGENT_RADIO_NEUTTS_GGUF` overrides the search; `/health` names the file
it actually loaded.

**CORS is required, not optional.** The shipped page is opened from `file://`, where its origin is
`null`, and its synthesis call is a JSON `POST`, which the browser preflights with `OPTIONS`. A server
with no `Access-Control-Allow-*` and no `OPTIONS` handler is invisible to it: the preflight got `501`
before this was added, and every call failed with a bare "Failed to fetch" that names neither cause.
The server now sends the CORS headers on every response, exposes the `X-Agent-Radio-*` headers so the
caller can read RTF, and answers preflight with `204`. The bind is still loopback, so the exposure is
this machine's browser; `AGENT_RADIO_NEUTTS_ALLOW_ORIGIN` narrows it.

**The client hardcodes port 8091** (`NEUTTS_BASE = 'http://127.0.0.1:8091'` in
`app/agent-radio-v11.2.html`) and the bundle's CSP `connect-src` allows 8091 but not 8092. To serve
the shipped page, run this server with `--port 8091`; the default stays 8092 so the two engines do
not fight over one number without a decision.

Provisioning is one command, once, with an account that has requested access to the gated repo:

```sh
huggingface-cli download neuphonic/neutts-2e-q8-gguf neutts-2e-Q8_0.gguf --local-dir ~/models/neutts-2e-gguf
```

A `403` there means the access request has not been granted yet. **This is the one place the tree is
not reproducible by an unattended fresh clone** — the gate needs a human, once. Kokoro, by contrast,
fetches from plain GitHub release URLs; mirroring the Q8 file behind a plain URL is how both
properties are had.

Two dependency notes for whoever installs this: `torchtune` (pulled by `neutts`) imports
`torchao.dtypes.nf4tensor`, which torchao 0.18 removed — pin **`torchao==0.9.0`**. That pin
contradicts `neucodec`'s declared `torchao>=0.12`, and the codec still works; the conflict is a
declaration, not a failure, and it is worth watching on the next upgrade.

### HLS — present, unused, and removed at the source

**No HLS station ships.** Measured on this box: 0 records carry `.m3u8` or `.ts`, and the catalogue
rule refuses both at build time (`tools/build-catalog.mjs`) and at merge time
(`tools/merge-catalogue-floor.mjs`) — on the source's `hls` flag, on `stream_type`, and on the URL
extension. The reason is that none of them ever played: an `.m3u8` cannot be handed to `<audio>`,
sending it to the relay does not help (the relay proxies bytes and cannot parse a playlist, so the
element sits at `readyState 0` while the UI says "playing"), and a `.ts` SEGMENT url is worse — it is
not even recognised as HLS, so it goes straight to `<audio>` and fails silently.

The vendored hls.js is **present but does not deliver a working station today**: where it is reached,
`connect-src` has to admit the playlist hosts and this build still parses the manifest without
buffering audio. Treat it as scaffolding, not as a feature. The two records that were caught by this
on this box were BBC streams carrying `.ts` segment paths — one of them a 5 Mbps **video** stream
sitting in a radio catalogue.

### Starting and stopping: the app owns its engines

`./run.sh` starts the relay **and** the two engines behind narration — the voice server on 8091 (the
port the page's bridge calls) and the narration model on 19081 — and stops all three again when it
ends. Ctrl-C, a closed terminal or `--rebuild` failing are the same event to it: the `TERM` trap runs
the cleanup, the relay is stopped first, then the engines, and a stop that only signals is not a stop
(TERM, wait ten seconds, then KILL, the same rule the runtime controller applies to the units).

Measured on this box, from one command and one `kill`:

```
./run.sh   -> 4211 200 · 8091 200 · 19081 200, and eight seconds later the log reads
              "Voice server ready on 8091 (NeuTTS-2E Q8)." / "Narration model ready on 19081".
TERM       -> all three ports closed, no children left, pid files cleared
```

**If the voice server exits with `cannot import name '_imaging' from 'PIL'`**, the shell that started
it had another virtualenv on `PYTHONPATH` — an activated Hermes, conda or anaconda shell does exactly
that. The message names PIL, which sends you to the voice engine; the cause is the shell. `run.sh`
strips `PYTHONPATH`, `PYTHONHOME` and `PYTHONSTARTUP` for the voice server for this reason, and will
now tell you the process died and print its first log line instead of only saying it did not answer.
Measured with the polluted variable still set in the parent shell: the sanitised start answers
`/health` 200 in about 22 seconds with four voices and seven emotions.

`--no-engines` starts the relay alone, for a box without the weights or when you want the radio and
nothing else. An engine that cannot start is reported with its log path and **does not stop the app** —
narration being silent is its documented default, not a failed install. `AGENT_RADIO_TTS_CMD` and
`AGENT_RADIO_KOKORO_CMD` let a different voice binary be substituted without editing the script.

**A rebuild no longer overwrites the catalogue by default.** `--rebuild` fetches from radio-browser,
which is a different population from the curated catalogue this repository tracks — measured on this
tree, a fresh build shares 38% of its streams with it. The build goes to a temporary file, the overlap
is computed with the same stream key the dedupe uses, and below 50% it stops:

```
That rebuild would replace the catalogue, not extend it.
  existing: 1938 streams
  built:    1088 streams, of which 420 are already in the existing one (38%)
... run: ./run.sh --rebuild --force
```

Exit status 1, catalogue byte-identical afterwards. `--force` is how a person says they meant it.

### Installing

```sh
./linux/install-units.sh --dry-run     # what is ready, what is not, and why
./linux/install-units.sh               # copy the ready ones into ~/.config/systemd/user/
systemctl --user enable --now agent-radio-relay.service
systemctl --user enable --now agent-radio-tts.service
systemctl --user enable --now agent-radio-runtime-controller.path
```

The installer deliberately **starts nothing**. The repository's safety section forbids automated
processes from starting or stopping Agent Radio, and a script that quietly brings a relay and a
model runner up at boot is exactly that. Enable and start are printed for you to run.

**"Enabled" and "started" are two facts, and the difference is the first support question.** `enable`
wires the unit to start at your next login; `start` runs it now. `enable --now` does both in one
command. A unit can be enabled and dead (its command failed), so an install script that reports
success proves only that files were copied.

The voice server needs the model before it will start; `linux/tts-server/README.md` has the two
files, their measured hashes and the interpreter it expects. The `.path` unit watches a directory
the relay creates on first use, so start the relay once before enabling the controller trigger.

**If units must survive logout**, a user manager is stopped when the last session ends unless lingering
is on, and an admin enables it once:

```sh
loginctl enable-linger "$USER"
```

That is the single most likely "it worked yesterday" report: a service that dies at logout.

### Verifying

Every check below answers with something it had to produce — a pid that changed, an HTTP status, a
body — never with an exit code alone.

```sh
systemd-analyze --user verify linux/systemd/*.service linux/systemd/*.timer linux/systemd/*.path

# the relay: pid before, after, and its own answer
systemctl --user show -p MainPID --value agent-radio-relay.service
systemctl --user restart agent-radio-relay.service
systemctl --user show -p MainPID --value agent-radio-relay.service   # must differ
curl -s 127.0.0.1:4211/health | jq -r '.catalog'                      # a number, not an error

# the voice: 200 = up, 000 = nothing listening (the installer probes this same path)
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8091/health

tests/tests-systemd-units.cjs    # contract: no root paths, no auto-start, marker discipline
tests/tests-tts-server.cjs       # the voice server itself, end to end
node tests/tests-runtime-controller.cjs   # the killswitch: drain, sweep, terminal state, verb
```

**Verify from a fresh clone, not from the tree you edited.** A working tree that passes locally is
not the pushed artifact: a manifest regenerated after staging pushed a commit that was one step
behind, passed locally, and failed on a fresh clone — caught only because a rebase refused, then
confirmed by cloning the pushed tip and running the suite there.
