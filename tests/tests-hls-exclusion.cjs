'use strict';
// HLS guard: the shipped catalogue must not carry a stream this page cannot play.
//
// Why this exists. The HLS removal of 2026-12-06 was a hand edit keyed on the URL's `.m3u8`
// extension, and it left two records behind whose stream_url is a single `.ts` SEGMENT path
// (BBC Radio 4, BBC News HD). They were invisible to both defences: the page's isHlsUrl() tests
// only for .m3u8, so they were handed to <audio> and died with no error on screen, and the removal
// script's own test could not see them either. Re-measured the same day: both answered 404, because
// a live segment number is stale by the time it is published.
//
// So the rule asserted here is the behaviour, not the field: a record is unplayable if the source
// declared HLS, or if the URL ends .m3u8 or .ts. stream_type is deliberately NOT the only key —
// it is derived from the same extension test that missed the .ts case.
//
// Offline. No network, no services.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

// DRIFT GUARD. Both tools declare HLS_URL_PATTERNS independently (they are ES modules with
// top-level await, so neither can be required here). Parse each declaration and compare BY
// BEHAVIOUR, so the day one list is edited and not the other this fails instead of passing while
// checking a rule the tools no longer apply.
function patternsOf(rel) {
  const src = fs.readFileSync(path.join(root, rel), 'utf8');
  const m = src.match(/const HLS_URL_PATTERNS = (\[[\s\S]*?\]);\n/);
  assert.ok(m, `${rel} no longer defines HLS_URL_PATTERNS — the rule moved; update this test rather than deleting the check`);
  return new Function(`return (${m[1]});`)();
}

const builderPatterns = patternsOf('tools/build-catalog.mjs');
const mergePatterns = patternsOf('tools/merge-catalogue-floor.mjs');

const PROBES = [
  ['https://x.example/live/master.m3u8', true],
  ['https://x.example/live/index.m3u8?a=1', true],
  ['https://x.example/live/index.m3u8#t=3', true],
  ['http://x.example/pool/live/a.isml/a-audio=128000-278789672.ts', true],
  ['https://x.example/x=4/b=5070016/464647692.ts?token=1', true],
  ['https://x.example/stream.mp3', false],
  ['https://x.example/stream', false],
  ['https://x.example/m3u8-notes.json', false],
  ['https://x.example/ts', false],
];
for (const [label, patterns] of [['tools/build-catalog.mjs', builderPatterns], ['tools/merge-catalogue-floor.mjs', mergePatterns]]) {
  for (const [url, want] of PROBES) {
    const got = patterns.some((re) => re.test(url));
    assert.equal(got, want, `${label}: HLS_URL_PATTERNS ${got ? 'matches' : 'misses'} ${url}, expected ${want ? 'a match' : 'no match'}`);
  }
  console.log(`PASS ${label}: HLS_URL_PATTERNS agrees on all ${PROBES.length} probes`);
}

// The same behaviour, in the shape the shipped records arrive in.
function unplayableReason(r) {
  if (String(r.stream_type || '').trim().toLowerCase() === 'hls') return 'stream_type hls';
  if (String(r.playback_mode || '').trim().toLowerCase() === 'hls') return 'playback_mode hls';
  const url = String(r.stream_url || r.streamUrl || '');
  for (const re of builderPatterns) {
    const m = url.match(re);
    if (m) return `hls url (*${m[0]})`;
  }
  return null;
}

// The precedent for this whole file: a record that carries the right country and an HLS URL was
// still a record nobody could hear. Both false negatives are pinned as unit cases so the matcher
// cannot be "simplified" back to a .m3u8-only test.
assert.equal(unplayableReason({ stream_url: 'https://x/master.m3u8' }), 'hls url (*.m3u8)', 'a manifest must be refused');
assert.equal(unplayableReason({ stream_type: 'hls', stream_url: 'https://x/stream' }), 'stream_type hls', 'a declared HLS type must be refused even without the extension');
assert.equal(unplayableReason({ playback_mode: 'hls', stream_url: 'https://x/stream' }), 'playback_mode hls', 'a declared HLS playback_mode must be refused');
assert.equal(unplayableReason({ stream_url: 'http://as-hls.example/a.isml/a-audio=128000-278789672.ts' }), 'hls url (*.ts)', 'the .ts segment case that the first removal missed must be refused');
assert.equal(unplayableReason({ stream_url: 'https://x/stream.mp3' }), null, 'a plain mp3 must survive the rule');
console.log('PASS the rule refuses both HLS shapes and leaves a plain mp3 alone');

let checked = 0;
let files = 0;

function check(label, records) {
  const bad = records
    .map((r) => ({ r, why: unplayableReason(r) }))
    .filter((x) => x.why)
    .map((x) => `  ${x.r.id}  ${x.r.name}  ${x.r.stream_url}  (${x.why})`);
  assert.equal(bad.length, 0, `${label} carries ${bad.length} unplayable stream(s):\n${bad.join('\n')}`);
  checked += records.length;
  files += 1;
  console.log(`PASS ${label}: ${records.length} stations, none HLS`);
}

// 1. The page the hosted site serves.
const page = fs.readFileSync(path.join(root, 'docs/index.html'), 'utf8');
const m = page.match(/let STATIONS = (\[.*?\]);\n/s);
assert.ok(m, 'docs/index.html: could not find the inlined STATIONS array');
const stations = JSON.parse(m[1]);
assert.ok(stations.length > 1000, `STATIONS looks truncated: ${stations.length} records`);
check('docs/index.html', stations);

// 2. The catalogue files the relay may serve instead of the page's copy.
for (const rel of [
  'app/agent-radio-stations-v11.2-projected.json',
  'catalog.json',
  'app/agent-radio-stations.json',
]) {
  const p = path.join(root, rel);
  if (!fs.existsSync(p)) {
    console.log(`SKIP ${rel}: not present in this tree`);
    continue;
  }
  const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
  check(rel, Array.isArray(parsed) ? parsed : parsed.stations || []);
}

console.log(`PASS ${checked} records across ${files} file(s) carry no HLS or segment URL`);
