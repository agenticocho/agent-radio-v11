// tools/stream-key.mjs — the identity of a stream, so one station is one record.
//
// Measured on the shipped catalogue: records pair up pointing at the SAME audio while looking like
// different stations to anything comparing the raw URL string. The app lists the pair twice, the
// country counts carry both, and a floor merge re-adds the loser from the pool every run — so this is
// a rule, not a series of edits.
//
// THE PROPERTY, NOT A LIST OF SHAPES. The first version of this file enumerated cache-buster shapes:
// a bare 11-13 digit parameter, or a conventional name (`v`, `t`, `cb`…) carrying one. That catches
// only the pairs already found by hand, which is the wrong way round — and it produced a clean-looking
// report. Probes against a bare URL on that version:
//
//   ?_=1                                      NOT collapsed
//   ?1734100301                               NOT collapsed (ten digits, so not an "epoch")
//   ?listening-from-radio-garden=1657427657   NOT collapsed (a name nobody enumerated)
//   ?1721893143541=                           collapsed  <- the only shape it handled
//
// So the rule is stated as a property: a query parameter is volatile when its value is EMPTY or
// PURELY NUMERIC. That is what a cache-buster is, whatever it is called and however many digits its
// epoch happens to have.
//
// What the key keeps, deliberately:
//
//   host, port, path   exactly. A different mount, port or host is a different stream, and collapsing
//                      those would drop a real station.
//   non-numeric values YES. `?token=abc` or `?mp=/stream` can name a different mount; a key that
//                      guesses beyond the evidence is worse than one that keeps a pair.
//
// What it drops: scheme (http and https on the same host+port+path are one stream — some entries
// carry a fallback copy and the audio is identical), trailing "/", and case.
//
// KNOWN LIMIT, deliberately not guessed at: `www.radiochifa.fr:8000/main` and
// `164.132.107.52:8000/main` are the same host by name and by address. No string key catches that —
// it needs a resolved address or a declared pair, and both are decisions rather than normalisation.

const VOLATILE_VALUE = /^\d+$/;

function isVolatileParam(param) {
  const eq = param.indexOf('=');
  if (eq === -1) return VOLATILE_VALUE.test(param); // bare numeric token: `?1734100301`
  const value = param.slice(eq + 1);
  if (value === '') return true; // `?1721893143541=` — a named timestamp with nothing after it
  return VOLATILE_VALUE.test(value); // `?_=1`, `?listening-from-radio-garden=1657427657`
}

export function streamKey(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  let s = raw.toLowerCase();

  // Split the scheme off without URL parsing: malformed URLs appear in real catalogues, and a key
  // that throws on one record takes the whole build with it.
  const schemeSplit = s.match(/^[a-z][a-z0-9+.-]*:\/\//);
  if (schemeSplit) s = s.slice(schemeSplit[0].length);

  const hashAt = s.indexOf('#');
  if (hashAt !== -1) s = s.slice(0, hashAt);
  const queryAt = s.indexOf('?');
  const path = queryAt === -1 ? s : s.slice(0, queryAt);
  const query = queryAt === -1 ? '' : s.slice(queryAt + 1);

  const kept = query
    .split('&')
    .filter(Boolean)
    .filter((param) => !isVolatileParam(param))
    .sort();

  const trimmedPath = path.replace(/\/+$/, '');
  return kept.length ? `${trimmedPath}?${kept.join('&')}` : trimmedPath;
}

// Two records are the same station when their keys match. Exported as its own function so callers
// read as intent rather than as string comparison.
export function sameStream(a, b) {
  const ka = streamKey(a);
  return ka !== '' && ka === streamKey(b);
}

// ── Audit ───────────────────────────────────────────────────────────────────────────────────────
//   node tools/stream-key.mjs --audit catalog.json
//
// Prints the GROUPS, not just a count. A report that prints one number cannot distinguish "no
// duplicates" from "the key is too weak to see them", and a surplus record once shipped behind
// exactly that ambiguity.
const invokedDirectly = process.argv[1] && process.argv[1].endsWith('stream-key.mjs');
if (invokedDirectly && process.argv.includes('--audit')) {
  const { readFileSync } = await import('node:fs');
  const target = process.argv[process.argv.indexOf('--audit') + 1];
  const parsed = JSON.parse(readFileSync(target, 'utf8'));
  const records = Array.isArray(parsed) ? parsed : parsed.stations || [];
  const groups = new Map();
  for (const r of records) {
    const key = streamKey(r.stream_url || r.streamUrl || '');
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const dupes = [...groups.entries()].filter(([, rs]) => rs.length > 1);
  console.log(`${target}: ${records.length} records, ${groups.size} distinct streams, ${dupes.length} duplicated`);
  for (const [key, rs] of dupes) {
    console.log(`\n  ${rs.length}x ${key}`);
    for (const r of rs) console.log(`      ${r.id}  ${r.name}  ${r.country || ''}`);
  }
  process.exitCode = dupes.length ? 1 : 0;
}
