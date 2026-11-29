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

## Voice servers

Two implementations of the same contract, so an engine can be swapped without touching the
controller, the units or the probe:

| file | engine | port | needs |
| --- | --- | --- | --- |
| `linux/tts-server/agent-radio-tts-server.py` | Kokoro (int8 ONNX) | 8091 | `kokoro-onnx`, model + voices in `~/.local/share/agent-radio/tts` |
| `linux/tts-server/agent-radio-neutts-server.py` | NeuTTS-2E (Qwen3 backbone + NeuCodec) | 8092 | `neutts[llama,onnx]`, weights in `~/models/neutts-2e-torch` |

Both answer `GET /health → {status,model,voices,rtf_last}` and `POST /synthesize → audio/wav` with
`X-Agent-Radio-*` headers, bind loopback only, and refuse to start when their model is absent
rather than binding a port and answering 500.

**Measured on this box, CPU only**, same sentence, same voice, through the contract:

| backbone | load | RTF (HTTP) | note |
| --- | --- | --- | --- |
| torch BF16 (`model.safetensors`) | 79.3 s | **2.58** | 451 MB, 2.6x slower than realtime |
| **GGUF Q8_0** | **11.4 s** | **0.85** | 347 MB, faster than realtime — the one to run |
| GGUF Q4_0 | 11.3 s | 0.80–0.93 | 287 MB, within noise of Q8 and 60 MB smaller |

The GGUF path is 3x faster than torch at a seventh of the load time, and both quantisations keep up
with speech; Q4 and Q8 are within noise of each other, so the choice between them is size against
quality rather than speed. The server prefers a `.gguf` in the model directory (Q8 over Q4, for the
quality step) and falls back to the torch directory only when there is none;
`AGENT_RADIO_NEUTTS_GGUF` overrides both.

**A measurement note, because the first pass got this wrong.** Q4 was first measured at RTF 2.8–3.5
and read as "smaller is not faster". That run overlapped the torch server's teardown, so it was
measuring two models competing for the same cores. Re-run alone it is 0.80–0.93. A benchmark taken
while another engine is shutting down is a benchmark of the shutdown.

**Provisioning is the open question, not the code.** `neuphonic/neutts-2e` is gated on the Hub. With
an accepted gate the torch weights resolve (verified: 451 MB `model.safetensors` + 23 MB tokenizer,
HTTP 200); the **GGUF quantisations are gated manually** and answer `403 — not in the authorized
list` until someone requests access on the repo page. So NeuTTS is reproducible for an account that
has accepted the gate, and not reproducible for an unattended fresh clone. Kokoro fetches from
plain GitHub release URLs. Mirroring the weights behind a plain URL is the way to get both.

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
