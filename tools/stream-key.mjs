// tools/stream-key.mjs — the identity of a stream, so one station is one record.
//
// Measured on the shipped catalogue: eleven pairs of records point at the SAME audio while looking
// like different stations to anything comparing the raw URL string. Four of them differ only by a
// cache-buster, seven only by http vs https. The app lists each pair twice, the country counts carry
// both, and a floor merge re-adds the loser from the pool every run — so this is a rule, not eleven
// edits.
//
// What the key ignores, and why:
//
//   scheme            http and https on the same host+path are one stream. Some entries list a
//                     fallback copy; the audio is identical.
//   trailing "/"      cosmetic.
//   case               hosts are case-insensitive and the paths we have seen are not case-sensitive.
//   BARE NUMERIC PARAMS  `&1705137849878`, `?1702480638726` — epoch cache-busters with no key. A rule
//                     written as `[?&]v=\d+` reads these as two different streams, which is how one
//                     of these pairs survived a dedupe that had already been run by hand.
//
// What it keeps, deliberately: every OTHER query parameter, in a stable order. `?token=` or `?mp=`
// carrying a different value can mean a different mount, and collapsing those would drop a real
// station. The key is only as clever as the evidence in the URL.
//
// `www.` is NOT stripped globally: it is part of a hostname, and two hosts differing by it are
// almost always the same station but not provably so from the string alone.

const BARE_EPOCH = /^\d{11,13}$/;

// A parameter with no value that is an 11-13 digit number is a timestamp, not a route.
function isCacheBuster(param) {
  const noValue = param.includes('=') ? param.split('=')[0] : param;
  const value = param.includes('=') ? param.slice(param.indexOf('=') + 1) : '';
  if (value) {
    // `?v=1740815149872` and `?t=1705137844` are cache-busters too, but only when the value is a
    // bare epoch and the key is a conventional one — otherwise the value may be an auth token.
    return /^(v|t|_|cb|cachebust|cachebuster|ts|nocache)$/i.test(noValue) && BARE_EPOCH.test(value);
  }
  return BARE_EPOCH.test(noValue);
}

export function streamKey(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  let s = raw.toLowerCase();

  // Split the scheme off without parsing: malformed URLs appear in real catalogues, and a key that
  // throws on one record is worse than a key that is merely literal about it.
  const schemeSplit = s.match(/^[a-z][a-z0-9+.-]*:\/\//);
  const hasScheme = Boolean(schemeSplit);
  if (hasScheme) s = s.slice(schemeSplit[0].length);

  const hashAt = s.indexOf('#');
  if (hashAt !== -1) s = s.slice(0, hashAt);
  const queryAt = s.indexOf('?');
  const path = queryAt === -1 ? s : s.slice(0, queryAt);
  const query = queryAt === -1 ? '' : s.slice(queryAt + 1);

  const kept = query
    .split('&')
    .filter(Boolean)
    .filter((param) => !isCacheBuster(param))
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
