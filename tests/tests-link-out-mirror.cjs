'use strict';
// The link-out rule has ONE owner — the relay — and the build tools mirror it because they
// cannot import a file that starts a server. This test is the guard on that mirror: it reads
// the relay's own source and fails if the two disagree.
//
// Without it, `tools/link-out.mjs` is a second policy. It would drift the first time a host
// is added to the relay, and the failure would be invisible until a published artifact
// probed a station nobody meant to probe.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const RELAY = path.join(ROOT, 'app', 'agent-radio-relay-v11.2.js');
const MIRROR = path.join(ROOT, 'tools', 'link-out.mjs');

function relayRules() {
  const src = fs.readFileSync(RELAY, 'utf8');
  const start = src.indexOf('const LINK_OUT_HOSTS');
  assert.notEqual(start, -1, 'the relay no longer declares LINK_OUT_HOSTS — the mirror is orphaned');
  const end = src.indexOf(']);', start);
  assert.notEqual(end, -1, 'LINK_OUT_HOSTS has no closing "]);" — cannot scope the block');
  const block = src.slice(start, end);

  const rules = [];
  const line = /match:\s*\/(.+?)\/([a-z]*)\s*,\s*service:\s*'([^']+)'\s*,\s*url:\s*'([^']+)'/g;
  let m;
  while ((m = line.exec(block)) !== null) {
    rules.push({ source: m[1], flags: m[2], service: m[3], url: m[4] });
  }
  // Zero rules is a legitimate policy (no provider is link-out-only), so the guard is that
  // the parser saw every rule the block declares - not that there is at least one.
  const declared = (block.match(/match\s*:/g) || []).length;
  assert.equal(rules.length, declared,
    `parsed ${rules.length} rule(s) but the block declares ${declared} — the parser, not the policy, is broken`);
  return rules;
}

(async () => {
  const mod = await import(pathToFileURL(MIRROR).href);
  const { LINK_OUT_HOSTS, linkOutForStream } = mod;

  // 1. Same count.
  const relay = relayRules();
  assert.equal(
    LINK_OUT_HOSTS.length, relay.length,
    `mirror has ${LINK_OUT_HOSTS.length} rule(s), relay has ${relay.length}`,
  );

  // 2. Same rule, field for field. A regex compared by .source is a comparison of the
  //    expression as written; two patterns with identical behaviour but different text
  //    fail here on purpose, because a silent behavioural equivalent is exactly what a
  //    future edit would use to slip a host past this guard.
  for (let i = 0; i < relay.length; i++) {
    const mine = LINK_OUT_HOSTS[i];
    const theirs = relay[i];
    assert.equal(mine.match.source, theirs.source, `rule ${i}: pattern differs from the relay's`);
    assert.equal(mine.match.flags, theirs.flags, `rule ${i}: flags differ from the relay's`);
    assert.equal(mine.service, theirs.service, `rule ${i}: service differs from the relay's`);
    assert.equal(mine.url, theirs.url, `rule ${i}: url differs from the relay's`);
  }
  console.log(`PASS mirror matches the relay: ${relay.length} rule(s) — ${relay.map(r => r.service).join(', ')}`);

  // 3. The behaviour the mirror is actually used for, including the anchor that matters:
  //    `(^|\.)` must NOT match a host that merely contains the name.
  //
  //    Driven by the policy rather than assuming one. A rule that is deliberately absent must
  //    be proven absent - that is the whole point of emptying it - and the anchor test only
  //    means something while a rule exists to carry it.
  const policyUrls = [
    'https://somafm.com/stream',
    'https://ice5.somafm.com/groovesalad-128-mp3',
    'https://SOMAFM.COM/x',
  ];
  if (relay.length > 0) {
    for (const u of policyUrls) {
      assert.ok(linkOutForStream(u), `expected a link-out for ${u}`);
    }
    console.log(`PASS ${policyUrls.length}/${policyUrls.length} link-out urls recognised`);
  } else {
    for (const u of policyUrls) {
      assert.equal(linkOutForStream(u), null,
        `policy is empty but ${u} still resolves to a link-out — the rule was not fully removed`);
    }
    console.log(`PASS policy is empty: ${policyUrls.length}/${policyUrls.length} former link-out urls now resolve to null`);
  }

  const misses = [
    'https://somafm.com.evil.example/stream',
    'https://notsomafm.com/stream',
    'https://example.com/stream',
    '',
    null,
    'not a url',
  ];
  for (const u of misses) {
    assert.equal(linkOutForStream(u), null, `expected NO link-out for ${String(u)}`);
  }
  console.log(`PASS ${misses.length}/${misses.length} non-link-out inputs rejected (incl. the substring attack)`);

  // 4. A record already annotated by the relay wins over re-deriving it, so the tools obey
  //    the owning code's reading rather than their own when the two are both available.
  const annotated = mod.linkOutForRecord({ playback: 'link-out', linkOut: { service: 'SomaFM', url: 'https://somafm.com/' } });
  assert.equal(annotated.service, 'SomaFM');
  console.log('PASS an annotated record is trusted over re-derivation');

  console.log('\nALL LINK-OUT MIRROR TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
