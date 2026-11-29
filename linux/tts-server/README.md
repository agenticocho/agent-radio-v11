# Agent Radio voice server (Linux)

`agent-radio-tts-server` is the command `agent-radio-tts.service` runs. It turns a line of
narration text into a complete WAV over loopback HTTP. The engine is **Kokoro-82M, int8 ONNX**,
run by `onnxruntime` with espeak-ng bundled through `espeakng-loader` — no PyTorch, no CUDA
wheel, no GPU anywhere in the serving path. The model is ONNX precisely so this stays boring.

## Measured, on this box (2026-11-29)

| | |
| --- | --- |
| model | `kokoro-v1.0.int8.onnx` — 92,361,271 B, sha256 `6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb` |
| voices | `voices-v1.0.bin` — 28,214,398 B, sha256 `bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d` |
| runtime | `onnxruntime` + `espeakng-loader` (bundled espeak data: no system espeak needed) |
| load | ~0.31 s |
| RTF | 0.24 ± 0.01 across five texts, worst 0.249 — same at six and twelve cores |

The RTF figure is per utterance and includes fixed per-call overhead, so a one-second
utterance reads higher than a long one (0.28–0.31 measured on `"KEXP Seattle"`). `/health`'s
`rtf_last` is the same number for the last utterance the server produced; an operator compares
it against 0.30 without re-running a benchmark.

## Not a streaming server

`create_stream()` in this engine does not stream. Measured: exactly one chunk on 17, 64 and
218-character texts, `first_chunk == total` every time. It is a whole-utterance API that yields
once. `/synthesize` therefore returns only when the entire utterance exists, the response body
is that whole utterance, and `X-Agent-Radio-Chunks` is always `1`. Nothing here promises a
sub-second start on a long paragraph, because the engine cannot keep that promise.

## Getting the model

Both files belong in one directory. The server resolves exactly one path:

```
$AGENT_RADIO_TTS_MODEL_DIR            # if set
~/.local/share/agent-radio/tts        # the documented default
```

and looks for `kokoro-v1.0.int8.onnx` and `voices-v1.0.bin` inside it. If either is absent the
process **exits non-zero before binding a port**, printing both paths it looked for — a server
that starts and then answers 500 reads like a network fault, which is the failure this exists to
remove.

Upstream (Apache-2.0 weights, MIT runtime):

```sh
mkdir -p ~/.local/share/agent-radio/tts
cd ~/.local/share/agent-radio/tts
curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.int8.onnx
curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
sha256sum kokoro-v1.0.int8.onnx voices-v1.0.bin   # compare with the table above
```

The hashes are of the files measured here. A different export is a different engine: if yours
differ, the RTF number does not carry over and should be re-measured rather than quoted.

## The interpreter

`onnxruntime` and `kokoro_onnx` are per-user, never system-wide. The wrapper
`agent-radio-tts-server` resolves the interpreter, in this order, and uses the first that can
`import kokoro_onnx, onnxruntime`:

1. `$AGENT_RADIO_TTS_PYTHON`
2. `$HOME/.venv-kokoro/bin/python3`
3. `python3` on `PATH`

If none works it exits 3 naming each candidate and the reason. To create one:

```sh
python3 -m venv ~/.venv-kokoro
~/.venv-kokoro/bin/pip install kokoro-onnx onnxruntime     # no torch, no CUDA
```

## Running it by hand

```sh
./linux/tts-server/agent-radio-tts-server --check      # resolve + load, print, exit
./linux/tts-server/agent-radio-tts-server --port 8091  # serve on 127.0.0.1
curl -s 127.0.0.1:8091/health
curl -s -o /tmp/x.wav '127.0.0.1:8091/synthesize?text=KEXP%20Seattle'
```

| route | |
| --- | --- |
| `GET /health` | `{"status","model","voices","rtf_last"}` — what is actually loaded, and the last real-time factor |
| `POST /synthesize` | `{"text","voice","lang","speed"}` → `audio/wav`, the whole utterance |
| `GET /synthesize` | same, from query parameters |

Bind is `127.0.0.1` and is not configurable: the loopback address is the authorization boundary.
Text is capped at 2000 characters (the engine's context is 510 phonemes per batch and the
server splits on punctuation); bodies at 8192 bytes.

## Pronunciation check

`check-pronunciation.py` proves a narrower thing than it looks like it proves: that six strings
which stress a phonemizer come back as audio of the expected **length**. It cannot prove they
sound right — nobody has listened to them.

```sh
python3 linux/tts-server/check-pronunciation.py --out /tmp/wavs
```

It writes `acdc.wav`, `year.wav`, `feat.wav`, `kexp.wav`, `cyrillic.wav`, `bengali.wav`, plus
`report.json` and `report.md`, and exits non-zero if any string produced near-zero audio or a
duration outside a factor of two of `0.30 + 0.22 × syllables`.

## The unit

`linux/systemd/agent-radio-tts.service` starts this on request. It pins six of the twelve cores
(`CPUAffinity=0-5`) so the relay and the refresh job keep the other six; that is a reservation,
not a speed-up — RTF was measured the same at six and twelve. Install it with
`linux/install-units.sh`, then `systemctl --user start agent-radio-tts.service` yourself: nothing
in this repository enables or starts a service on its own.

The relay is untouched: no route on the relay proxies to this port yet. A page served by the
relay would need a same-origin `/tts/` route there, which is a separate change.
