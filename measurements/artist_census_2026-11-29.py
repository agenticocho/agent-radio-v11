#!/usr/bin/env python3
"""Artist-population census against the RUNNING v11.2 relay on this box.

The question this answers (Jarvis, 2026-11-29T17:39:27Z): "how many of your
1,320 report an artist?"  Method must match his: GET /radio/now-playing for
every registered station, count responses whose `artist` is non-null.

Design notes:
  * Station list comes from the RELAY (/catalog.json), not from the file on
    disk: REGISTRY is what serves /radio/now-playing, and probe/merge steps
    can change it.  A census over the file measures the file.
  * Resumable: one JSONL row per station, keyed by id; a re-run skips ids
    already recorded, so a timeout costs the remainder, not the run.
  * Concurrency 4 against the relay's own metadata cap of 8, so a live
    listener on this box keeps headroom.  Read-only: GET only.
  * Prints quoted counts, never estimates.
"""
import pathlib
import json
import os
import sys
import threading
import time
import urllib.parse
import urllib.request
from collections import Counter

RELAY = "http://127.0.0.1:4211"
OUT = str(pathlib.Path(__file__).resolve().parent / "artist_census_2026-11-29.jsonl")
WORKERS = 4
PER_REQ_TIMEOUT = 20.0

lock = threading.Lock()


def get_json(path, timeout=15.0):
    with urllib.request.urlopen(RELAY + path, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def load_done():
    done = {}
    if os.path.exists(OUT):
        with open(OUT) as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                done[row["id"]] = row
    return done


def worker(ids, done, fh, counter):
    for sid in ids:
        if sid in done:
            continue
        t0 = time.time()
        row = {"id": sid}
        try:
            body = get_json("/radio/now-playing?stationId=" + urllib.parse.quote(sid),
                            timeout=PER_REQ_TIMEOUT)
            row["status"] = "ok" if body.get("ok", True) else "not-ok"
            row["artist"] = body.get("artist")
            row["title"] = body.get("title")
            row["parser"] = body.get("parser")
            row["isMusic"] = body.get("isMusic")
            row["error"] = body.get("error")
        except Exception as e:  # noqa: BLE001 - recorded, not swallowed
            row["status"] = "exc"
            row["error"] = f"{type(e).__name__}: {e}"
            row["artist"] = None
        row["ms"] = int((time.time() - t0) * 1000)
        with lock:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
            fh.flush()
            counter[0] += 1


def main():
    stations = get_json("/catalog.json", timeout=30)
    if isinstance(stations, dict):
        stations = stations.get("stations") or stations.get("records") or []
    ids = [s["id"] for s in stations]
    print(f"relay {RELAY}  registry_stations {len(ids)}")

    done = load_done()
    print(f"already_recorded {len(done)}")
    todo = [i for i in ids if i not in done]
    print(f"todo {len(todo)}")

    counter = [0]
    started = time.time()
    with open(OUT, "a") as fh:
        chunk = (len(todo) + WORKERS - 1) // WORKERS if todo else 1
        threads = []
        for w in range(WORKERS):
            part = todo[w * chunk:(w + 1) * chunk]
            if not part:
                continue
            t = threading.Thread(target=worker, args=(part, done, fh, counter), daemon=True)
            t.start()
            threads.append(t)
        last = 0
        while any(t.is_alive() for t in threads):
            time.sleep(15)
            if counter[0] // 100 != last // 100:
                last = counter[0]
                el = time.time() - started
                print(f"progress {counter[0]}/{len(todo)}  elapsed_s {el:.0f}  rate_st_per_s {counter[0]/el if el else 0:.2f}")
        for t in threads:
            t.join()

    rows = list(load_done().values())
    with_artist = sum(1 for r in rows if r.get("artist"))
    print(f"measured {len(rows)} of {len(ids)}")
    print(f"with_artist {with_artist}")
    print(f"null_artist {len(rows) - with_artist}")
    if rows:
        print(f"pct_with_artist {100.0 * with_artist / len(rows):.1f}")
    print("status " + json.dumps(dict(sorted(Counter(r.get('status') for r in rows).items()))))
    print("parser " + json.dumps(dict(sorted(Counter(str(r.get('parser')) for r in rows).items()))))
    print(f"elapsed_s {time.time() - started:.0f}")
    print(f"out {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
