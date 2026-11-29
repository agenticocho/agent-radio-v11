#!/usr/bin/env python3
"""Pronunciation check: does each string come back as audio of the expected length?

WHAT THIS ESTABLISHES, AND WHAT IT DOES NOT. It synthesises a fixed set of strings
through the running server, saves one WAV per string, and compares each duration
with a rough syllables-based expectation. That proves a phonemizer produced audio
of about the right length. It cannot prove the audio *sounds* right: nobody here
has listened to it, and a correct duration is not a correct pronunciation. The
distinction is the point — the card that added this measured real-time factor and
phonemised strings, so length is the only property that can be checked mechanically.

The failure this is built to catch is silence: a phonemizer that drops a string it
cannot handle returns a tiny buffer, and a near-zero duration for a multi-word
string is the signature of exactly that.

Expectation. Each string is reduced to a rough syllable count (numbers spelled out,
initialisms counted letter by letter, vowel groups for Latin words, a character
heuristic for non-Latin scripts), then expected_seconds = 0.30 + 0.22 * syllables.
The 0.30 is per-utterance overhead (silence trimming, model framing), which is why
a four-syllable string is expected near 1.2 s rather than 0.9 s. A row passes when
its duration is within a factor of two of that expectation — deliberately wide,
because this is a rough model of speech and not a pronunciation oracle.

Usage:
  python3 check-pronunciation.py                       # server on 127.0.0.1:8091
  python3 check-pronunciation.py --base-url http://127.0.0.1:8091 --out /tmp/wavs
Exit status: 0 if every primary row produced audio in band, 1 otherwise.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.request
import wave

# The five strings the card names. The default language is the server's own
# default, because that is what a narration slot would get today.
PRIMARY = [
    ("acdc", "AC/DC", "en-us"),
    ("year", "1979", "en-us"),
    ("feat", "feat. Lizzo", "en-us"),
    ("kexp", "KEXP Seattle", "en-us"),
    ("cyrillic", "Радио дача", "en-us"),
    ("bengali", "বাংলাদেশ বেতার ঢাকা", "en-us"),
]

# Not part of the pass/fail set: the same two names in their own espeak language.
# Reported so the operator can see whether the default is the limitation.
EXTRA = [
    ("cyrillic_ru", "Радио дача", "ru"),
    ("bengali_bn", "বাংলাদেশ বেতার ঢাকা", "bn"),
]

UNITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
         "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen",
         "eighteen", "nineteen"]
TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]


def number_words(n: int) -> str:
    # Years are spoken as pairs, not as hundreds: 1979 is "nineteen seventy-nine" (6 syllables),
    # not "one thousand nine hundred seventy-nine" (10). The estimator is rough, but a number that
    # is wrong by nearly a factor of two would make the band meaningless for the year strings.
    if 1100 <= n <= 1999 and n % 100 != 0:
        return UNITS[n // 100] + " " + number_words(n % 100)
    if n < 20:
        return UNITS[n]
    if n < 100:
        return TENS[n // 10] + ("" if n % 10 == 0 else " " + UNITS[n % 10])
    if n < 1000:
        return UNITS[n // 100] + " hundred" + ("" if n % 100 == 0 else " " + number_words(n % 100))
    if n < 1_000_000:
        return number_words(n // 1000) + " thousand" + ("" if n % 1000 == 0 else " " + number_words(n % 1000))
    return str(n)


def expand_numbers(text: str) -> str:
    return re.sub(r"\d+", lambda m: " " + number_words(int(m.group(0))) + " ", text)


def latin_syllables(word: str) -> int:
    word = word.lower()
    groups = re.findall(r"[aeiouy]+", word)
    count = len(groups)
    if word.endswith("e") and count > 1 and not word.endswith(("le", "ee")):
        count -= 1
    return max(1, count)


def estimate_syllables(text: str) -> int:
    text = expand_numbers(text)
    total = 0
    for token in re.split(r"[\s,.!?]+", text):
        token = token.strip()
        if not token:
            continue
        # Initialisms written with separators or in capitals: AC/DC, KEXP, 1979 handled above.
        letters = re.findall(r"[A-Za-z]", token)
        if letters and token.isupper() and len(letters) >= 2:
            total += len(letters)
            continue
        if "/" in token:
            total += sum(estimate_syllables(part) for part in token.split("/") if part)
            continue
        # Non-Latin scripts: a character-count heuristic. Rough on purpose — the band is a
        # factor of two, and this exists to catch silence, not to grade pronunciation.
        non_latin = [ch for ch in token if ord(ch) > 127 and not ch.isspace()]
        if non_latin and len(non_latin) > len(letters):
            total += max(1, round(len(non_latin) / 2.6))
            continue
        total += latin_syllables(token)
    return max(1, total)


def expected_seconds(syllables: int) -> float:
    return 0.30 + 0.22 * syllables


def wav_duration(path: str) -> float:
    with wave.open(path, "rb") as wav:
        return wav.getnframes() / float(wav.getframerate())


def synthesize(base_url: str, text: str, lang: str, voice: str, timeout: float):
    payload = json.dumps({"text": text, "lang": lang, "voice": voice}).encode()
    request = urllib.request.Request(base_url.rstrip("/") + "/synthesize", data=payload,
                                     headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read(), dict(response.headers)


def run_row(key: str, text: str, lang: str, voice: str, base_url: str, out_dir: str, timeout: float):
    path = os.path.join(out_dir, f"{key}.wav")
    try:
        payload, headers = synthesize(base_url, text, lang, voice, timeout)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return {"key": key, "text": text, "lang": lang, "verdict": "FAIL", "why": f"request failed: {exc}"}
    with open(path, "wb") as handle:
        handle.write(payload)
    declared = float(headers.get("X-Agent-Radio-Audio-Seconds") or 0.0)
    seconds = wav_duration(path)
    syllables = estimate_syllables(text)
    expected = expected_seconds(syllables)
    ratio = seconds / expected if expected else math.inf

    if seconds < 0.10:
        verdict, why = "FAIL", "near-zero audio: the signature of a string the phonemizer dropped"
    elif not 0.5 <= ratio <= 2.0:
        verdict, why = "FAIL", f"duration {seconds:.3f}s is {ratio:.2f}x the rough expectation"
    else:
        verdict, why = "PASS", ""

    return {
        "key": key, "text": text, "lang": lang, "file": path, "bytes": len(payload),
        "seconds": round(seconds, 3), "declared_seconds": declared,
        "syllables": syllables, "expected_seconds": round(expected, 3),
        "ratio": round(ratio, 3), "chunks": headers.get("X-Agent-Radio-Chunks"),
        "verdict": verdict, "why": why,
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="duration check for the narration strings that hit a phonemizer")
    parser.add_argument("--base-url", default="http://127.0.0.1:8091")
    parser.add_argument("--voice", default="af_heart")
    parser.add_argument("--out", default="tts-pronunciation-check")
    parser.add_argument("--timeout", type=float, default=120.0)
    args = parser.parse_args(argv)

    os.makedirs(args.out, exist_ok=True)
    started = time.time()
    primary = [run_row(k, t, l, args.voice, args.base_url, args.out, args.timeout) for k, t, l in PRIMARY]
    extra = [run_row(k, t, l, args.voice, args.base_url, args.out, args.timeout) for k, t, l in EXTRA]

    width = max(len(row["text"]) for row in primary + extra) + 2
    print(f"{'string'.ljust(width)}{'lang':7}{'audio_s':>8}{'syll':>6}{'expected':>10}{'ratio':>7}  verdict")
    for row in primary + extra:
        label = ("  " if row in extra else "") + row["text"]
        print(f"{label.ljust(width)}{row['lang']:<7}{row.get('seconds', 0):>8.3f}{row.get('syllables', 0):>6}"
              f"{row.get('expected_seconds', 0):>10.3f}{row.get('ratio', 0):>7.2f}  {row['verdict']}"
              + (f"  — {row['why']}" if row.get("why") else ""))

    failed = [row for row in primary if row["verdict"] != "PASS"]
    report = {
        "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(started)),
        "base_url": args.base_url,
        "voice": args.voice,
        "method": "duration vs rough syllables-based expectation (0.30 + 0.22 * syllables), "
                  "pass inside a factor of two; near-zero is a drop",
        "establishes": "audio of the expected length was produced",
        "does_not_establish": "that the words sound right — not listened to",
        "primary": primary,
        "extra": extra,
        "failed": [row["key"] for row in failed],
    }
    with open(os.path.join(args.out, "report.json"), "w", encoding="utf-8") as handle:
        json.dump(report, handle, ensure_ascii=False, indent=2)

    with open(os.path.join(args.out, "report.md"), "w", encoding="utf-8") as handle:
        handle.write("# Pronunciation check — duration only\n\n")
        handle.write(f"Generated {report['generated']} against {args.base_url}, voice `{args.voice}`.\n\n")
        handle.write("| string | lang | audio s | syllables | expected s | ratio | verdict |\n")
        handle.write("| --- | --- | --- | --- | --- | --- | --- |\n")
        for row in primary + extra:
            handle.write(f"| {row['text']} | {row['lang']} | {row.get('seconds', 0):.3f} | {row.get('syllables', 0)} | "
                         f"{row.get('expected_seconds', 0):.3f} | {row.get('ratio', 0):.2f} | {row['verdict']} |\n")
        handle.write("\nThis establishes **audio of the expected length**, not correct pronunciation: "
                     "nobody listened to the output.\n")

    print(f"\n{len(primary) - len(failed)}/{len(primary)} primary strings in band; wavs and report in {args.out}")
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
