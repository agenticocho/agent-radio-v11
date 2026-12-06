'use strict';
// Excluded-country guard: the shipped catalogue must not carry stations from a country this
// repository has decided not to carry.
//
// Why this test exists rather than a note in the builder: `tools/build-catalog.mjs` refuses these
// records, but the page's STATIONS array and each catalogue file are written by more than one path
// (the builder, the curatorial script, and hand edits during a merge). The removal was done once by
// hand, on the artifact, and would have been undone by the next build. This asserts the rule at the
// places that actually ship, so any path that reintroduces a record fails here.
//
// ONE SOURCE FOR THE RULE. The three lists are PARSED OUT OF tools/build-catalog.mjs and evaluated,
// rather than copied: a copied list drifts the first time someone edits one and forgets the other,
// and a test that checks its own copy of a rule certifies nothing. The builder is an ES module with
// top-level await so it cannot be required, which is why this extracts the literals instead.
//
// Offline. No network, no services.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const builderPath = path.join(root, 'tools/build-catalog.mjs');
const builder = fs.readFileSync(builderPath, 'utf8');

// Pull `const NAME = <literal>;` out of the builder and evaluate just that literal.
//
// A bracket/quote scanner is the obvious implementation and it is WRONG here: the lists contain
// regex literals such as /^be'er sheva$/i, whose apostrophe opens a string as far as a naive
// scanner is concerned, and it then reads past the end of the declaration. These literals contain
// no semicolon, so a non-greedy match to the first ";" at the end of a line is both simpler and
// correct -- and the assertion below refuses a capture that swallowed a second declaration.
function extractLiteral(name) {
  const re = new RegExp(`const ${name} = ([\\s\\S]*?);\\n`);
  const m = builder.match(re);
  assert.ok(m, `tools/build-catalog.mjs no longer defines ${name} — the rule moved or was renamed; update this test rather than deleting the assertion`);
  assert.ok(!/\\n\\s*(?:const|let|var)\\s/.test(m[1]), `extracting ${name} ran past its declaration`);
  return new Function(`return (${m[1]});`)();
}

const EXCLUDED_CODES = extractLiteral('EXCLUDED_COUNTRY_CODES');
const EXCLUDED_NAMES = extractLiteral('EXCLUDED_COUNTRY_NAMES');
const EXCLUDED_PLACES = extractLiteral('EXCLUDED_PLACES');
assert.ok(EXCLUDED_CODES instanceof Set && EXCLUDED_CODES.size > 0, 'EXCLUDED_COUNTRY_CODES did not evaluate to a non-empty Set');
assert.ok(Array.isArray(EXCLUDED_NAMES) && EXCLUDED_NAMES.length > 0, 'EXCLUDED_COUNTRY_NAMES did not evaluate to a non-empty array');
assert.ok(Array.isArray(EXCLUDED_PLACES) && EXCLUDED_PLACES.length > 0, 'EXCLUDED_PLACES did not evaluate to a non-empty array');

// Mirrors exclusionReason() in the builder: country code, then country name, then place — and a
// place is matched on city/state only, never on the station's own name.
function offending(records) {
  return records.filter((r) => {
    const code = String(r.country_code || r.countryCode || '').trim().toUpperCase();
    if (EXCLUDED_CODES.has(code)) return true;
    const name = String(r.country || '').trim();
    if (EXCLUDED_NAMES.some((re) => re.test(name))) return true;
    return [r.state, r.region, r.city].some((v) => EXCLUDED_PLACES.some((re) => re.test(String(v || '').trim())));
  });
}

// The checker must be able to fail, or everything below is decoration.
assert.equal(offending([{ id: 'a', country: 'Israel' }]).length, 1, 'a record whose country is an excluded name must be caught');
assert.equal(offending([{ id: 'b', country_code: 'il' }]).length, 1, 'a record whose country code is excluded must be caught');
assert.equal(offending([{ id: 'c', country: 'Netherlands', city: 'Hilversum' }]).length, 0, 'an ordinary record must not be caught');

let checked = 0;
let sources = 0;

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
sources += 1;
console.log(`PASS docs/index.html: ${stations.length} stations, none from an excluded country`);

// 2. Catalogue files in the tree, if present (they are build artifacts and often absent).
//
// app/agent-radio-stations-v11.2-projected.json is FIRST in this list for a reason: the relay
// prefers it over every other name (`CATALOG_FILE` at app/agent-radio-relay-v11.2.js:397), so a
// stale copy of it decides what the running server actually sends while every other file in the
// tree looks correct. That is how 1,412 records with four IL stations came to be served from a tree
// whose catalog.json had 1,408 and none.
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
  const records = Array.isArray(parsed) ? parsed : parsed.stations || [];
  assert.ok(records.length > 1000, `${rel} looks truncated: ${records.length} records`);
  const bad = offending(records);
  assert.equal(
    bad.length,
    0,
    `${rel} carries ${bad.length} excluded-country station(s):\n` +
      bad.map((s) => `  ${s.id}  ${s.name}`).join('\n'),
  );
  checked += records.length;
  sources += 1;
  console.log(`PASS ${rel}: ${records.length} stations, none from an excluded country`);
}

console.log(`PASS ${checked} records across ${sources} source(s), checked against ${EXCLUDED_CODES.size} excluded country code(s)`);
