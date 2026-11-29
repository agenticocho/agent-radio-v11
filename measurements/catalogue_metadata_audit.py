#!/usr/bin/env python3
"""Catalogue-level audit of the running v11.2 projected catalogue.

Reads the SAME file the relay loaded (path printed by /health), prints:
  - record count
  - metadata_support distribution (what deriveMetadata keys on)
  - derived strategy distribution (reimplementation of deriveMetadata, relay lines 447-464)
  - stream_type / codec distribution for the hls->none branch
No network. Prints one labelled line per number so a reader can quote it.
"""
import pathlib
import collections
import json
import sys

CATALOG = str(pathlib.Path(__file__).resolve().parents[1] / "app" / "agent-radio-stations-v11.2-projected.json")


def derive(rec):
    """Line-for-line port of deriveMetadata() in agent-radio-relay-v11.2.js:447-464."""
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


def main(path=CATALOG):
    with open(path) as fh:
        data = json.load(fh)
    recs = data if isinstance(data, list) else (data.get("stations") or data.get("records") or [])
    print(f"file {path}")
    print(f"records {len(recs)}")
    ms = collections.Counter()
    strat = collections.Counter()
    probe_keys = collections.Counter()
    for r in recs:
        ms[(r.get("metadata_support") or "").strip().lower() or "<empty>"] += 1
        strat[derive(r)] += 1
        for k in r:
            if "probe" in k.lower():
                probe_keys[k] += 1
    print("metadata_support " + json.dumps(dict(sorted(ms.items())), sort_keys=True))
    print("derived_strategy " + json.dumps(dict(sorted(strat.items())), sort_keys=True))
    print("probe_field_keys " + json.dumps(dict(sorted(probe_keys.items())), sort_keys=True))
    if recs:
        print("first_record_keys " + json.dumps(sorted(recs[0].keys())))
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
