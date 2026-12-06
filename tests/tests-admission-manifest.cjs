'use strict';
// Admission-record guard: SOURCE-ADMISSION.sha256 must describe the tree it ships with.
// Offline, no services, no network. Runs the manifest generator in --check mode.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');

let report;
try {
  report = execFileSync(process.execPath, [path.join(root, 'tools/admission-manifest.mjs'), '--check'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
} catch (e) {
  process.stderr.write(String(e.stdout || '') + String(e.stderr || ''));
  throw new Error('SOURCE-ADMISSION.sha256 does not match the tree — regenerate with: node tools/admission-manifest.mjs');
}

assert.match(report, /SOURCE-ADMISSION\.sha256: OK \(\d+ files\)/);
console.log('PASS every admitted file matches its recorded hash');

const manifest = fs.readFileSync(path.join(root, 'SOURCE-ADMISSION.sha256'), 'utf8');
assert.match(manifest, /^[0-9a-f]{64}  \.\/app\/agent-radio-relay-v11\.2\.js$/m);
console.log('PASS application files are covered');

// The catalog is generated locally and must never enter the admission record.
assert.doesNotMatch(manifest, /agent-radio-stations(-v11\.2-projected)?\.json/);
console.log('PASS generated catalog stays outside the admission record');

assert.doesNotMatch(manifest, /\r/);
console.log('PASS manifest is plain LF, no CR bytes');

// No path may appear twice. `--check` cannot see this: it parses the manifest into a Map, so
// duplicates collapse and a manifest listing the same file three times compares equal to a correct
// one. That happened during a conflict resolution here and passed the suite, which is the only
// reason this assertion exists.
const paths = manifest
  .split('\n')
  .filter((line) => line.trim())
  .map((line) => line.split(' ').slice(-1)[0]);
const seen = new Set();
const duplicates = paths.filter((p) => (seen.has(p) ? true : (seen.add(p), false)));
assert.deepEqual(duplicates, [], `manifest lists the same path more than once: ${[...new Set(duplicates)].join(', ')}`);
assert.equal(paths.length, seen.size, 'manifest line count disagrees with its distinct path count');
console.log(`PASS no path is listed twice (${paths.length} distinct entries)`);

console.log('ALL ADMISSION MANIFEST TESTS PASSED');
