'use strict';
// Excluded-country guard: the shipped catalogue must not carry stations from a country this
// repository has decided not to carry.
//
// Why this test exists rather than a note in the builder: `tools/build-catalog.mjs` now refuses
// these records, but the page's STATIONS array is written by more than one path (the builder, the
// curatorial script, and hand edits during a merge). The removal was done once by hand, on the
// artifact, and would have been undone by the next build. This asserts the rule at the place that
// actually ships, so any path that reintroduces a record fails here rather than going unnoticed.
//
// Offline. No network, no services.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

// Kept in step with EXCLUDED_COUNTRY_CODES in tools/build-catalog.mjs by importing nothing: the
// builder is an ES module with top-level await, so it cannot be required here. The two lists are
// deliberately identical and this test fails if the shipped data disagrees with either.
const EXCLUDED = new Set(['il']);

const COUNTRY_FIELDS = ['country', 'country_code', 'countryCode'];

function offending(records) {
  return records.filter((r) => {
    const code = String(r.country_code || r.countryCode || '').trim().toLowerCase();
    if (EXCLUDED_CODES.has(code)) return true;
    const name = String(r.country || '').trim();
    if (EXCLUDED_NAMES.some((re) => re.test(name))) return true;
    return [r.region, r.city].some((v) => EXCLUDED_PLACES.test(String(v || '').trim()));
  });
}

let checked = 0;

// 1. The page the hosted site serves.
const page = fs.readFileSync(path.join(root, 'docs/index.html'), 'utf8');
const m = page.match(/let STATIONS = (\[.*?\]);\n/s);
assert.ok(m, 'docs/index.html: could not find the inlined STATIONS array');
const stations = JSON.parse(m[1]);
assert.ok(stations.length > 1000, `STATIONS looks truncated: ${stations.length} records`);
const badPage = offending(stations);
assert.equal(
  badPage.length,
  0,
  `docs/index.html carries ${badPage.length} excluded-country station(s):\n` +
    badPage.map((s) => `  ${s.id}  ${s.name}`).join('\n'),
);
checked += stations.length;
console.log(`PASS docs/index.html: ${stations.length} stations, none from an excluded country`);

// 2. Any catalogue file in the tree, if one is present (it is a build artifact and often absent).
for (const rel of ['catalog.json', 'app/agent-radio-stations.json']) {
  const p = path.join(root, rel);
  if (!fs.existsSync(p)) {
    console.log(`SKIP ${rel}: not present in this tree`);
    continue;
  }
  const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
  const records = Array.isArray(parsed) ? parsed : parsed.stations || [];
  const bad = offending(records);
  assert.equal(
    bad.length,
    0,
    `${rel} carries ${bad.length} excluded-country station(s):\n` +
      bad.map((s) => `  ${s.id}  ${s.name}`).join('\n'),
  );
  checked += records.length;
  console.log(`PASS ${rel}: ${records.length} stations, none from an excluded country`);
}

console.log(`PASS ${checked} records checked against ${EXCLUDED.size} excluded country code(s)`);
