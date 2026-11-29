#!/usr/bin/env python3
"""Narrate one station end to end: Spark-X2.6 (text) -> NeuTTS-2E (voice) -> WAV.

The two halves are already servers, so this is deliberately a thin client: it proves the seam rather
than reimplementing either engine. It exists because narration on the Mac is served by JANG, and on
Linux the equivalent seam has to be demonstrated with what is actually installed.

  LLM    http://127.0.0.1:19081/v1/chat/completions   (llama.cpp, Spark-X2.6-4B Q4_K_M)
  TTS    http://127.0.0.1:8091/synthesize             (NeuTTS-2E Q8_0)

Both are loopback-only. Nothing here starts, stops or reconfigures either of them.

Usage:
  narrate-station.py --station "Black Sabbath - War Pigs" --station-genre metal --out /tmp/x.wav
"""
from __future__ import annotations

import argparse
import json
import time
import urllib.request

LLM = "http://127.0.0.1:19081"
TTS = "http://127.0.0.1:8091"

SYSTEM = (
    "You are a late-night radio DJ on Agent Radio. Two sentences, spoken aloud, in your own voice. "
    "No markdown, no lists, no station IDs invented, no facts beyond what you are given."
)


def post(url: str, payload: dict, timeout: int) -> tuple[bytes, dict]:
    body = json.dumps(payload).encode()
    request = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read(), dict(response.headers)


def main() -> int:
    parser = argparse.ArgumentParser(description="Narrate a station with Spark-X2.6 + NeuTTS-2E")
    parser.add_argument("--station", required=True, help='e.g. "Black Sabbath - War Pigs"')
    parser.add_argument("--station-genre", default="", help="genre, used for tone")
    parser.add_argument("--voice", default="emily")
    parser.add_argument("--emotion", default="neutral")
    parser.add_argument("--out", default="narration.wav")
    parser.add_argument("--llm-base", default=LLM)
    parser.add_argument("--tts-base", default=TTS)
    args = parser.parse_args()

    prompt = f"Introduce the next track: {args.station}."
    if args.station_genre:
        prompt += f" Genre: {args.station_genre}."

    started = time.time()
    raw, _ = post(f"{args.llm_base}/v1/chat/completions", {
        "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}],
        "max_tokens": 300,
        "temperature": 0.7,
        # Spark-X2.6 reasons before it answers; without this the whole budget is spent thinking and
        # `content` comes back empty. The template accepts only "high" or "low" for reasoning_effort.
        "chat_template_kwargs": {"enable_thinking": False},
    }, timeout=180)
    completion = json.loads(raw)
    text = (completion["choices"][0]["message"].get("content") or "").strip()
    llm_seconds = time.time() - started
    if not text:
        print("the model returned no content — check enable_thinking in the request")
        return 1

    tts_started = time.time()
    audio, headers = post(f"{args.tts_base}/synthesize",
                          {"text": text, "voice": args.voice, "emotion": args.emotion}, timeout=180)
    tts_seconds = time.time() - tts_started

    with open(args.out, "wb") as handle:
        handle.write(audio)

    audio_seconds = float(headers.get("X-Agent-Radio-Audio-Seconds", "0") or 0)
    print(f"script : {text}")
    print(f"llm    : {llm_seconds:.2f}s  ({completion['usage']['completion_tokens']} tokens, "
          f"{completion.get('timings', {}).get('predicted_per_second', 0):.1f} tok/s)")
    print(f"tts    : {tts_seconds:.2f}s for {audio_seconds:.2f}s of audio "
          f"(rtf {headers.get('X-Agent-Radio-RTF')})")
    print(f"total  : {llm_seconds + tts_seconds:.2f}s wall for {audio_seconds:.2f}s of speech")
    print(f"wrote  : {args.out} ({len(audio)} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
