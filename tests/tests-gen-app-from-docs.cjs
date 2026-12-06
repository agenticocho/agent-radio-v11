'use strict';
// Regeneration test for the relay-served page: app/agent-radio-v11.2.html must be exactly
// transform(docs/index.html), where the transform is tools/gen-app-from-docs.mjs and its sole
// input is that one file.
//
// THE EQUALITY STEP IS LIVE. The first generated page was reviewed and committed as 31f40f5,
//   carrying the generator's provenance line, so this test now compares bytes and fails on any
//   drift: app/agent-radio-v11.2.html cannot differ from transform(docs/index.html) without a
//   red suite.
//
//   The no-op branch below is kept deliberately and is still exercised — it covers the case where
//   the provenance line has left the page. When that happens --check says "carries no generator
//   provenance line" and the test asserts that sentence before printing its own "NO-OP … equality
//   was not checked", so the failure mode is a loud statement of ignorance rather than a green run
//   that reads as protection. A green run here proves the generator runs offline, is
//   deterministic, satisfies its invariants, AND that the page the relay serves is its output;
//   before 31f40f5 it proved only the first three.
//
// Why the page left SOURCE-ADMISSION.sha256: a hash recorded by a manifest generated from
// the same working tree the page sits in says nothing about whether the page was generated.
// Equality with transform(docs/index.html) is the check that can fail, and it is now the check
// that guards the page — the byte test says the file cannot differ from its source, where the
// admitted hash only ever said a human once looked at a byte string and rotted from there.
//
// Offline. No server, no network, no dependencies. Run with: node tests/tests-gen-app-from-docs.cjs

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const GEN = path.join(ROOT, 'tools', 'gen-app-from-docs.mjs');
const SOURCE = path.join(ROOT, 'docs', 'index.html');
const PAGE = path.join(ROOT, 'app', 'agent-radio-v11.2.html');

const read = (p) => fs.readFileSync(p, 'utf8');
const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `gen-app-${tag}-`));

function generate(outPath, { cwd = ROOT } = {}) {
  return execFileSync(process.execPath, [path.join(cwd, 'tools', 'gen-app-from-docs.mjs'), '--out', outPath, '--quiet'], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

(async () => {
  const mod = await import(pathToFileURL(GEN).href);
  const { transform, violations, RULES, MARKER_PREFIX } = mod;

  assert.ok(Array.isArray(RULES) && RULES.length >= 8, `expected the rule table, found ${RULES && RULES.length}`);
  assert.equal(new Set(RULES.map((r) => r.id)).size, RULES.length, 'duplicate rule id');
  for (const rule of RULES) {
    assert.ok(rule.id && rule.what && rule.why, `under-documented rule: ${JSON.stringify(rule.id)}`);
    assert.ok(rule.why.length > 40, `rule ${rule.id} has no real reason written down`);
    assert.ok(rule.from !== undefined || rule.pattern, `rule ${rule.id} has no seam`);
  }
  console.log(`PASS every rule is declared with a written reason (${RULES.length} rules)`);

  // ── The transform refuses to guess ──────────────────────────────────────────────────────
  // A moved seam must throw, not silently emit a half-transformed page.
  let threw = null;
  try { transform(read(SOURCE).replace('let STATIONS = [{', 'let STATIONS = ["X" + "{"')); } catch (e) { threw = e; }
  assert.ok(threw && /RULE FAILED/.test(threw.message), 'a broken seam must fail loudly');
  console.log('PASS a moved seam fails instead of emitting a half-transformed page');

  // ── Run it, twice, offline ──────────────────────────────────────────────────────────────
  const dirA = tmp('a');
  const dirB = tmp('b');
  generate(path.join(dirA, 'page.html'));
  generate(path.join(dirB, 'page.html'));
  const bytesA = read(path.join(dirA, 'page.html'));
  const bytesB = read(path.join(dirB, 'page.html'));
  assert.equal(bytesA, bytesB, 'two runs from the same source must be byte-identical');
  console.log(`PASS deterministic: two runs are byte-identical (${Buffer.byteLength(bytesA)} bytes)`);

  // ── The page is a function of ONE file ─────────────────────────────────────────────────
  // Copy only docs/index.html and the generator into a bare directory: no app/, no catalog,
  // no fixtures, no git. If the generator reads anything else, this run differs or fails.
  const bare = tmp('bare');
  fs.mkdirSync(path.join(bare, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(bare, 'tools'), { recursive: true });
  fs.copyFileSync(SOURCE, path.join(bare, 'docs', 'index.html'));
  fs.copyFileSync(GEN, path.join(bare, 'tools', 'gen-app-from-docs.mjs'));
  generate(path.join(bare, 'page.html'), { cwd: bare });
  assert.equal(read(path.join(bare, 'page.html')), bytesA,
    'generation must not depend on anything but docs/index.html — the bare-tree run differed');
  console.log('PASS sole input: a tree containing only docs/index.html and the generator yields the same bytes');

  // ── Invariants, and that they can fail ────────────────────────────────────────────────
  assert.deepStrictEqual(violations(bytesA), [], violations(bytesA).join('; '));
  console.log('PASS the generated page satisfies its invariants');

  const docsHosted = read(SOURCE);
  const widened = transform(docsHosted).html.replace(mod.APP_CSP_LINE, mod.DOCS_CSP_LINE);
  assert.match(violations(widened).join(' '), /bare scheme|not the shipped policy/,
    'the widened hosted CSP must be rejected — otherwise rule zero is not being checked');
  assert.match(violations(bytesA.replace('let STATIONS = [];', 'let STATIONS = [];\nconst _preloaded = 1;')).join(' '),
    /build-time payload branch/, 'a surviving build-time branch must be caught');
  assert.match(violations(bytesA.replace('const STATIC_STREAMS = false;', 'const STATIC_STREAMS = true;')).join(' '),
    /STATIC_STREAMS/, 'a page that would bypass the relay for playback must be caught');
  console.log('PASS the invariant check rejects the widened CSP, the surviving branch, and the wrong switch');

  // ── The catalogue guard: dropping the preload is conditional on it being uniform ───────
  // The preload is the only place a per-station metadata strategy exists; the relay catalogue
  // has no `metadata` object, and the page's mapping synthesises icy/20 for every record. The
  // generator therefore refuses when a record disagrees, naming it, instead of emitting a page
  // that would treat that station differently.
  const precheck = mod.precheckCatalogue;
  assert.equal(typeof precheck, 'function', 'the generator must expose its catalogue guard');

  const payload = (read(SOURCE).match(/^let STATIONS = (\[.*\]);$/m) || [])[1];
  assert.ok(payload && payload.length > 1000, 'expected to find the inline STATIONS payload in docs/index.html');
  const measured = precheck(payload);
  assert.ok(measured.records > 0, 'guard measured no records');
  assert.deepStrictEqual(Object.keys(measured.strategies), ['icy'],
    `the preload's strategies must be uniform before it can be dropped (found ${JSON.stringify(measured.strategies)})`);
  assert.deepStrictEqual(Object.keys(measured.pollSeconds), ['20'],
    `the preload's poll cadence must be uniform before it can be dropped (found ${JSON.stringify(measured.pollSeconds)})`);
  console.log(`PASS catalogue precheck: ${measured.records} records, uniform ${JSON.stringify(measured.strategies)} / ${JSON.stringify(measured.pollSeconds)}`);

  const noneCase = JSON.stringify([
    { id: 'rb-ok-1', metadata: { strategy: 'icy', pollSeconds: 20 } },
    { id: 'rb-silent-2', metadata: { strategy: 'none', pollSeconds: 20 } },
  ]);
  assert.throws(() => precheck(noneCase), /PRECHECK REFUSED[\s\S]*rb-silent-2/,
    'a record with strategy "none" must be refused, with the station named');
  const slowCase = JSON.stringify([{ id: 'rb-slow-3', metadata: { strategy: 'icy', pollSeconds: 45 } }]);
  assert.throws(() => precheck(slowCase), /PRECHECK REFUSED[\s\S]*rb-slow-3/,
    'a non-20 poll cadence must be refused, with the station named');
  assert.doesNotThrow(() => precheck(JSON.stringify([{ id: 'a', metadata: { strategy: 'icy', pollSeconds: 20 } }])));
  console.log('PASS the catalogue guard refuses a "none" strategy and an off-cadence poll, by name');

  // ── Rule zero, stated as a fact about the output ───────────────────────────────────────
  const csp = (bytesA.match(/<meta http-equiv="Content-Security-Policy"[^>]*>/g) || []);
  assert.equal(csp.length, 1, 'exactly one CSP meta');
  assert.equal(csp[0], mod.APP_CSP_LINE, "the generated page carries app/'s policy, not docs/'s");
  const mediaSrc = (bytesA.match(/media-src[^;]*;/) || [''])[0];
  assert.doesNotMatch(mediaSrc, /https?:/, `media-src must not admit a scheme on the relay page (${mediaSrc.trim()})`);
  console.log('PASS CSP: one meta, the shipped policy, no widened scheme');

  // ── The policy's expiry test: the page may not fetch what its own connect-src refuses ────
  // Asserting APP_CSP_LINE as a literal only proves the literal did not change. It cannot fail when
  // the page gains a fetch the directive never admitted — which is exactly what happened on
  // 2026-12-06: the SomaFM branch (page line ~3900) survived a regeneration whose policy literal
  // predated the commit that allowed somafm. This block is the check that can fail, and the
  // negative case at the end proves it is not vacuous.
  const connectSrc = ((bytesA.match(/connect-src([^;]*);/) || [, ''])[1]).trim();
  assert.ok(connectSrc, 'the generated page has no connect-src directive to test against');

  const permits = (url) => {
    const u = new URL(url.replace(/\$\{[^}]*\}/g, 'X'));
    const tokens = connectSrc.split(/\s+/).filter(Boolean);
    return tokens.some((tok) => {
      if (tok === "'self'") return false; // an absolute fetch is never same-origin
      if (/^https?:$/.test(tok)) return tok === `${u.protocol}` || tok === `${u.protocol}//`;
      if (!/^https?:\/\//.test(tok)) return false;
      const [proto, host] = tok.split('://');
      if (`${proto}:` !== u.protocol) return false;
      if (host === u.host) return true;
      if (host.startsWith('*.')) {
        const base = host.slice(2);
        return u.host.endsWith(`.${base}`) && u.host !== base;
      }
      return false;
    });
  };

  const absoluteFetches = [...bytesA.matchAll(/fetch\(\s*[`'"](https?:\/\/[^`'"\s]+)/g)].map((m) => m[1]);
  const blocked = absoluteFetches.filter((url) => !permits(url));
  assert.deepStrictEqual(blocked, [],
    `the relay page fetches URLs its own connect-src refuses (silent CSP failure):\n  ${blocked.join('\n  ')}`);
  console.log(`PASS every absolute fetch is permitted by connect-src: ${absoluteFetches.length} checked, 0 blocked`);

  // Negative case: the pre-2026-12-06 literal (no somafm hosts) must FAIL the same check, or the
  // check above is decoration.
  const expiredPolicy = connectSrc.replace(/https:\/\/(\*\.)?somafm\.com\s*/g, '');
  assert.notEqual(expiredPolicy, connectSrc, 'expected the somafm hosts to be present for the negative case');
  const wouldBlock = absoluteFetches.filter((url) => !(() => {
    const u = new URL(url.replace(/\$\{[^}]*\}/g, 'X'));
    return expiredPolicy.split(/\s+/).filter(Boolean).some((tok) => {
      if (/^https?:$/.test(tok)) return tok === u.protocol;
      if (!/^https?:\/\//.test(tok)) return false;
      const [proto, host] = tok.split('://');
      if (`${proto}:` !== u.protocol) return false;
      if (host === u.host) return true;
      if (host.startsWith('*.')) return u.host.endsWith(`.${host.slice(2)}`) && u.host !== host.slice(2);
      return false;
    });
  })());
  assert.ok(wouldBlock.length > 0,
    'the negative case found no blocked fetch: the expiry check cannot detect a lost permission');
  console.log(`PASS the expiry check rejects the pre-fix policy: ${wouldBlock.length} blocked, e.g. ${wouldBlock[0]}`);


  const audioTag = (bytesA.match(/<audio[^>]*>/) || [''])[0];
  assert.ok(audioTag, 'the page still has its audio element');
  assert.doesNotMatch(audioTag, /crossorigin/, `the relay page must not request CORS (${audioTag})`);
  console.log('PASS playback element does not request CORS');

  // ── Baseline equality (live since 31f40f5; the no-op covers a page without provenance) ─
  const committed = read(PAGE);
  const isBaseline = committed.includes(MARKER_PREFIX);
  let out = '';
  let failed = null;
  try {
    out = execFileSync(process.execPath, [GEN, '--check'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    failed = e;
    out = String(e.stdout || '') + String(e.stderr || '');
  }

  if (isBaseline) {
    assert.equal(failed, null, `--check failed against a generated baseline:\n${out}`);
    assert.match(out, /byte-identical to transform\(docs\/index\.html\)/);
    assert.equal(committed, bytesA, 'the committed page must be byte-identical to the generator output');
    console.log('PASS app/agent-radio-v11.2.html is byte-identical to transform(docs/index.html)');
  } else {
    assert.equal(failed, null, `--check must not fail while there is no generated baseline:\n${out}`);
    assert.match(out, /carries no generator provenance line/,
      'the committed page carries no provenance line, so the check must say it cannot compare');
    assert.notEqual(committed, bytesA,
      'the no-op assumption is wrong: the committed page already equals the generator output');
    console.log('NO-OP the committed page carries no provenance line — equality was not checked');
    console.log('       (loud on purpose: a page without the marker is not a baseline, so nothing was compared)');
  }

  // ── The record says what this test replaces ───────────────────────────────────────────
  const manifest = read(path.join(ROOT, 'SOURCE-ADMISSION.sha256'));
  assert.doesNotMatch(manifest, /\.\/app\/agent-radio-v11\.2\.html$/m,
    'the generated page must not be admitted: a hash in the tree it is generated from proves nothing');
  console.log('PASS the generated page is outside the admission record');

  for (const dir of [dirA, dirB, bare]) fs.rmSync(dir, { recursive: true, force: true });
  console.log('ALL GENERATED-PAGE TESTS PASSED');
})();
