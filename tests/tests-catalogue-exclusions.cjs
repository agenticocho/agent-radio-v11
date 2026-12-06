'use strict';
// Excluded-country guard: the shipped catalogue must not carry stations from a country this
// repository has decided not to carry.
//
// Why this exists as well as the rule in the builder: `tools/build-catalog.mjs` refuses these
// records at fetch time, but the page's STATIONS array is written by more than one path (the
// builder, the curatorial script, and hand edits during a merge). The removal was done once by
// hand, on the artifact, and a rebuild would have restored it. This asserts the rule at the place
// that actually ships, so any path that reintroduces a record fails here instead of going unnoticed.
//
// Offline. No network, no services.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

// Kept in step with tools/build-catalog.mjs by hand — the builder is an ES module with top-level
// await, so it cannot be required here. Same three signals it uses, because records arrive with the
// country blank and a code-only filter would miss them.
const EXCLUDED_CODES = new Set(['il']);
const EXCLUDED_NAMES = [/^israel$/i, /^state of israel$/i, /^ישראל$/];
const EXCLUDED_PLACES =
  /^(tel[- ]?aviv|jerusalem|haifa|beersheba|be'er sheva|eilat|netanya|ashdod|herzliya|ra'anana|petah tikva|holon|rishon le|rehovot|kfar saba|hadera|modi'in)/i;

function exclusionReason(r) {
  const code = String(r.country_code || r.countryCode || '').trim().toLowerCase();
  if (EXCLUDED_CODES.has(code)) return `country code ${code}`;
  const name = String(r.country || '').trim();
  if (EXCLUDED_NAMES.some((re) => re.test(name))) return `country "${name}"`;
  for (const place of [r.region, r.city]) {
    const v = String(place || '').trim();
    if (v && EXCLUDED_PLACES.test(v)) return `place "${v}"`;
  }
  return null;
}

function report(records) {
  return records
    .map((r) => ({ r, why: exclusionReason(r) }))
    .filter((x) => x.why)
    .map((x) => `  ${x.r.id}  ${x.r.name}  (${x.why})`);
}

let checked = 0;
let files = 0;

function check(label, records) {
  const bad = report(records);
  assert.equal(
    bad.length,
    0,
    `${label} carries ${bad.length} excluded station(s):\n${bad.join('\n')}`,
  );
  checked += records.length;
  files += 1;
  console.log(`PASS ${label}: ${records.length} stations, none excluded`);
}

// 1. The page the hosted site serves.
const page = fs.readFileSync(path.join(root, 'docs/index.html'), 'utf8');
const m = page.match(/let STATIONS = (\[.*?\]);\n/s);
assert.ok(m, 'docs/index.html: could not find the inlined STATIONS array');
const stations = JSON.parse(m[1]);
assert.ok(stations.length > 1000, `STATIONS looks truncated: ${stations.length} records`);
check('docs/index.html', stations);

// 2. Any catalogue file in the tree (build artifacts; often absent).
for (const rel of ['catalog.json', 'app/agent-radio-stations.json']) {
  const p = path.join(root, rel);
  if (!fs.existsSync(p)) {
    console.log(`SKIP ${rel}: not present in this tree`);
    continue;
  }
  const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
  check(rel, Array.isArray(parsed) ? parsed : parsed.stations || []);
}

console.log(`PASS ${checked} records across ${files} file(s) checked against the exclusion rule`);
