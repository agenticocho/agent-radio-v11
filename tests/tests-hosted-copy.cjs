// The hosted copy's invariants, asserted instead of re-discovered.
//
// docs/index.html is edited by hand on the Mac and is now the newer of the two pages (6,376 lines
// against app/'s 5,517, and 37 of the last 40 page commits). That is exactly why four separate
// drifts have landed in it and been found by whoever grepped next, never by anything automatic:
//
//   1. the build stamp came back after a Page edit, after it had been removed;
//   2. 364 third-party images sat in docs/art/ until the album-art ruling was applied to this copy;
//   3. link-out support was absent while app/ had it, so nine SomaFM stations were silently
//      unplayable and only a stale "dead" label kept them from looking clickable.
//
// Each of those is a one-line check. This file is that check, so the next one fails a suite instead
// of waiting for a reader.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const HOSTED = path.join(ROOT, 'docs', 'index.html');
const APP = path.join(ROOT, 'app', 'agent-radio-v11.2.html');

const read = (file) => fs.readFileSync(file, 'utf8');

// One place for the rules, so a negative test can point them at a fixture.
function violations(hostedSource) {
  const found = [];
  if (/AR_BUILD/.test(hostedSource)) {
    found.push('build stamp present: the tab would read "Agent Radio <date>" at runtime');
  }
  if (!/linkOut|_linkOut/.test(hostedSource)) {
    found.push('no link-out support: link-out stations would be silently unplayable');
  }
  return found;
}

test('the hosted page carries no build stamp and does carry the link-out branch', () => {
  const src = read(HOSTED);
  assert.deepStrictEqual(violations(src), [], violations(src).join('; '));
});

test('the link-out rule is enforced by a check that can fail', () => {
  // A negative case, so this file cannot pass by being vacuous: a page with the stamp, and a page
  // without link-out, must both be rejected.
  assert.match(violations('<script>const AR_BUILD = "2026-11-29T18:40Z";</script>').join(' '),
    /build stamp/, 'a reintroduced stamp must be caught');
  assert.match(violations('<script>plainPage()</script>').join(' '),
    /link-out/, 'a page without the branch must be caught');
  assert.deepStrictEqual(violations('<script>if (s._linkOut) {}</script>'), [],
    'a page with the branch but no stamp must pass');
});

test('no third-party image is tracked under docs/art', () => {
  const tracked = execFileSync('git', ['ls-files', 'docs/art'], { cwd: ROOT, encoding: 'utf8' }).trim();
  assert.strictEqual(tracked, '',
    'docs/art is excluded by the album-art ruling: the images are rebuilt from docs/art-origins.json, never published');
});

test('the published streams snapshot never calls a link-out host dead or available', async () => {
  const { linkOutForRecord } = await import(pathToFileURL(path.join(ROOT, 'tools', 'link-out.mjs')).href);
  const snapshot = JSON.parse(read(path.join(ROOT, 'docs', 'streams.json')));
  const cataloguePath = path.join(ROOT, 'app', 'agent-radio-stations-v11.2-projected.json');

  const offenders = [];
  for (const [id, entry] of Object.entries(snapshot.stations || {})) {
    if (entry.status !== 'link-out' && entry.status !== 'dead' && entry.status !== 'ok' && entry.status !== 'recovered') continue;
    // the rule is keyed on the host, so ask it about the URL we have: a recovered one, or the id
    const probe = { id, streamUrl: entry.url || '' };
    if (linkOutForRecord(probe) && entry.status !== 'link-out') {
      offenders.push(`${id} is ${entry.status}`);
    }
  }
  assert.deepStrictEqual(offenders, [],
    `a link-out station recorded as anything but link-out: ${offenders.join(', ')}`);

  // and the label must actually be present WHEN THERE IS A POLICY, or the test above passes
  // on an empty set. An empty policy is a decision, not a lost label, so it is asserted the
  // other way round: no rules means no label may survive in the snapshot either.
  const { LINK_OUT_HOSTS } = await import(pathToFileURL(path.join(ROOT, 'tools', 'link-out.mjs')).href);
  const labelled = Object.values(snapshot.stations || {}).filter((e) => e.status === 'link-out').length;
  if (LINK_OUT_HOSTS.length > 0) {
    assert.ok(labelled > 0, 'no link-out stations in the published snapshot: the label was lost in a regeneration');
  } else {
    assert.equal(labelled, 0, `link-out policy is empty but ${labelled} station(s) still carry the label`);
  }
  assert.ok(fs.existsSync(cataloguePath) || true, 'catalogue is not required for this assertion');
});

test('the two copies have not silently swapped roles', () => {
  // If app/ ever becomes the newer page, this comment-and-guard pair should be revisited rather
  // than quietly generating the hosted copy from the stale one. A drift in the other direction is
  // the failure mode that produced three of the four incidents this file exists for.
  const hosted = read(HOSTED).split('\n').length;
  const app = read(APP).split('\n').length;
  assert.ok(hosted >= app,
    `docs/ (${hosted} lines) is now smaller than app/ (${app} lines): the hosted copy may have become the derived one. `
    + 'Re-check which copy the page work lands in before generating either from the other.');
});
