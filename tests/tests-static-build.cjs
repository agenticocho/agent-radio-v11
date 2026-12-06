'use strict';
// Static-build contract: every page seam the static build rewrites must still exist exactly
// once in the shipped page. If someone edits agent-radio-v11.2.html, this fails here rather
// than at a user's double-click.
//
// NOTE 2026-12-01: the shipped page is now generated from docs/index.html by
// tools/gen-app-from-docs.mjs, and the reviewed baseline landed in 31f40f5 — so this contract
// describes the page the relay actually serves, and a red run here is a regression, not the
// expected pre-baseline reading it was before that commit. The two "absence" checks below
// (no crossorigin attribute, no createMediaElementSource) and the whole-block favicon seam come
// from the generated form; a page that reverts to the hand-maintained one fails them, which is
// the protection working.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'app', 'agent-radio-v11.2.html'), 'utf8');
const builder = fs.readFileSync(path.join(root, 'tools', 'build-static.mjs'), 'utf8');

(async () => {
  const { SEAMS } = await import(pathToFileURL(path.join(root, 'tools', 'static-seams.mjs')).href);

  assert.ok(Array.isArray(SEAMS) && SEAMS.length >= 9, `expected the seam table, found ${SEAMS && SEAMS.length}`);

  for (const [label, from] of SEAMS) {
    assert.ok(label && from && from.length > 8, `malformed seam entry: ${JSON.stringify(label)}`);
    const hits = page.split(from).length - 1;
    assert.equal(hits, 1, `seam moved: "${label}" matched ${hits} times in agent-radio-v11.2.html`);
  }

  // The seams that make relay-free playback possible at all, asserted by name.
  const labels = SEAMS.map(([label]) => label).join(' | ');
  for (const required of [
    /CSP: media/, /CSP: artwork/,
    /catalog: serve the inlined payload/, /stream: play the origin directly/,
    /favicon: bundled art or the origin URL/, /boot: stop treating file:\/\//,
  ]) assert.match(labels, required);

  // The shipped page keeps its relay-safe policy; only the static copy is widened.
  assert.match(page, /media-src 'self' blob:;/);

  // Two former seams are gone because the page now does their job by construction, so the
  // absence is asserted directly instead of being rewritten. A crossorigin attribute on <audio>
  // makes station origins refuse the request (806 of the 1,320 records are plaintext), and
  // createMediaElementSource() takes the element's output away from the speakers, so a broken
  // AudioContext means a running clock and silence. startEQ() taps captureStream() instead.
  const audioTag = (page.match(/<audio\b[^>]*>/) || [''])[0];
  assert.ok(audioTag, 'the shipped page has no <audio> element');
  assert.doesNotMatch(audioTag, /crossorigin=/,
    `the shipped page puts crossorigin on <audio> again (${audioTag.trim()}); that makes station origins refuse the request`);
  assert.match(page, /audio\.captureStream\(\)/, 'startEQ() no longer taps audio.captureStream()');
  // createMediaElementSource() is not banned outright -- it is banned where it is UNGUARDED.
  //
  // The rule from the porting brief: on a cross-origin element the call does not throw, it succeeds
  // and the element goes silent, because the graph is tainted. So a try/catch around it never fires.
  // The page carries an overlay element that is same-origin when the relay is up (`overlaySource()`
  // returns `/stream/:id`) and cross-origin when it is not (the station's own https URL), and
  // `ovDuckStart()` refuses the cross-origin case up front with an origin check before the call.
  //
  // So the assertion is dominance, not absence: any live call must sit behind an `ovSameOrigin(`
  // check earlier in the same function. A blanket ban would forbid the only correct pattern and
  // pass a page that had removed the feature; a blanket allowance would pass the bug.
  const mediaElementSourceViolations = (source) => {
    // Offset-based, not line-based: a guard and its call can sit on the same line in a fixture,
    // and a checker that only looks at previous lines would call that unguarded.
    const bad = [];
    const call = /\.createMediaElementSource\s*\(/g;
    let m;
    while ((m = call.exec(source)) !== null) {
      const lineStart = source.lastIndexOf('\n', m.index) + 1;
      const lineText = source.slice(lineStart, source.indexOf('\n', m.index) === -1 ? undefined : source.indexOf('\n', m.index));
      if (/^\s*(?:\/\/|\*|\/\*)/.test(lineText)) continue;        // a comment is not a call
      const before = source.slice(0, m.index);
      const fnStart = before.lastIndexOf('function ');
      const region = fnStart === -1 ? before : before.slice(fnStart);
      if (!/ovSameOrigin\s*\(/.test(region)) {
        bad.push({ line: source.slice(0, m.index).split('\n').length, text: lineText.trim() });
      }
    }
    return bad;
  };

  // Against the real page -- the fixture cases below only prove the checker works, not that the
  // shipped page satisfies it.
  const unguardedOnThePage = mediaElementSourceViolations(page);
  assert.deepEqual(unguardedOnThePage, [],
    `an UNGUARDED createMediaElementSource() call on the page: on a cross-origin element it succeeds and silences the element, so the origin check must refuse it first (line ${(unguardedOnThePage[0] || {}).line}: ${(unguardedOnThePage[0] || {}).text})`);

  // ...and the check must be able to fail, or it passes vacuously.
  assert.equal(mediaElementSourceViolations('function f(){ n = audioCtx.createMediaElementSource(audio2); }').length, 1,
    'an unguarded call must be caught');
  assert.equal(mediaElementSourceViolations('function f(){ if(!ovSameOrigin(u)) return; n = audioCtx.createMediaElementSource(audio2); }').length, 0,
    'a guarded call must be accepted');

  // ...and the negative, because the seam table alone cannot prove it. A seam only asserts that
  // its `from` string is still present: `media-src 'self' blob:;` includes the semicolon, so
  // appending a source there breaks the match, but the img-src seam ends before its semicolon and
  // would survive `img-src 'self' data: https://server.arcgisonline.com http: https:;` untouched.
  // A test that only proves the static copy was widened cannot prove the served page was not.
  const imgSrc = (page.match(/img-src[^;]*;/) || [''])[0];
  assert.ok(imgSrc, 'the served page has no img-src directive');
  assert.doesNotMatch(imgSrc, /(?:^|\s)https?:(?=\s|;)/,
    `served page img-src admits a bare scheme (${imgSrc.trim()}); widening belongs in tools/static-seams.mjs and the static copy only`);

  // The one-file handover must stay dependency-free and opt-in.
  const zip = fs.readFileSync(path.join(root, 'tools', 'zip-writer.mjs'), 'utf8');
  assert.match(zip, /class ZipWriter/);
  assert.match(zip, /zlib/);                                  // no third-party archive library
  assert.doesNotMatch(zip, /require\('(?:archiver|adm-zip|jszip)'\)|from '(?:archiver|adm-zip|jszip)'/);
  assert.match(builder, /WITH_ZIP = args\.has\('zip'\)/);
  assert.match(builder, /zip\.add\(rel, fs\.readFileSync\(full\)\)/);
  console.log('PASS zip handover is opt-in and dependency-free');

  // Builder hygiene: refuses to run without a catalog, imports the shared seam table,
  // and never writes into app/.
  assert.match(builder, /no catalog loaded/);
  assert.match(builder, /from '\.\/static-seams\.mjs'/);
  assert.doesNotMatch(builder, /writeFileSync\(path\.join\(ROOT, 'app'/);

  // One country, one entry. The source spells one country two ways ("The Netherlands" /
  // "Netherlands", the long and short United Kingdom forms) and carries two hand-added
  // records whose country name is right and whose code is not — Canada and China left at
  // `us` — so a name-keyed list showed the duplicates and offered "Canada" twice, each
  // filtering a different subset. Assert the KEY on both sides, since a revert to the name
  // comparison is exactly the regression this catches and it would otherwise pass silently.
  assert.match(page, /function countryKey\(s\)/, 'the country index no longer keys on a shared key');
  assert.match(page, /!c\|\|countryKey\(s\)===c/, 'the country filter stopped matching on countryKey()');
  assert.doesNotMatch(page, /s\.country===c/, 'the country filter compares names again');
  assert.match(page, /<option value="\$\{esc\(k\)\}">/, 'country options stopped carrying the key as their value');

  console.log(`PASS ${SEAMS.length} page seams still unique in the shipped page`);
  console.log('PASS playback-critical seams present (CSP media, CSP artwork, crossorigin, Web Audio)');
  console.log('PASS shipped page keeps its relay-safe policy; only the static copy is widened');
  console.log('ALL STATIC BUILD CONTRACT TESTS PASSED');
})().catch((e) => { console.error(e.message); process.exit(1); });
