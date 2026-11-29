#!/usr/bin/env python3
"""Agent Radio voice server — NeuTTS-2E backend.

The second implementation of the voice-server contract the Kokoro server defined, so a host can
swap engines without touching the controller, the units or the probe. The contract is small on
purpose and identical here:

  GET  /health              -> 200 {"status":"ok","model","voices","rtf_last"}
  POST /synthesize          -> 200 audio/wav, complete utterance
  GET  /synthesize?text=... -> same
  X-Agent-Radio-Chunks / -Audio-Seconds / -RTF / -Voice   on every synthesis

Differences from the Kokoro server, all engine-level and none of them protocol:

  * voices are NeuTTS-2E's four fixed speakers (emily, paul, sophie, steven)
  * an `emotion` argument exists (neutral, happy, sad, angry, disgusted, fearful, surprised)
  * the backbone is NeuTTS-2E Q8_0 GGUF (Qwen3-based, 236M parameters) run through llama.cpp, with
    the NeuCodec decoder from the Hub — measured at RTF 0.85 on CPU, faster than realtime

PROVISIONING, and this is the part that is not solved by code: `neuphonic/neutts-2e` is a GATED
Hugging Face repository. With an accepted gate and a token the files resolve; without one the CDN
answers 403 and the model cannot be fetched. The GGUF quantisations are gated *manually* — they
require a human to request access on the repo page — while the torch weights resolve for an account
that has accepted the base repo's conditions. That asymmetry is why this file consumes the torch
directory rather than a GGUF: it is the variant a script can actually provision today.

Nothing here downloads silently. If the directory is missing, the process says which files are
absent and exits non-zero BEFORE binding a port — a server that starts and then answers 500 looks
like a network fault to whoever is listening, which is the failure mode this shape exists to avoid.

Usage:
  agent-radio-neutts-server                  run on 127.0.0.1:8092
  agent-radio-neutts-server --check          resolve + load, print, exit
  agent-radio-neutts-server --port 8093      spare port, for a comparison run
"""
from __future__ import annotations

import argparse
import errno
import io
import json
import os
import re
import sys
import threading
import time
import traceback
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HOST = "127.0.0.1"                       # loopback only; HOST is not configurable
DEFAULT_PORT = 8092                       # 8091 belongs to the Kokoro server
DEFAULT_VOICE = "emily"
DEFAULT_EMOTION = "neutral"
SPEAKERS = ("emily", "paul", "sophie", "steven")
EMOTIONS = ("neutral", "happy", "sad", "angry", "disgusted", "fearful", "surprised")
MAX_TEXT_CHARS = 2000
MAX_BODY_BYTES = 8192
WARMUP_TEXT = "Agent Radio is on the air."
SAMPLE_RATE = 24000                       # NeuTTS-2E emits 24 kHz


INDEX_HTML = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Agent Radio voice server</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.5 system-ui, sans-serif; margin: 2rem auto; max-width: 40rem; padding: 0 1rem; }
  h1 { font-size: 1.1rem; margin: 0 0 .25rem; }
  p.sub { margin: 0 0 1.25rem; opacity: .65; font-size: .9rem; }
  textarea { width: 100%; min-height: 5rem; font: inherit; padding: .6rem; box-sizing: border-box; }
  .row { display: flex; gap: .5rem; margin: .75rem 0; flex-wrap: wrap; align-items: center; }
  button { font: inherit; padding: .45rem 1rem; cursor: pointer; }
  code { font-size: .85rem; opacity: .8; }
  #status { min-height: 1.5rem; font-size: .9rem; opacity: .8; }
  audio { width: 100%; margin-top: .5rem; }
  .err { color: #c0392b; }
</style></head><body>
<h1>Agent Radio — voice server</h1>
<p class="sub">POST /synthesize returns a complete WAV. Nothing here streams.</p>
<textarea id="text">Agent Radio is on the air on Linux.</textarea>
<div class="row">
  <label>voice <select id="voice"></select></label>
  <label>emotion <select id="emotion"></select></label>
  <button id="go">Speak</button>
</div>
<div id="status"></div>
<audio id="player" controls></audio>
<p class="sub"><code>GET /health</code> &middot; <code>POST /synthesize</code></p>
<script>
const $ = (id) => document.getElementById(id);
let health = null;
(async () => {
  health = await (await fetch('/health')).json();
  for (const v of health.voices) $('voice').add(new Option(v, v));
  for (const e of health.emotions) $('emotion').add(new Option(e, e));
  $('status').textContent = 'model ' + health.model + ' · rtf last ' +
    (health.rtf_last === null ? '—' : health.rtf_last.toFixed(2));
})();
$('go').onclick = async () => {
  $('go').disabled = true; $('status').className = '';
  $('status').textContent = 'synthesising…';
  const started = performance.now();
  try {
    const res = await fetch('/synthesize', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({text: $('text').value, voice: $('voice').value, emotion: $('emotion').value}),
    });
    if (!res.ok) throw new Error((await res.json()).error || res.status);
    const secs = res.headers.get('X-Agent-Radio-Audio-Seconds');
    const rtf = res.headers.get('X-Agent-Radio-RTF');
    $('player').src = URL.createObjectURL(await res.blob());
    $('player').play();
    $('status').textContent = `${secs}s of audio in ${((performance.now()-started)/1000).toFixed(2)}s · rtf ${rtf}`;
  } catch (err) {
    $('status').className = 'err'; $('status').textContent = 'failed: ' + err.message;
  } finally { $('go').disabled = false; }
};
</script></body></html>"""

ALLOW_ORIGIN = os.environ.get("AGENT_RADIO_NEUTTS_ALLOW_ORIGIN", "*")
EXPOSED = ("X-Agent-Radio-Chunks, X-Agent-Radio-Audio-Seconds, "
           "X-Agent-Radio-RTF, X-Agent-Radio-Voice")

# ONE canonical shape, aliases accepted. The Mac's layer says `speakers`/`persona`/`tone`; this server
# answers `voices`/`emotion`. Renaming the vocabulary is cheap; renaming it in a way that breaks a
# caller is how two dialects start, so the wire keeps one shape and the request side tolerates both
# spellings. Nothing here changes the response.
# `persona` is WHO is speaking, so it belongs with voice; `tone` is how, so it belongs with emotion.
VOICE_ALIASES = ("voice", "speaker")   # `persona` is a style key ("classicfm"), not a speaker
EMOTION_ALIASES = ("emotion", "tone")

# The page sends `tone` as free text produced by the language model ("friendly and engaging"),
# while the engine takes one of seven enumerated emotions. An alias alone therefore converts a
# working call into a 400: measured, `tone: "friendly and engaging"` -> unknown_emotion, and the
# same text with `emotion: "neutral"` -> 200 and 6.28 s of audio. The contract field is free text,
# so the server maps it rather than rejecting it, and says which emotion it chose.
RTF_WINDOW = 5   # how many recent syntheses /health summarises alongside rtf_last
LOCK_WAIT_SECONDS = 120  # how long a request waits for a busy engine before answering 503


class EngineBusy(RuntimeError):
    """Raised when the engine is still busy after LOCK_WAIT_SECONDS."""

_TONE_WORDS = (
    ("happy", ("happy", "upbeat", "cheerful", "bright", "fun", "energetic", "excited", "warm", "friendly", "engaging", "playful")),
    ("sad", ("sad", "sombre", "somber", "melancholy", "wistful", "mournful", "gentle", "tender", "soft")),
    ("angry", ("angry", "harsh", "aggressive", "furious", "intense", "driving", "brutal")),
    ("disgusted", ("disgusted", "sleazy", "grimy", "nasty", "sordid")),
    ("fearful", ("fearful", "scared", "anxious", "tense", "eerie", "unsettling", "dark", "haunting")),
    ("surprised", ("surprised", "shocked", "startling", "sudden", "unexpected", "wild")),
)


def resolve_emotion(raw: str) -> str:
    """Map a free-text tone onto the engine's enumerated emotions; unknown text is neutral."""
    value = (raw or "").strip().lower()
    if value in EMOTIONS:
        return value
    for emotion, words in _TONE_WORDS:
        if any(w in value for w in words):
            return emotion
    return DEFAULT_EMOTION

EMOTION_RE = re.compile(r"^[a-z]+$")


def log(line: str) -> None:
    sys.stderr.write(f"[agent-radio-neutts] {line}\n")
    sys.stderr.flush()


def model_dir_from_env(env=None) -> str:
    env = env if env is not None else os.environ
    explicit = env.get("AGENT_RADIO_NEUTTS_DIR")
    if explicit:
        return os.path.abspath(explicit)
    return os.path.join(os.path.expanduser("~"), "models", "neutts-2e-gguf")


def resolve_model_dir(directory: str) -> dict:
    """Resolve the one supported backbone: NeuTTS-2E Q8_0 GGUF.

    Q8 is the only variant this server provisions. BF16 torch and Q4_0 were measured and retired by
    operator decision: the torch release costs 79 s to load and runs at RTF 2.58, and Q4 is within
    noise of Q8 at a smaller size but a lower-quality quantisation. Keeping one path means the
    refusal message can name exactly one file to fetch, instead of describing a matrix.

    `AGENT_RADIO_NEUTTS_GGUF` overrides the search; otherwise the directory is scanned for a
    `*q8*.gguf`, which is what the documented fetch produces.
    """
    explicit = os.environ.get("AGENT_RADIO_NEUTTS_GGUF")
    if explicit:
        if os.path.isfile(explicit):
            return {"dir": os.path.dirname(os.path.abspath(explicit)), "present": True,
                    "missing": [], "backbone": os.path.abspath(explicit), "format": "gguf"}
        return {"dir": directory, "present": False, "missing": [explicit], "backbone": None,
                "format": "gguf"}

    candidates = []
    if os.path.isdir(directory):
        candidates = sorted(os.path.join(directory, n) for n in os.listdir(directory)
                            if n.lower().endswith(".gguf") and "q8" in n.lower())
    if candidates:
        return {"dir": directory, "present": True, "missing": [], "backbone": candidates[0],
                "format": "gguf"}
    return {"dir": directory, "present": False, "missing": ["neutts-2e-Q8_0.gguf"],
            "backbone": None, "format": "gguf"}


class Engine:
    """NeuTTS-2E, loaded once. Called from the server loop, serialized by a lock.

    The library's real signature, read from the installed package rather than the model card:

        NeuTTS2E(backbone_repo='neuphonic/neutts-2e', backbone_device='cpu',
                 codec_repo='neuphonic/neucodec', codec_device='cpu', seed=None)
        infer(text, speaker='emily', emotion='neutral', temperature=1.0, top_k=50) -> np.ndarray

    `backbone_repo` accepts a local directory, which is how this server runs without the network:
    the weights are resolved once by the provisioning step and then loaded from disk. The codec
    (neucodec) is fetched from the Hub unless a local copy exists.
    """

    def __init__(self, paths: dict, voice: str, emotion: str, codec_dir: str | None = None):
        from neutts import NeuTTS2E          # imported late so --help works without the package
        self.voice = voice
        self.emotion = emotion
        self.paths = paths
        self.rtf_last = None
        self.rtf_recent = []          # rolling window; rtf_last alone is one sample and can mislead
        self.lock = threading.Lock()
        self.tts = NeuTTS2E(
            backbone_repo=paths.get("backbone") or paths["dir"],
            backbone_device=os.environ.get("AGENT_RADIO_NEUTTS_DEVICE", "cpu"),
            codec_repo=codec_dir or os.environ.get("AGENT_RADIO_NEUCODEC_REPO", "neuphonic/neucodec"),
            codec_device=os.environ.get("AGENT_RADIO_NEUCODEC_DEVICE", "cpu"),
        )
        log(f"loaded NeuTTS2E backbone={paths.get('backbone') or paths['dir']} format={paths.get('format', 'torch')} "
            f"device={os.environ.get('AGENT_RADIO_NEUTTS_DEVICE', 'cpu')}")

    def available_voices(self):
        return list(SPEAKERS)

    def synthesize(self, text: str, voice: str, emotion: str):
        started = time.time()
        # A hung inference must not wedge the server. With a plain `with self.lock` one stuck
        # generation blocks every later request forever, while /health - which takes no lock -
        # keeps answering ok. Measured: a 180 s client timeout with health still green.
        if not self.lock.acquire(timeout=LOCK_WAIT_SECONDS):
            raise EngineBusy(
                f"engine busy for more than {LOCK_WAIT_SECONDS}s; another synthesis is still running")
        try:
            audio = self.tts.infer(text, speaker=voice or self.voice, emotion=emotion or self.emotion)
        finally:
            self.lock.release()
        import numpy as np
        samples = np.asarray(audio, dtype="float32").reshape(-1)
        seconds = len(samples) / SAMPLE_RATE
        rtf = (time.time() - started) / seconds if seconds > 0 else None
        self.rtf_last = rtf
        # rtf_last is ONE sample. A cold start or a contended box produces a headline number that
        # says nothing about the steady state: measured here, five consecutive warm runs sat at
        # 0.762-0.819 while a single sample taken while another model was loading read 5.992.
        # Publish the window alongside it so a caller has something it can act on.
        if rtf is not None:
            self.rtf_recent = (self.rtf_recent + [rtf])[-RTF_WINDOW:]
        return samples, SAMPLE_RATE, seconds, rtf

    def warm(self):
        """Pay the first-call cost so rtf_last on /health is a real number, not null."""
        self.synthesize(WARMUP_TEXT, self.voice, self.emotion)

    def rtf_p50(self):
        """Median of the recent window — the number a caller should act on, not the last sample."""
        if not self.rtf_recent:
            return None
        ordered = sorted(self.rtf_recent)
        mid = len(ordered) // 2
        if len(ordered) % 2:
            return ordered[mid]
        return (ordered[mid - 1] + ordered[mid]) / 2


def wav_bytes(samples, sample_rate: int) -> bytes:
    import numpy as np
    pcm = np.clip(samples, -1.0, 1.0)
    pcm = (pcm * 32767.0).astype("<i2").tobytes()
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(pcm)
    return buffer.getvalue()


def make_handler(state: dict):
    class Handler(BaseHTTPRequestHandler):
        server_version = "AgentRadioNeuTTS/1.0"
        protocol_version = "HTTP/1.1"

        def log_message(self, format, *args):     # noqa: A002 — base class names it `format`
            log("%s - %s" % (self.address_string(), format % args))

        def _cors(self) -> None:
            """Loopback only, but the caller is often a page on file:// whose origin is "null".

            Without these headers a browser refuses to read even a 200: the shipped Agent Radio page
            opens from file:// and POSTs JSON, which means a preflight, which means an OPTIONS
            handler that answers 2xx. The bind is 127.0.0.1, so exposure is limited to this machine's
            browser; AGENT_RADIO_NEUTTS_ALLOW_ORIGIN narrows it if a caller ever needs that.
            """
            self.send_header("Access-Control-Allow-Origin", ALLOW_ORIGIN)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Expose-Headers", EXPOSED)
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Vary", "Origin")

        def do_OPTIONS(self):
            self.send_response(204)
            self._cors()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def _json(self, status: int, body: dict) -> None:
            payload = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self._cors()
            self.end_headers()
            try:
                self.wfile.write(payload)
            except ConnectionError:
                log("client disconnected while receiving a JSON reply")

        def _health_body(self) -> dict:
            engine = state.get("engine")
            return {
                "status": "ok",
                "model": os.path.basename(state["paths"].get("backbone") or state["paths"]["dir"]),
                "voices": engine.available_voices() if engine else list(SPEAKERS),
                "emotions": list(EMOTIONS),
                "rtf_last": engine.rtf_last if engine else None,
                "rtf_p50": engine.rtf_p50() if engine else None,
                "rtf_samples": len(engine.rtf_recent) if engine else 0,
                # `ok` above means "the engine is loaded", not "the engine can answer right now".
                # These two say what an operator actually needs: is a synthesis in flight, and can
                # a new request get the engine. A green /health on a wedged engine is the exact
                # failure this field exists to prevent.
                "busy": bool(engine and engine.lock.locked()),
                "lock_wait_seconds": LOCK_WAIT_SECONDS,
            }

        def do_GET(self):
            parsed = urlparse(self.path)
            if parsed.path in ("/", "/index.html"):
                body = INDEX_HTML.encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self._cors()
                self.end_headers()
                self.wfile.write(body)
                return
            if parsed.path == "/health":
                self._json(200, self._health_body())
                return
            if parsed.path == "/synthesize":
                query = parse_qs(parsed.query)
                field = lambda names, fallback: next(          # noqa: E731 — first alias present wins
                    (query[name][0] for name in names if query.get(name)), fallback)
                self._synthesize(
                    (query.get("text") or [""])[0],
                    field(VOICE_ALIASES, DEFAULT_VOICE),
                    field(EMOTION_ALIASES, DEFAULT_EMOTION),
                )
                return
            self._json(404, {"error": "not_found", "routes": ["/", "/health", "/synthesize"]})

        def do_POST(self):
            parsed = urlparse(self.path)
            if parsed.path != "/synthesize":
                self._json(404, {"error": "not_found", "routes": ["/", "/health", "/synthesize"]})
                return
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > MAX_BODY_BYTES:
                self._json(400, {"error": "bad_body", "detail": f"content-length {length}"})
                return
            try:
                body = json.loads(self.rfile.read(length).decode("utf-8"))
            except Exception:
                self._json(400, {"error": "bad_json"})
                return
            pick = lambda names, fallback: next(          # noqa: E731
                (body[name] for name in names if body.get(name)), fallback)
            self._synthesize(str(body.get("text") or ""), str(pick(VOICE_ALIASES, DEFAULT_VOICE)),
                             str(pick(EMOTION_ALIASES, DEFAULT_EMOTION)))

        def _synthesize(self, text: str, voice: str, emotion: str) -> None:
            text = (text or "").strip()
            if not text:
                self._json(400, {"error": "empty_text"})
                return
            if len(text) > MAX_TEXT_CHARS:
                self._json(413, {"error": "text_too_long", "limit": MAX_TEXT_CHARS})
                return
            if voice not in SPEAKERS:
                self._json(400, {"error": "unknown_voice", "voices": list(SPEAKERS)})
                return
            # Map, do not reject: the contract field is free-text `tone`, the engine takes an enum.
            requested_emotion = emotion
            emotion = resolve_emotion(emotion)
            if emotion != requested_emotion:
                log(f"tone {requested_emotion!r} -> emotion {emotion!r}")
            engine = state.get("engine")
            if engine is None:
                self._json(503, {"error": "engine_not_loaded"})
                return
            try:
                samples, rate, seconds, rtf = engine.synthesize(text, voice, emotion)
            except EngineBusy as err:
                log(f"refusing: {err}")
                self._json(503, {"error": "engine_busy", "detail": str(err),
                                 "retryAfterSeconds": 5})
                return
            except Exception as err:
                log("synthesis failed: " + "".join(traceback.format_exception_only(type(err), err)).strip())
                self._json(500, {"error": "synthesis_failed", "detail": str(err)[:200]})
                return
            audio = wav_bytes(samples, rate)
            try:
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(audio)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Agent-Radio-Chunks", "1")
                self.send_header("X-Agent-Radio-Audio-Seconds", f"{seconds:.3f}")
                self.send_header("X-Agent-Radio-RTF", "null" if rtf is None else f"{rtf:.3f}")
                self.send_header("X-Agent-Radio-Voice", voice)
                self._cors()
                self.end_headers()
                self.wfile.write(audio)
            except ConnectionError:
                # The client gave up while we were writing. The synthesis succeeded and the
                # audio is gone; that is a client decision, not a server fault, and it must not
                # print a traceback per abandoned request the way it did before.
                log(f"client disconnected while receiving {len(audio)} bytes of audio")
                return

    return Handler


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Agent Radio voice server (NeuTTS-2E)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--voice", default=DEFAULT_VOICE)
    parser.add_argument("--emotion", default=DEFAULT_EMOTION)
    parser.add_argument("--check", action="store_true", help="resolve and load the model, print, exit")
    parser.add_argument("--no-warmup", action="store_true")
    args = parser.parse_args(argv)

    paths = resolve_model_dir(model_dir_from_env())
    if not paths["present"]:
        log(f"no Q8 GGUF in {paths['dir']} (missing: {', '.join(paths['missing'])})")
        log("fetch it once with an account that has requested access to the gated repo:")
        log("  huggingface-cli download neuphonic/neutts-2e-q8-gguf neutts-2e-Q8_0.gguf "
            f"--local-dir {paths['dir']}")
        log("a 403 there means access has not been granted yet; the request is on the repo page.")
        return 2

    try:
        engine = Engine(paths, args.voice, args.emotion)
    except Exception as err:
        log(str(err))
        return 3

    if args.check:
        body = {"status": "ok", "model": paths.get("backbone") or paths["dir"],
                "format": paths.get("format", "torch"), "voices": engine.available_voices(),
                "emotions": list(EMOTIONS), "rtf_last": engine.rtf_last}
        print(json.dumps(body, indent=2))
        return 0

    state = {"paths": paths, "engine": engine}
    if not args.no_warmup:
        try:
            engine.warm()
        except Exception as err:
            log(f"warm-up failed: {err}")

    try:
        server = ThreadingHTTPServer((HOST, args.port), make_handler(state))
    except OSError as err:
        # A bind failure is a REFUSAL, not a fault. Today it prints a traceback and exits 1,
        # which a supervisor cannot tell from a crash — and under Restart=on-failure the unit
        # would loop forever on a condition that never clears. By this point the model is
        # loaded and the process is healthy, so nothing here should read as "the engine broke".
        if err.errno == errno.EADDRINUSE:
            log(f"refusing to start: {HOST}:{args.port} is already in use — another process holds it. "
                f"Nothing is wrong with the model ({os.path.basename(paths.get('backbone') or paths['dir'])} "
                f"loaded fine); stop the other listener or choose a different --port.")
            return 4
        if err.errno == errno.EACCES:
            log(f"refusing to start: permission denied binding {HOST}:{args.port}.")
            return 5
        log(f"refusing to start: could not bind {HOST}:{args.port} ({err.strerror or err}).")
        return 6
    log(f"listening on http://{HOST}:{args.port}  (model {paths['dir']}, voice {args.voice})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
