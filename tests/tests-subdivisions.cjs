'use strict';
// The country rules, tested where they decide something.
//
// These lived inside tools/build-catalog.mjs, where exercising them needed a full network build and
// the only offline check was a source-reading assertion. They now live in tools/country-rules.mjs and
// this file calls them directly.
//
// The case that produced this file: `Celtica Radio` carries region "Wales" and was filed under
// Scotland, because the haystack was `name state city tags` and the pattern's `celtic` alternation is
// unanchored — "Celtic" inside "Celtica" was enough to overrule the region field. The repository
// already writes the rule being broken, in EXCLUDED_PLACES: place names are matched on city and
// state only, never on the station's own name, which can legitimately contain any word.
//
// Offline, no network, no services.

const assert = require('node:assert/strict');
const path = require('node:path');

(async () => {
  const rules = await import(path.join('file://', __dirname, '..', 'tools', 'country-rules.mjs'));
  const { subdivisionCountry, canonicalCountry, normalizeCountryCode, SUBDIVISIONS } = rules;

  // 1. A REGION FIELD OUTRANKS THE NAME. This is the defect, and it is asserted on the exact record
  //    that was mis-filed rather than on a synthetic one.
  assert.equal(
    subdivisionCountry('United Kingdom', { name: 'Celtica Radio', state: 'Wales', city: null, tags: [] }),
    'United Kingdom',
    'a station named "Celtica Radio" with region Wales belongs to the United Kingdom — the name must not overrule the region',
  );

  // 2. ...and a genuine Scottish record still lands in Scotland, whether it says so in the region...
  assert.equal(
    subdivisionCountry('United Kingdom', { name: 'Celtic Music Radio', state: 'Glasgow' }),
    'Scotland',
    'a Glasgow region must still promote to Scotland',
  );
  assert.equal(
    subdivisionCountry('United Kingdom', { name: 'BBC Radio Scotland', state: 'Edinburgh', city: 'Edinburgh' }),
    'Scotland',
  );

  // 3. ...or has no region at all, where the name is the only evidence there is.
  assert.equal(
    subdivisionCountry('United Kingdom', { name: 'Capital FM Glasgow', state: '', city: null }),
    'Scotland',
    'with no region field the name is the fallback, or stations that only carry a name would never promote',
  );
  assert.equal(
    subdivisionCountry('United Kingdom', { name: 'Celtic Music Radio', state: '', city: null }),
    'Scotland',
    'a name-only record that genuinely names a Scottish place must still promote',
  );

  // 4. An ordinary UK record is untouched, and the parent gate holds: nothing outside United Kingdom
  //    can be promoted into a UK subdivision however Scottish its name looks.
  assert.equal(subdivisionCountry('United Kingdom', { name: 'BBC Radio 4', state: '' }), 'United Kingdom');
  assert.equal(
    subdivisionCountry('Netherlands', { name: 'Glasgow Radio Amsterdam', state: 'Glasgow' }),
    'Netherlands',
    'a subdivision may only be entered from its declared parent',
  );

  // 5. The name field must not decide anything while a region exists, whatever else it contains.
  assert.equal(
    subdivisionCountry('United Kingdom', { name: 'Edinburgh Rock Tribute from Cardiff', state: 'Wales' }),
    'United Kingdom',
    'a name full of Scottish place words cannot outvote a Welsh region',
  );

  // 5b. ...and with no region at all, a GENRE word must not decide either. `Celtic` inside `Celtica` is
  //     a substring, not a place, so the token is word-anchored rather than deleted: anchored, it is
  //     still evidence for `Celtic Music Radio` in case 3, which deletion would lose (measured: 45/46).
  assert.equal(
    subdivisionCountry('United Kingdom', { name: 'Celtica Radio', state: '', city: null }),
    'United Kingdom',
    'a name-only record must not be promoted by a genre word appearing inside a longer word',
  );

  // 5c. A tag is an editorial label about the music, never a claim about where the transmitter is, so
  //     the fallback haystack is the name alone. Measured over the 2,080-record set: zero records change
  //     (46 before and after), because every null-region promotion is carried by the name.
  assert.equal(
    subdivisionCountry('United Kingdom', { name: 'Unknown Radio', state: '', city: null, tags: ['celtic', 'scottish folk'] }),
    'United Kingdom',
    'a tag may not promote a record that its name does not place',
  );

  // 6. Country names and codes: one spelling, one case.
  assert.equal(canonicalCountry('The United Kingdom Of Great Britain And Northern Ireland'), 'United Kingdom');
  assert.equal(canonicalCountry('The Netherlands'), 'Netherlands');
  assert.equal(canonicalCountry('Scotland'), 'Scotland', 'a canonicalisation must be idempotent');
  assert.equal(normalizeCountryCode('gb'), 'GB');
  assert.equal(normalizeCountryCode(' Scottish '), 'SCOTTISH');
  assert.equal(normalizeCountryCode(null), null);
  assert.equal(normalizeCountryCode(''), null);

  assert.ok(SUBDIVISIONS.length >= 1 && SUBDIVISIONS[0].parent === 'United Kingdom', 'Scotland is declared as a subdivision of the United Kingdom');

  console.log('PASS region outranks name (Celtica Radio, region Wales -> United Kingdom)');
  console.log('PASS name is the fallback only when no region is present');
  console.log('PASS subdivision entered only from its declared parent');
  console.log('PASS country names canonicalise, codes normalise to one case');
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
