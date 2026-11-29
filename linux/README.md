# Agent Radio on Linux as a service

The reference deployment on the MacBook runs six launchd user units. This directory carries their
Linux counterparts, so "run it as a service" does not require inventing a shape from scratch.

This is the **run it** half of two products, not a better version of the other one. The **try it**
half is the static bundle (`node tools/build-static.mjs --zip` → `dist.zip`): unzip, double-click,
no Node, no server, no permissions. A box that double-clicks a bundle needs no unit; a box that
must stay current needs one. Neither is a fallback for the other.

```
linux/systemd/                       user units (never system-wide)
linux/install-units.sh               copies them to ~/.config/systemd/user/, starts nothing
linux/RUNTIME-CONTROLLER-CONTRACT.md  the runtime control contract: verbs, nonces, schemas, obligations
linux/runtime-controller/             the consumer the controller unit runs; its verb stops the voice
linux/tts-server/                     the voice server the tts unit runs (Kokoro-82M int8 ONNX)
tests/tests-runtime-controller.cjs    drain, sweep, terminal state, and the stop/start transitions
tests/tests-tts-server.cjs            the voice server: /health, whole-utterance synthesis, loud failure
```

## Mapping

| launchd unit (Mac) | Linux unit | state |
| --- | --- | --- |
| `com.ocho.agent-radio.relay-r13r9` | `agent-radio-relay.service` | **ready** — same command the launcher runs |
| `com.ocho.agent-radio.tts-warmup` | `agent-radio-tts-warmup.service` | shape ready, command unknown |
| `com.ocho.agent-radio.tts` | `agent-radio-tts.service` | **ready** — Kokoro-82M int8 ONNX on `127.0.0.1:8091` |
| `com.ocho.agent-radio.jang19081` | `agent-radio-jang.service` | shape ready, command unknown |
| `com.ocho.agent-radio.runtime-controller` | `agent-radio-runtime-controller.service` + `.path` | **ready** — stops/starts the tts unit and nothing else |
| `com.ocho.agentradio.refresh` | `agent-radio-refresh.service` + `agent-radio-refresh.timer` | shape ready, command unknown |
| `com.ocho.agent-dj-optiq-swap-proxy` | **none, deliberately** | belongs to a different project; Jarvis flagged the double-count himself |

"Shape ready" means the unit is installed-shaped and correct in its dependencies, but carries a
`TODO_UNRESOLVED` block naming the facts the launchd summary does not contain: the executable, the
model path, the port. `install-units.sh` skips those and prints what each one needs, so nothing is
half-installed and nothing silently points at a made-up path. Three units have left that state:
the relay, the voice server and the runtime controller (with its `.path` trigger). The voice
warm-up has not — the new server pays its own load cost at start, so what a separate warm-up job
should do here is a decision, and until it is made the unit keeps its marker.

## Three mappings that are not one-to-one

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

## Binding

The relay pins `HOST` to `127.0.0.1` in the source, so there is no `ListenStream=` to configure and
nothing to firewall off from the local network. The unit pins `AGENT_RADIO_PORT=4211` deliberately:
the default in the source is 4211 but the reference deployment runs on 18183, and a service that
silently disagrees with the documented port is a support call waiting to happen. Change it in the
unit, not in the environment, so `systemctl --user show` answers the question.

The voice server binds `127.0.0.1:8091` from inside its own source — the loopback address is the
authorization boundary and is not configurable; the unit pins `AGENT_RADIO_TTS_PORT=8091` so the
filesystem-driven controller and the unit agree on one number rather than two defaults.

`AGENT_RADIO_NO_OPEN=1` is set because a service has no terminal to open a browser in and must
never try.

## Narration

Mac narration is served by JANG. On Linux the same seam is stood up from two local servers, and
`linux/narration/narrate-station.py` proves it end to end:

| half | engine | port | notes |
| --- | --- | --- | --- |
| text | **Spark-X2.6-4B Q4_K_M** via `llama-server`, OpenAI-compatible | 19081 | the port the shipped page's bridge expects |
| voice | NeuTTS-2E Q8_0 (`agent-radio-neutts-server.py`) | 8091 | the port the shipped page's client expects |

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

### One shape on the wire, the page's four keys accepted on the way in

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

### Two engine properties worth knowing before building on them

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

### Fixed speakers, and a cloning path that is deliberately unused

**The operator's decision, confirmed to the Local Chair on 2026-11-29: fixed speakers only. No cloning layer is built, on either platform.** (It reached this tree as a relay from the peer Chair, which is why the chain is written out rather than compressed — an attributed decision is worth the extra clause.) The reasoning outlives the answer and belongs beside the code it constrains:

- **Cloning was tried and abandoned for a cause that has not changed** — none of the four cloning engines could hold an accent while changing delivery. NeuTTS-2E separates identity (a pre-encoded speech-code prefix) from delivery (one emotion token) by construction, and that separation *is* the capability this satellite uses.
- **A cloning layer buys a consent regime.** No clone of a named person ships without recorded consent; fixed speakers are synthetic by construction, so that obligation never arises. A cloning layer would convert a solved problem into a permanent compliance obligation in exchange for a feature nothing here calls.

**The artifact we build on is the same family in fixed-speaker mode.** NeuTTS-Air Q4 GGUF is the candidate because Q4 for 2E is unreachable; Air's cloning path **exists in the weights and is not exercised, tested or supported here**. Do not document it as a feature and do not quietly remove it: a later reader who finds the cloning path must find this paragraph beside it.

## Voice servers

Two implementations of the same contract, so an engine can be swapped without touching the
controller, the units or the probe:

| file | engine | port | needs |
| --- | --- | --- | --- |
| `linux/tts-server/agent-radio-tts-server.py` | Kokoro (int8 ONNX) | 8091 | `kokoro-onnx`, model + voices in `~/.local/share/agent-radio/tts` |
| `linux/tts-server/agent-radio-neutts-server.py` | NeuTTS-2E Q8_0 GGUF (llama.cpp + NeuCodec) | 8092 | `neutts[llama,onnx]`, `neutts-2e-Q8_0.gguf` in `~/models/neutts-2e-gguf` |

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

## Installing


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

The voice server needs the model before it will start; `linux/tts-server/README.md` has the two
files, their measured hashes and the interpreter it expects. The `.path` unit watches a directory
the relay creates on first use, so start the relay once before enabling the controller trigger.

## Verifying

```sh
systemd-analyze --user verify linux/systemd/*.service linux/systemd/*.timer linux/systemd/*.path
systemctl --user status agent-radio-relay.service
journalctl --user -u agent-radio-relay.service -n 20
curl -s 127.0.0.1:8091/health                  # the voice: status, model, voices, rtf_last
tests/tests-systemd-units.cjs    # contract: no root paths, no auto-start, marker discipline
tests/tests-tts-server.cjs       # the voice server itself, end to end
node tests/tests-runtime-controller.cjs   # the killswitch: drain, sweep, terminal state, verb
```

To keep user units running without a login session, an admin can enable lingering once:

```sh
loginctl enable-linger "$USER"
```
