// The link-out rule, mirrored for the build tools.
//
// The rule lives in the relay (`app/agent-radio-relay-v11.2.js` — `LINK_OUT_HOSTS` +
// `linkOutForStream`) and that is where it belongs: it is keyed on the upstream HOST
// rather than the station id, because the host is the party whose terms apply.
//
// The tools that build published artifacts cannot import the relay (importing it starts a
// server), so they mirror the rule here — and `tests/tests-link-out-mirror.cjs` reads the
// relay's own source and fails if these two ever disagree. A mirror with a test that can
// see the original is duplication with a guard; a mirror without one is a second policy
// that drifts silently the first time the relay changes.
//
// WHY THE TOOLS NEED IT: without this, probing and now-playing both attempt SomaFM's
// stream on every run. They come back empty only because the gate refuses a caller that
// does not claim to be VLC — so the exclusion is enforced by the counterparty's server,
// not by us. A refusal recorded as "dead" flips to "available" the moment SomaFM changes
// its gate, and their terms did not change with it.

// EMPTY since 2026-12-01 (owner decision, recorded in full in the relay): SomaFM plays inside
// Agent Radio rather than opening somafm.com. The mirror is kept - and kept empty - so the
// rule has one home and `tests/tests-link-out-mirror.cjs` still guards the agreement between
// this file and the relay. A future policy change is one rule in two places, not a rediscovery.
export const LINK_OUT_HOSTS = Object.freeze([]);

export function linkOutForStream(streamUrl) {
  let host;
  try { host = new URL(String(streamUrl || '')).hostname; } catch { return null; }
  if (!host) return null;
  for (const rule of LINK_OUT_HOSTS) {
    if (rule.match.test(host)) return rule;
  }
  return null;
}

// A catalogue record may already carry the relay's annotation; prefer it, because it is a
// reading of the rule by the code that owns it, and fall back to evaluating the url here.
export function linkOutForRecord(record) {
  if (record && record.playback === 'link-out') {
    return record.linkOut || { service: record.linkOutService || 'link-out', url: '' };
  }
  const url = record && (record.stream_url || record.streamUrl);
  return linkOutForStream(url);
}
