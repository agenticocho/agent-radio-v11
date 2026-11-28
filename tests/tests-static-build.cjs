'use strict';
// Static-build contract: every page seam the static build rewrites must still exist exactly
// once in the shipped page. If someone edits agent-radio-v11.2.html, this fails here rather
// than at a user's double-click.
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
    /CSP: media/, /CSP: artwork/, /drop the CORS-only attribute/, /skip Web Audio/,
    /catalog: serve the inlined payload/, /stream: play the origin directly/,
    /favicon: bundled art or the origin URL/, /boot: stop treating file:\/\//,
  ]) assert.match(labels, required);

  // The shipped page keeps its relay-safe policy; only the static copy is widened.
  assert.match(page, /media-src 'self' blob:;/);
  assert.match(page, /crossorigin="anonymous"/);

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

  console.log(`PASS ${SEAMS.length} page seams still unique in the shipped page`);
  console.log('PASS playback-critical seams present (CSP media, CSP artwork, crossorigin, Web Audio)');
  console.log('PASS shipped page keeps its relay-safe policy; only the static copy is widened');
  console.log('ALL STATIC BUILD CONTRACT TESTS PASSED');
})().catch((e) => { console.error(e.message); process.exit(1); });
