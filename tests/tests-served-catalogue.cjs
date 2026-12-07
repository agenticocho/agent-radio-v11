'use strict';
// The catalogue the relay LOADS must be the catalogue the repository CARRIES.
//
// There are two files and only one of them is tracked:
//
//   catalog.json                                  tracked, admission-checked, the source of truth
//   app/agent-radio-stations-v11.2-projected.json  gitignored build artefact, and the one the relay
//                                                 prefers (CATALOG_FILE, relay:397)
//
// Everything that ever went wrong here went wrong in the gap between them, and every time the report
// said the tree was fine, because it was:
//
//   - the relay served 1,320 records while the tracked file held 1,408 (a build behind)
//   - the relay served 1,408 with four Israeli stations while the tracked file had 1,408 clean
//     (the exclusion was real in the source and undone on the served path)
//   - the relay served a catalogue whose genre taxonomy predated a rebuild
//   - the app served 55 religious records while the tracked catalogue said 0
//
// Each was fixed by copying a file. None of them was fixed by anything that CHECKS. This is that
// check: where the artefact exists, it must agree with the tracked file on the properties anyone
// would notice — the same streams, the same count, no excluded category, no unplayable protocol.
//
// It SKIPS when the artefact is absent, because a fresh clone has none and the relay builds one. An
// absent artefact is a legitimate state; a stale one is not.
//
// Offline. No network, no services.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const TRACKED = path.join(root, 'catalog.json');
const SERVED = path.join(root, 'app', 'agent-radio-stations-v11.2-projected.json');
const HLS = [/\.m3u8(\?|#|$)/i, /\.ts(\?|#|$)/i];

(async () => {
  const { streamKey } = await import(path.join('file://', __dirname, '..', 'tools', 'stream-key.mjs'));

  if (!fs.existsSync(TRACKED)) {
    console.log('SKIP catalog.json: not present in this tree');
    return;
  }
  const tracked = JSON.parse(fs.readFileSync(TRACKED, 'utf8'));
  const trackedRecords = Array.isArray(tracked) ? tracked : tracked.stations || [];
  assert.ok(trackedRecords.length > 1000, `catalog.json looks truncated: ${trackedRecords.length} records`);

  if (!fs.existsSync(SERVED)) {
    console.log('SKIP app/agent-radio-stations-v11.2-projected.json: absent (a fresh clone builds one)');
    return;
  }
  const served = JSON.parse(fs.readFileSync(SERVED, 'utf8'));
  const servedRecords = Array.isArray(served) ? served : served.stations || [];

  const url = (r) => r.stream_url || r.streamUrl || '';
  const keyOf = (rows) => new Set(rows.map((r) => streamKey(url(r))).filter(Boolean));

  // 1. Same count, and same streams — a count-only comparison passes when one record is swapped for
  //    another, which is exactly what a curated pull does.
  assert.equal(
    servedRecords.length,
    trackedRecords.length,
    `the served catalogue carries ${servedRecords.length} records and the tracked one ${trackedRecords.length} — regenerate the artefact from catalog.json`,
  );
  const trackedKeys = keyOf(trackedRecords);
  const servedKeys = keyOf(servedRecords);
  const missing = [...trackedKeys].filter((k) => !servedKeys.has(k));
  const extra = [...servedKeys].filter((k) => !trackedKeys.has(k));
  assert.deepEqual(
    { missingInServed: missing.slice(0, 5), extraInServed: extra.slice(0, 5) },
    { missingInServed: [], extraInServed: [] },
    `the served catalogue is not the same set of streams as the tracked one: ${missing.length} missing, ${extra.length} extra (first five of each shown)`,
  );

  // 2. The polices that live in the builder must be visible on the served path too. A rule that only
  //    runs at build time is not a rule until someone rebuilds, and nobody rebuilds an artefact.
  const religious = servedRecords.filter((r) =>
    /religio/i.test(`${JSON.stringify(r.taxonomy || {})} ${r.genreGenre || ''} ${r.genre || ''} ${(r.tags || []).join(' ')}`),
  );
  assert.equal(
    religious.length,
    0,
    `the served catalogue carries ${religious.length} religious record(s), which the builder refuses — the artefact predates the policy`,
  );
  const hls = servedRecords.filter((r) => String(r.stream_type || r.streamType || '').toLowerCase() === 'hls' || HLS.some((re) => re.test(String(url(r)))));
  assert.equal(hls.length, 0, `the served catalogue carries ${hls.length} HLS/segment record(s), which the builder refuses`);

  // 3. Print what was compared, not just that it passed. "2,069 records, fine" is how a stale
  //    artefact survived four separate investigations.
  console.log(
    `PASS served artefact matches catalog.json: ${servedRecords.length} records · ${servedKeys.size} distinct streams · 0 religious · 0 HLS`,
  );
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
