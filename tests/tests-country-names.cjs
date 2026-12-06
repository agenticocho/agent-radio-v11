'use strict';
// Country-name guard: one place, one name, one code.
//
// Two defects this exists to catch, both of which reached the UI:
//
//   1. The same country offered twice under different spellings — "The United Kingdom Of Great
//      Britain And Northern Ireland" (98 stations) alongside "United Kingdom" (1). The country
//      filter is built from these strings, so a listener saw the same place listed twice.
//   2. Records whose country and country code disagreed — two hand-added scanner stations carried
//      country 'Canada'/'China' with country_code 'us', which put them under the wrong code in
//      every lookup keyed on the code.
//
// Offline: reads the page the hosted site serves.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

// Kept in step with CANONICAL_COUNTRY in tools/build-catalog.mjs. Any name listed here is a
// spelling that must never appear in a shipped catalogue.
const NON_CANONICAL = {
  'The United Kingdom Of Great Britain And Northern Ireland': 'United Kingdom',
  'United Kingdom Of Great Britain And Northern Ireland': 'United Kingdom',
  'Great Britain': 'United Kingdom',
  'The Netherlands': 'Netherlands',
};

const html = fs.readFileSync(path.join(root, 'docs/index.html'), 'utf8');
const m = html.match(/let STATIONS = (\[.*?\]);\n/s);
assert.ok(m, 'docs/index.html: could not find the inlined STATIONS array');
const stations = JSON.parse(m[1]);

// 1. no non-canonical spelling
const wrong = new Map();
for (const s of stations) {
  const c = String(s.country || '').trim();
  if (NON_CANONICAL[c]) wrong.set(c, (wrong.get(c) || 0) + 1);
}
assert.deepEqual(
  [...wrong.keys()],
  [],
  'non-canonical country spelling(s) in the catalogue — rename them:\n' +
    [...wrong].map(([n, c]) => `  ${JSON.stringify(n)} (${c} stations) -> ${JSON.stringify(NON_CANONICAL[n])}`).join('\n'),
);
console.log(`PASS no non-canonical country spellings among ${stations.length} stations`);

// 2. one name per country code — EXCEPT declared subdivisions.
//
// 'gb' legitimately carries two names now: United Kingdom and Scotland. Scotland was promoted to its
// own slot because 47 stations were unfindable inside a 136-station UK entry, and the source has no
// ISO code for it, so both keep country_code 'gb' for every lookup keyed on the code. Any other code
// sharing a name, or any undeclared second name, is still a fault.
const DECLARED_SUBDIVISIONS = new Map([
  ['gb', ['United Kingdom', 'Scotland']],
]);

// 2. one name per country code
const namesByCode = new Map();
for (const s of stations) {
  const code = String(s.countryCode || s.country_code || '').trim().toLowerCase();
  const name = String(s.country || '').trim();
  if (!code || !name) continue;
  if (!namesByCode.has(code)) namesByCode.set(code, new Set());
  namesByCode.get(code).add(name);
}
const splitCodes = [...namesByCode].filter(([code, names]) => {
  const declared = DECLARED_SUBDIVISIONS.get(code);
  if (declared) return [...names].some((n) => !declared.includes(n));
  return names.size > 1;
});
assert.deepEqual(
  splitCodes.map(([code, names]) => `${code}: ${[...names].join(' | ')}`),
  [],
  'one country code carrying more than one name — the filter will list the place twice',
);
console.log(`PASS ${namesByCode.size} country codes each carry exactly one name`);

// 2b. One code, one CASE — and the check above cannot see this, because it lower-cases the code
// before grouping. Measured before this existed: the catalogue carried 287 distinct country_code
// strings for 224 real codes, so 'gb' and 'GB' were separate entries to anything grouping on the raw
// string (a country filter, a map layer, a count). A country appearing twice on the map is the same
// defect as two spellings of its name, one layer down.
const rawCodes = new Map();
for (const s of stations) {
  const raw = String(s.countryCode || s.country_code || '').trim();
  if (!raw) continue;
  const upper = raw.toUpperCase();
  if (!rawCodes.has(upper)) rawCodes.set(upper, new Set());
  rawCodes.get(upper).add(raw);
}
const caseSplit = [...rawCodes].filter(([, variants]) => variants.size > 1);
assert.deepEqual(
  caseSplit.map(([upper, variants]) => `${upper}: ${[...variants].join(' | ')}`),
  [],
  'one country code is spelled in more than one case — anything grouping on the raw string lists the country twice',
);
console.log(`PASS ${rawCodes.size} country codes each carry exactly one case`);

// 3. one code per country name
const codesByName = new Map();
for (const s of stations) {
  const code = String(s.countryCode || s.country_code || '').trim().toLowerCase();
  const name = String(s.country || '').trim();
  if (!code || !name) continue;
  if (!codesByName.has(name)) codesByName.set(name, new Set());
  codesByName.get(name).add(code);
}
const splitNames = [...codesByName].filter(([name, codes]) => {
  if ([...DECLARED_SUBDIVISIONS.values()].some((names) => names.includes(name))) return false;
  return codes.size > 1;
});
assert.deepEqual(
  splitNames.map(([name, codes]) => `${name}: ${[...codes].join(' | ')}`),
  [],
  'one country name carrying more than one code — a record disagrees with its own country',
);
console.log(`PASS ${codesByName.size} country names each carry exactly one code`);
