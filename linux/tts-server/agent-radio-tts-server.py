#!/usr/bin/env python3
"""Agent Radio voice server — Kokoro-82M int8 ONNX, one utterance at a time.

WHAT THIS IS. A loopback HTTP server that turns a line of narration text into a
complete WAV payload. The engine is Kokoro-82M exported to int8 ONNX and run
through onnxruntime, with espeak-ng bundled by espeakng-loader for phonemes.
No PyTorch, no CUDA wheel, no GPU: the serving path is deliberately boring.

WHAT THIS IS NOT: a streaming server. The engine's `create_stream()` was
measured on this box and does not stream — it yielded exactly one chunk on 17,
64 and 218-character texts, with first_chunk == total every time. It is a
whole-utterance API that yields once. So the contract here is
**synthesise-ahead**: /synthesize returns only when the whole utterance exists,
the response carries that whole utterance, and no header, route or promise in
this file offers a sub-second start on a long paragraph. The `rtf_last` field on
/health is the number that says how long "synthesise ahead" costs: it is the
last utterance's wall-seconds divided by its audio-seconds, and an operator can
compare it against 0.30 without re-running a benchmark.

ROUTES (loopback only, no authentication: 127.0.0.1 is the boundary)

  GET  /health
       -> 200 {"status","model","voices","rtf_last"}
          status   "ok" while this process is serving
          model    the model file actually loaded
          voices   the voices file actually loaded
          rtf_last last utterance's real-time factor, null before the first one
                   (the boot warm-up sets it, so null only appears if that was
                   skipped with --no-warmup)

  POST /synthesize   {"text":"...","voice":"af_heart","lang":"en-us","speed":1.0}
  GET  /synthesize?text=...&voice=...&lang=...&speed=...
       -> 200 audio/wav, the complete utterance.
          X-Agent-Radio-Chunks: 1        always 1: the engine does not stream
          X-Agent-Radio-Audio-Seconds    duration of the audio returned
          X-Agent-Radio-RTF              wall/audio for this request
          X-Agent-Radio-Voice / -Lang    what was actually used

MODEL RESOLUTION. The model directory is never guessed past one documented
default: $AGENT_RADIO_TTS_MODEL_DIR, else ~/.local/share/agent-radio/tts. Both
files are named in the error written when either is absent, and the process
exits non-zero before binding a port — a server that starts and then answers 500
looks like a network fault to the operator, which is the failure this card
exists to remove.

The relay is not touched by this file and does not yet proxy to it: a page
served by the relay would need a same-origin route on the relay, which is a
separate change (and a separate card). Nothing here assumes that route exists.

Usage:
  agent-radio-tts-server                run the server
  agent-radio-tts-server --check        resolve + load the model, print, exit
  agent-radio-tts-server --no-warmup    skip the two boot utterances
"""
from __future__ import annotations

import argparse
import io
import json
import os
import re
import signal
import sys
import threading
import time
import traceback
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

MODEL_FILE = "kokoro-v1.0.int8.onnx"
VOICES_FILE = "voices-v1.0.bin"
HOST = "127.0.0.1"                       # loopback only; HOST is not configurable
DEFAULT_PORT = 8091
DEFAULT_VOICE = "af_heart"
DEFAULT_LANG = "en-us"
MAX_TEXT_CHARS = 2000
MAX_BODY_BYTES = 8192
WARMUP_TEXT = "Agent Radio is on the air."
LANG_RE = re.compile(r"^[a-z]{2,3}(-[a-z]{2,4})?$")


def log(line: str) -> None:
    sys.stdout.write(f"agent-radio-tts-server {line}\n")
    sys.stdout.flush()


def model_dir_from_env(env=None) -> str:
    env = os.environ if env is None else env
    configured = (env.get("AGENT_RADIO_TTS_MODEL_DIR") or "").strip()
    if configured:
        return configured
    return os.path.join(os.path.expanduser("~"), ".local", "share", "agent-radio", "tts")


def resolve_model_dir(directory: str) -> dict:
    """Return {dir, model, voices} or raise FileNotFoundError naming both paths.

    Resolution is exactly one step: the environment value, else the documented
    default. Nothing searches the filesystem for a file that "looks right" — a
    model found by luck on one box cannot be reproduced on another.
    """
    model = os.path.join(directory, MODEL_FILE)
    voices = os.path.join(directory, VOICES_FILE)
    missing = [p for p in (model, voices) if not os.path.isfile(p)]
    if missing:
        raise FileNotFoundError(
            "model files not found; looked for\n"
            + "\n".join(f"  {p}" for p in (model, voices))
            + f"\nset AGENT_RADIO_TTS_MODEL_DIR (currently {directory!r}) to the directory that holds "
            + f"{MODEL_FILE} and {VOICES_FILE}"
        )
    empty = [p for p in (model, voices) if os.path.getsize(p) == 0]
    if empty:
        raise FileNotFoundError("model files are zero bytes: " + ", ".join(empty))
    return {"dir": directory, "model": model, "voices": voices}


def wav_bytes(samples, sample_rate: int) -> bytes:
    """Float32 mono -> a complete 16-bit PCM WAV. Whole utterance, one buffer."""
    pcm = bytearray()
    for value in samples:
        clipped = 1.0 if value > 1.0 else (-1.0 if value < -1.0 else float(value))
        pcm += int(clipped * 32767.0).to_bytes(2, "little", signed=True)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(sample_rate)
        out.writeframes(bytes(pcm))
    return buf.getvalue()


class Voice:
    """The loaded engine and the one number an operator compares against 0.30."""

    def __init__(self, paths: dict, voice_name: str, lang: str):
        from kokoro_onnx import Kokoro            # imported late: --check reports a clean error

        started = time.perf_counter()
        self.engine = Kokoro(paths["model"], paths["voices"])
        self.load_seconds = time.perf_counter() - started
        self.model = os.path.basename(paths["model"])
        self.voices = os.path.basename(paths["voices"])
        self.model_dir = paths["dir"]
        self.voice = voice_name
        self.lang = lang
        self.rtf_last = None
        self.utterances = 0
        self._lock = threading.Lock()            # onnxruntime session is shared; serialise calls

    def available_voices(self):
        return list(self.engine.get_voices())

    def synthesize(self, text: str, voice: str, lang: str, speed: float):
        with self._lock:
            started = time.perf_counter()
            samples, sample_rate = self.engine.create(text, voice=voice, speed=speed, lang=lang)
            wall = time.perf_counter() - started
            seconds = len(samples) / float(sample_rate)
            rtf = (wall / seconds) if seconds > 0 else None
            self.rtf_last = round(rtf, 3) if rtf is not None else None
            self.utterances += 1
            return wav_bytes(samples, sample_rate), seconds, wall, self.rtf_last, sample_rate

    def warm(self):
        """Pay graph optimisation + espeak init so rtf_last is a real number at /health."""
        self.synthesize(WARMUP_TEXT, self.voice, self.lang, 1.0)     # first call: untrusted timing
        self.synthesize(WARMUP_TEXT, self.voice, self.lang, 1.0)     # second call: the figure kept


def make_handler(state: dict):
    voice: Voice = state["voice"]
    started_at = state["started_at"]

    class Handler(BaseHTTPRequestHandler):
        server_version = "agent-radio-tts/1"
        protocol_version = "HTTP/1.1"

        def log_message(self, format, *args):     # noqa: A002 — the base class names it `format`
            log(f"{self.command} {urlparse(self.path).path} {args[0] if args else ''}".rstrip())

        # ── plumbing ─────────────────────────────────────────────────────────
        def _json(self, status: int, body: dict) -> None:
            payload = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def _health_body(self) -> dict:
            return {
                "status": "ok",
                "model": voice.model,
                "voices": voice.voices,
                "rtf_last": voice.rtf_last,
            }

        # ── routes ───────────────────────────────────────────────────────────
        def do_GET(self):
            parsed = urlparse(self.path)
            if parsed.path == "/health":
                self._json(200, self._health_body())
                return
            if parsed.path == "/synthesize":
                query = {k: v[0] for k, v in parse_qs(parsed.query).items()}
                self._synthesize(query.get("text"), query)
                return
            self._json(404, {"error": "not_found", "routes": ["/health", "/synthesize"]})

        def do_POST(self):
            parsed = urlparse(self.path)
            if parsed.path != "/synthesize":
                self._json(404, {"error": "not_found", "routes": ["/health", "/synthesize"]})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                length = 0
            if length <= 0:
                self._json(400, {"error": "empty_body"})
                return
            if length > MAX_BODY_BYTES:
                self._json(413, {"error": "body_too_large", "limit": MAX_BODY_BYTES})
                return
            try:
                body = json.loads(self.rfile.read(length).decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                self._json(400, {"error": "invalid_json"})
                return
            if not isinstance(body, dict):
                self._json(400, {"error": "invalid_json"})
                return
            self._synthesize(body.get("text"), body)

        # ── the one effect ───────────────────────────────────────────────────
        def _synthesize(self, text, options) -> None:
            if not isinstance(text, str) or not text.strip():
                self._json(400, {"error": "missing_text"})
                return
            text = text.strip()
            if len(text) > MAX_TEXT_CHARS:
                self._json(413, {"error": "text_too_long", "limit": MAX_TEXT_CHARS, "chars": len(text)})
                return

            lang = str(options.get("lang") or voice.lang)
            if not LANG_RE.match(lang):
                self._json(400, {"error": "invalid_lang"})
                return
            name = str(options.get("voice") or voice.voice)
            if name not in voice.available_voices():
                self._json(400, {"error": "unknown_voice", "voice": name})
                return
            try:
                speed = float(options.get("speed") or 1.0)
            except (TypeError, ValueError):
                self._json(400, {"error": "invalid_speed"})
                return
            if not 0.5 <= speed <= 2.0:
                self._json(400, {"error": "invalid_speed", "range": [0.5, 2.0]})
                return

            try:
                payload, seconds, wall, rtf, sample_rate = voice.synthesize(text, name, lang, speed)
            except Exception:                                  # noqa: BLE001 — log it, do not leak it
                log("synthesis_failed\n" + traceback.format_exc())
                self._json(500, {"error": "synthesis_failed"})
                return

            log(f"synthesize chars={len(text)} voice={name} lang={lang} "
                f"audio_s={seconds:.3f} wall_s={wall:.3f} rtf={rtf:.3f} sr={sample_rate}")
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            # The response carries the whole utterance: the engine yields once.
            self.send_header("X-Agent-Radio-Chunks", "1")
            self.send_header("X-Agent-Radio-Audio-Seconds", f"{seconds:.3f}")
            self.send_header("X-Agent-Radio-RTF", f"{rtf:.3f}")
            self.send_header("X-Agent-Radio-Voice", name)
            self.send_header("X-Agent-Radio-Lang", lang)
            self.end_headers()
            self.wfile.write(payload)

    return Handler, started_at


def serve(args) -> int:
    try:
        paths = resolve_model_dir(args.model_dir or model_dir_from_env())
    except FileNotFoundError as exc:
        sys.stderr.write(f"agent-radio-tts-server: cannot start: {exc}\n")
        return 2
    try:
        voice = Voice(paths, args.voice, args.lang)
    except Exception as exc:                    # noqa: BLE001 — a bad model is a start failure, not a 500
        sys.stderr.write(f"agent-radio-tts-server: cannot start: loading {paths['model']} failed: {exc}\n")
        return 2

    log(f"model={voice.model} voices={voice.voices} dir={voice.model_dir} load_s={voice.load_seconds:.3f}")
    if not args.no_warmup:
        voice.warm()
        log(f"warmup rtf_last={voice.rtf_last}")

    if args.check:
        print(json.dumps({
            "status": "ok",
            "model_dir": voice.model_dir,
            "model": voice.model,
            "voices": voice.voices,
            "voice": voice.voice,
            "lang": voice.lang,
            "load_seconds": round(voice.load_seconds, 3),
            "rtf_last": voice.rtf_last,
            "utterances": voice.utterances,
        }, indent=2))
        return 0

    handler_class, started_at = make_handler({"voice": voice, "started_at": time.time()})
    try:
        server = ThreadingHTTPServer((HOST, args.port), handler_class)
    except OSError as exc:
        sys.stderr.write(f"agent-radio-tts-server: cannot start: cannot bind {HOST}:{args.port}: {exc}\n")
        return 3
    server.daemon_threads = True                 # a stop kills in-flight audio: it is not gated

    stop = threading.Event()

    def on_signal(signum, _frame):
        log(f"signal={signum} stopping")
        stop.set()

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)

    thread = threading.Thread(target=server.serve_forever, name="http", daemon=True)
    thread.start()
    log(f"listening on {HOST}:{args.port} pid={os.getpid()} voice={voice.voice} started={int(started_at)}")
    stop.wait()
    server.shutdown()
    server.server_close()
    log("stopped")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Agent Radio voice server (Kokoro-82M int8 ONNX)")
    parser.add_argument("--port", type=int, default=int(os.environ.get("AGENT_RADIO_TTS_PORT") or DEFAULT_PORT),
                        help=f"loopback port to bind (default {DEFAULT_PORT}, or $AGENT_RADIO_TTS_PORT)")
    parser.add_argument("--model-dir", default=None,
                        help="directory holding the model and voices files "
                             "(default $AGENT_RADIO_TTS_MODEL_DIR, else ~/.local/share/agent-radio/tts)")
    parser.add_argument("--voice", default=os.environ.get("AGENT_RADIO_TTS_VOICE") or DEFAULT_VOICE)
    parser.add_argument("--lang", default=DEFAULT_LANG)
    parser.add_argument("--check", action="store_true", help="resolve and load the model, print, exit")
    parser.add_argument("--no-warmup", action="store_true", help="skip the two boot utterances")
    return serve(parser.parse_args(argv))


if __name__ == "__main__":
    sys.exit(main())
