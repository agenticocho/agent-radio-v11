#!/usr/bin/env python3
"""Bucket the census error strings into three named classes and print the totals.

Exists so the ice-fetch / empty-metadata / catalogue-disabled split is a READ
number rather than a subtraction done in someone's head. Classes:
  fetched_nothing   error == 'metadata-unavailable'   (buildResponse:887)
  fetch_failed      error startswith 'icy-fetch-failed'
  catalogue_none    error == 'metadata-disabled'      (strategy none at the catalogue)
  extracted         error is null
"""
import json
import sys
from collections import Counter


def main(path):
    c = Counter()
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            e = row.get("error")
            if not e:
                c["extracted"] += 1
            elif e == "metadata-unavailable":
                c["fetched_nothing"] += 1
            elif e == "metadata-disabled":
                c["catalogue_none"] += 1
            elif e.startswith("icy-fetch-failed"):
                c["fetch_failed"] += 1
            else:
                c["other:" + e] += 1
    for k in ("extracted", "fetched_nothing", "fetch_failed", "catalogue_none"):
        print(f"{k} {c[k]}")
    for k in sorted(c):
        if k.startswith("other:"):
            print(f"{k} {c[k]}")
    print(f"total {sum(c.values())}")
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
