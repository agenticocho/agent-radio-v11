#!/usr/bin/env python3
"""Summarise the artist census, joined to the catalogue's metadata strategy.

Categories are disjoint and total:
  with_artist        artist non-null
  null_with_title    a payload arrived, no artist could be split out
  null_no_payload    nothing arrived (title also null)

The join matters because the relay reuses ONE error string for two different
conditions: `metadata-unavailable` is set by buildResponse (relay:887) when a
fetch produced nothing, AND by getNowPlaying (relay:1095) when the catalogue
declared strategy 'none'. Reading that string as "catalogue-disabled" would
put a catalogue decision and a dead stream in one bucket.

Usage: summarise_census.py <census.jsonl> [catalogue.json]
"""
import pathlib
import json
import sys
from collections import Counter, defaultdict

CATALOG = str(pathlib.Path(__file__).resolve().parents[1] / "app" / "agent-radio-stations-v11.2-projected.json")


def derive(rec):
    """Port of deriveMetadata() in agent-radio-relay-v11.2.js:447-464."""
    codec = (rec.get("codec") or "").upper()
    st = (rec.get("stream_type") or "").lower()
    ms = (rec.get("metadata_support") or "").lower()
    if ms == "none":
        return "none"
    if ms == "json" and rec.get("metadata_endpoint"):
        return "json"
    if ms == "orb" and rec.get("metadata_endpoint"):
        return "orb"
    if st == "hls" or codec == "HLS":
        return "none"
    return "icy"


def main(path, catalog_path=CATALOG):
    rows = []
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    with open(catalog_path) as fh:
        cat = json.load(fh)
    recs = cat if isinstance(cat, list) else (cat.get("stations") or cat.get("records") or [])
    strat = {r["id"]: derive(r) for r in recs}

    n = len(rows)
    with_artist = [r for r in rows if r.get("artist")]
    null_title = [r for r in rows if not r.get("artist") and r.get("title")]
    null_none = [r for r in rows if not r.get("artist") and not r.get("title")]
    print(f"rows {n}")
    print(f"with_artist {len(with_artist)}")
    print(f"null_with_title {len(null_title)}")
    print(f"null_no_payload {len(null_none)}")
    if n:
        print(f"pct_with_artist {100.0 * len(with_artist) / n:.1f}")
    arrived = len(with_artist) + len(null_title)
    print(f"payload_arrived {arrived}")
    if arrived:
        print(f"pct_of_arrived_with_artist {100.0 * len(with_artist) / arrived:.1f}")

    print("status " + json.dumps(dict(sorted(Counter(r.get("status") for r in rows).items()))))
    full = Counter((r.get("error") or "<none>") for r in rows)
    print("error_strings " + json.dumps(dict(sorted(full.items())), sort_keys=True))

    # strategy x outcome
    tab = defaultdict(Counter)
    for r in rows:
        s = strat.get(r["id"], "<not-in-catalogue>")
        if r.get("artist"):
            out = "with_artist"
        elif r.get("title"):
            out = "null_with_title"
        else:
            out = "null_no_payload"
        tab[s][out] += 1
    for s in sorted(tab):
        c = tab[s]
        tot = sum(c.values())
        print(f"strategy[{s}] total {tot} " + json.dumps(dict(sorted(c.items()))))

    none_ids = [r["id"] for r in recs if derive(r) == "none"]
    print(f"catalogue_strategy_none_count {len(none_ids)} ids {none_ids}")
    none_seen = [i for i in none_ids if any(r["id"] == i for r in rows)]
    print(f"strategy_none_measured {len(none_seen)} {none_seen}")

    print("--- null_with_title samples (up to 12)")
    for r in null_title[:12]:
        print("  " + json.dumps({k: r.get(k) for k in ("id", "title")}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
