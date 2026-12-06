// tools/country-rules.mjs — the country rules, as a module rather than a closure inside the builder.
//
// Extracted so they can be TESTED. While they lived inside tools/build-catalog.mjs the only way to
// exercise them was a full network build, so the one failure that matters — a station's own NAME
// deciding its place — had no offline test that could fail. Nothing here does I/O.
//
// The names, the subdivision and the code normalisation all belong together because they answer one
// question: which country does this record belong to, and under which name and code. Splitting them
// across a builder and a test is how the catalogue once re-split after a rebuild.

// radio-browser carries several spellings for one country, and the UI lists countries by name, so
// "The United Kingdom Of Great Britain And Northern Ireland" and "United Kingdom" appeared as two
// entries with the same place in them. One name per country, applied at record time so no later
// import can reintroduce the split.
export const CANONICAL_COUNTRY = {
  'The United Kingdom Of Great Britain And Northern Ireland': 'United Kingdom',
  'United Kingdom Of Great Britain And Northern Ireland': 'United Kingdom',
  'Great Britain': 'United Kingdom',
  'The Netherlands': 'Netherlands',
};

// Subdivisions that get their own country slot in the UI.
//
// "United Kingdom" holds every station the source files under GB, and at ~136 stations the Scottish
// ones are unfindable inside it: the country filter offers one entry and the region field is not a
// filter. Scotland is promoted on its own numbers — measured 47 Scottish against England 23, Wales 1,
// Northern Ireland 0 — so the other nations stay inside United Kingdom until they clear the same bar.
//
// Applied at RECORD TIME, like the canonical names: a rename that lives only in the catalogue expires
// at the next import, which is exactly how the country list re-split itself once already.
//
// `country_code` is untouched by this: Scotland has no ISO code, and every lookup keyed on the code
// breaks if one is invented for it.
export const SUBDIVISIONS = [
  {
    parent: 'United Kingdom',
    country: 'Scotland',
    place: /scotland|scottish|scots|glasgow|edinburgh|aberdeen|dundee|inverness|highland|shetland|orkney|hebrides|argyll|\bceltic\b|lomond|falkirk|stirling|paisley|kilmarnock|\bayr\b|perth|fife|moray|dumfries|borders|oban|kirkcaldy|livingston/i,
  },
];

// Which country a record belongs to, given its parent country and the record's place fields.
//
// REGION FIRST, NAME ONLY AS A FALLBACK. The haystack used to be `name state city tags`, which let a
// station's own name overrule its region field: `Celtica Radio` (region "Wales") matched the pattern
// on its name alone — the regex is unanchored, so "Celtic" inside "Celtica" is enough — and was
// filed under Scotland. The repository already writes this rule forty lines above where it was
// broken, in EXCLUDED_PLACES: place names are matched on city and state only, never on the station's
// own name, which can legitimately contain any word ("Celtic Music Radio" in Glasgow is real, which
// is why the word cannot simply be dropped from the pattern).
//
// So: if the record carries a region at all, that field decides and the name is not consulted. If it
// carries none, the name is the only evidence there is, and is used — the NAME alone. A tag is an
// editorial label about the music, never a claim about where the transmitter is, and the fallback used
// to read `name` and `tags` together; dropping tags changed zero records of 2,080 (measured), because
// every null-region promotion on this set is carried by the name.
//
// `celtic` is word-anchored rather than deleted. Anchoring is precisely what separates the word from
// the substring: `\bceltic\b` does not match "Celtica" and does match "Celtic Music Radio", so it
// excludes the Welsh station in the fallback path as well as the region path while keeping the one
// record whose only evidence is the word (deleting the token instead costs exactly that record).
export function subdivisionCountry(country, s) {
  for (const sub of SUBDIVISIONS) {
    if (country !== sub.parent) continue;
    const region = `${s.state || ''} ${s.city || ''}`.trim();
    if (region) {
      if (sub.place.test(region)) return sub.country;
      continue;
    }
    if (sub.place.test(`${s.name || ''}`)) return sub.country;
  }
  return country;
}

export function canonicalCountry(name) {
  const n = String(name || '').trim();
  return CANONICAL_COUNTRY[n] || n;
}

// One code, one case. The source returns both `gb` and `GB` for the same country, and the catalogue
// carried 287 distinct code strings for 224 real codes — a grouping keyed on the raw string puts one
// country on the map twice. Uppercase is the ISO form the majority already use.
export function normalizeCountryCode(code) {
  const c = String(code || '').trim();
  return c ? c.toUpperCase() : null;
}
