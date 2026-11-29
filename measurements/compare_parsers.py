#!/usr/bin/env python3
"""Compare the two parser functions a peer pasted against THIS box's relay source.

Why a script and not an eyeball: a pasted block is a claim, and comparing it
requires byte-level comparison, not a visual diff across two windows.  We pull
the fenced blocks out of the peer's letter (never retyped) and the function
spans out of our own file (delimited by the next top-level `function`), then
report per-function: identical / first differing line number / lengths.

Usage: compare_parsers.py <peer-letter.md> <our-relay.js>
"""
import re
import sys


def fenced_blocks(text, startswith):
    out = {}
    for m in re.finditer(r"```[a-zA-Z]*\n(.*?)```", text, re.S):
        body = m.group(1)
        for name in startswith:
            if body.lstrip().startswith(name):
                out[name] = body
    return out


def spans(src, names):
    lines = src.splitlines()
    starts = []
    for name in names:
        pat = "function " + name + "("
        for i, ln in enumerate(lines):
            if ln.startswith(pat):
                starts.append((name, i))
                break
    starts.sort(key=lambda t: t[1])
    out = {}
    for idx, (name, i) in enumerate(starts):
        limit = starts[idx + 1][1] if idx + 1 < len(starts) else len(lines)
        end = None
        for j in range(i + 1, limit):
            if lines[j] == "}":          # the function's own top-level terminator
                end = j + 1
                break
        if end is None:
            end = limit
        out[name] = "\n".join(lines[i:end]).rstrip() + "\n"
    return out


def main(letter_path, relay_path):
    letter = open(letter_path, encoding="utf-8").read()
    relay = open(relay_path, encoding="utf-8").read()
    names = ["parseShowPrefixed", "parseStandard"]
    pasted = fenced_blocks(letter, ["function " + n for n in names])
    ours = spans(relay, names)
    for name in names:
        pk = "function " + name
        print(f"=== {name}: pasted_present={pk in pasted} ours_present={name in ours}")
        if pk not in pasted or name not in ours:
            continue
        a, b = pasted[pk], ours[name]
        if "".join(a.split()) == "".join(b.split()):
            print(f"  verdict WHITESPACE-IDENTICAL  pasted_chars={len(a)}  ours_chars={len(b)}  pasted_lines={a.count(chr(10))} ours_lines={b.count(chr(10))}")
        elif a != b:
            al, bl = a.splitlines(), b.splitlines()
            diff = [i for i in range(min(len(al), len(bl))) if al[i] != bl[i]]
            first = diff[0] if diff else min(len(al), len(bl))
            print(f"  verdict DIFFERS  pasted_lines={len(al)} ours_lines={len(bl)}  first_diff_line={first + 1}")
            if first < len(al):
                print("  pasted: " + al[first])
            if first < len(bl):
                print("  ours  : " + bl[first])
        else:
            print("  verdict IDENTICAL-BYTES")
    # where do these live in our file?
    for i, ln in enumerate(relay.splitlines(), 1):
        if ln.startswith("function parseShowPrefixed(") or ln.startswith("function parseStandard("):
            print(f"line {i}: {ln}")
        if "SHOW_PREFIX_RE" in ln and "=" in ln:
            print(f"line {i}: {ln}")
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
