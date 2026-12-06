#!/usr/bin/env python3
"""probe-silence.py — measure whether stations actually make sound.

An HTTP probe is not enough. Broadcastify answers 200 audio/mpeg with a correct icy-name and serves
digital silence; a CJK state broadcaster answers 200 and streams nothing decodable; and a healthy
station can read silent for the first few seconds while it buffers. The only question that matters for
a catalogue is "does audio come out of this", so this decodes with ffmpeg and reports peaks.

Usage:
  python3 tools/probe-silence.py --catalogue catalog.json                  # test everything (slow)
  python3 tools/probe-silence.py --catalogue catalog.json --since before.json
  python3 tools/probe-silence.py --catalogue catalog.json --ids ids.txt --json out.json

  --since FILE   only test records whose stream_url is NOT in FILE (the additions from a merge)
  --ids FILE     only test these ids, one per line
  --limit N      stop after N
  --seconds N    audio to decode per station (default 8; 14 is worth it for slow starters)
  --workers N    concurrent ffmpeg processes (default 8)
  --floor DB     peak at or below this is silent (default -55)
  --json FILE    write the findings as JSON

Exit code is 0 whatever the findings: this is a report, and removing stations is a decision a person
makes with it. Read the JSON, then edit the catalogue.
"""
import argparse
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')


def load(path):
    data = json.load(open(path))
    return data if isinstance(data, list) else data.get('stations', [])


def measure(rec, seconds):
    url = rec.get('stream_url') or rec.get('streamUrl')
    if not url:
        return {'id': rec.get('id'), 'verdict': 'dead', 'why': 'no url', 'peak': None, 'mean': None,
                'name': rec.get('name'), 'country': rec.get('country')}
    try:
        p = subprocess.run(
            ['ffmpeg', '-hide_banner', '-nostdin', '-user_agent', UA, '-t', str(seconds), '-i', url,
             '-af', 'volumedetect', '-f', 'null', '-'],
            capture_output=True, text=True, errors='replace', timeout=seconds + 40)
    except subprocess.TimeoutExpired:
        return {'id': rec.get('id'), 'verdict': 'dead', 'why': 'timeout', 'peak': None, 'mean': None,
                'name': rec.get('name'), 'country': rec.get('country')}
    err = p.stderr or ''
    peak = mean = None
    for line in err.splitlines():
        if 'max_volume:' in line:
            peak = float(line.split('max_volume:')[1].split('dB')[0].strip())
        elif 'mean_volume:' in line:
            mean = float(line.split('mean_volume:')[1].split('dB')[0].strip())
    base = {'id': rec.get('id'), 'peak': peak, 'mean': mean,
            'name': rec.get('name'), 'country': rec.get('country')}
    if peak is None:
        why = 'no audio decoded'
        for probe in ('Invalid data', 'Server returned 4', 'Server returned 5', 'Connection refused',
                      'timed out', 'Protocol not found'):
            if probe in err:
                why = probe
                break
        return {**base, 'verdict': 'dead', 'why': why}
    if peak <= FLOOR:
        return {**base, 'verdict': 'silent', 'why': f'peak {peak} dB at or below {FLOOR} dB'}
    return {**base, 'verdict': 'ok', 'why': ''}


ap = argparse.ArgumentParser()
ap.add_argument('--catalogue', required=True)
ap.add_argument('--since')
ap.add_argument('--ids')
ap.add_argument('--limit', type=int)
ap.add_argument('--seconds', type=int, default=8)
ap.add_argument('--workers', type=int, default=8)
ap.add_argument('--floor', type=float, default=-55.0)
ap.add_argument('--json')
args = ap.parse_args()

FLOOR = args.floor

records = load(args.catalogue)
if args.since:
    seen = {(r.get('stream_url') or r.get('streamUrl') or '').rstrip('/').lower() for r in load(args.since)}
    records = [r for r in records if (r.get('stream_url') or r.get('streamUrl') or '').rstrip('/').lower() not in seen]
if args.ids:
    want = {line.strip() for line in open(args.ids) if line.strip()}
    records = [r for r in records if r.get('id') in want]
if args.limit:
    records = records[:args.limit]

print(f'probing {len(records)} stations · {args.seconds}s each · floor {FLOOR} dB', flush=True)
with ThreadPoolExecutor(max_workers=args.workers) as ex:
    results = list(ex.map(lambda r: measure(r, args.seconds), records))

ok = [r for r in results if r['verdict'] == 'ok']
silent = [r for r in results if r['verdict'] == 'silent']
dead = [r for r in results if r['verdict'] == 'dead']
print(f'ok {len(ok)} · silent {len(silent)} · dead {len(dead)}')
for r in silent + dead:
    peak = f"{r['peak']} dB" if r['peak'] is not None else 'no audio'
    print(f"  {(r['country'] or '?')[:18]:18} {(r['name'] or r['id'])[:34]:34} {peak:>10}  {r['why']}")
if args.json:
    json.dump({'ok': ok, 'silent': silent, 'dead': dead}, open(args.json, 'w'), indent=1)
    print(f'wrote {args.json}')
