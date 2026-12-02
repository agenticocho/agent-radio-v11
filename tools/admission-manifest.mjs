#!/usr/bin/env node
// tools/admission-manifest.mjs — regenerate or check SOURCE-ADMISSION.sha256.
//
// SOURCE-ADMISSION.sha256 is the admission record: it lists every file this
// baseline ships, with its SHA-256, in a format both `sha256sum -c` (GNU/Linux)
// and `shasum -a 256 -c` (macOS) verify. It is generated from the working tree —
// tracked files plus not-yet-committed files that .gitignore does not exclude.
//
// Generate it LAST. SOURCE-ADMISSION.md is itself listed, so editing that
// document after generation invalidates the record. The 2026-09-21 manifest
// shipped with four hashes that never matched the committed bytes for exactly
// this reason: it was generated from the staging candidate, the admitted files
// were then edited, and it was never re-run.
//
// Usage:
//   node tools/admission-manifest.mjs            # rewrite SOURCE-ADMISSION.sha256
//   node tools/admission-manifest.mjs --check    # verify only; exit 1 on drift
//
// No dependencies. Node 18+.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = 'SOURCE-ADMISSION.sha256';

// Generated locally and deliberately not admitted (see README, "Catalog").
const NEVER_ADMITTED = new Set([
  'app/agent-radio-stations.json',
  'app/agent-radio-stations-v11.2-projected.json',
  'app/v9_probe_results.json',
  // The relay-served page is an artefact of docs/index.html: tools/gen-app-from-docs.mjs
  // generates it and tests/tests-gen-app-from-docs.cjs asserts the byte equality. A SHA-256
  // taken from the same working tree the page sits in says nothing about whether the page was
  // generated, so admitting it would record a fact about the tree, not about the page. The
  // check that can fail is regeneration, not a hash.
  'app/agent-radio-v11.2.html',
]);

const SKIP_DIRS = new Set(['.git', 'node_modules']);

function walk(rel = '') {
  const out = [];
  for (const entry of readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) out.push(...walk(child));
      continue;
    }
    if (entry.isFile()) out.push(child);
  }
  return out;
}

function admittedFiles() {
  let files;
  let untracked = [];
  try {
    files = execFileSync(
      'git',
      ['-C', ROOT, 'ls-files', '-z', '--cached'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).split('\0').filter(Boolean);
    untracked = execFileSync(
      'git',
      ['-C', ROOT, 'ls-files', '-z', '--others', '--exclude-standard'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).split('\0').filter(Boolean)
      .filter((f) => f !== MANIFEST && !NEVER_ADMITTED.has(f));
  } catch {
    // Not a git checkout (source tarball): fall back to the plain tree.
    files = walk();
  }
  // An admission record describes what is COMMITTED. Listing an untracked file here makes a
  // fresh clone of the commit fail its own manifest check - which is worse than a manifest that
  // omits it, because the failure surfaces on someone else's machine. Refuse instead of
  // silently admitting: the author either commits the file or ignores it.
  if (untracked.length) {
    console.error(
      'refusing to write the manifest: these files are in the tree but not committed, so a fresh '
      + 'clone of this commit would fail its own admission check.\n'
      + untracked.map((f) => `  untracked: ${f}`).join('\n')
      + '\nCommit them, or add them to .gitignore, then regenerate.',
    );
    process.exit(1);
  }
  return files
    .filter((f) => f !== MANIFEST && !NEVER_ADMITTED.has(f))
    .sort();
}

function digest(file) {
  return createHash('sha256').update(readFileSync(path.join(ROOT, file))).digest('hex');
}

function render() {
  return admittedFiles().map((f) => `${digest(f)}  ./${f}`).join('\n') + '\n';
}

function parseManifest(text) {
  const entries = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const m = line.match(/^([0-9a-f]{64}) [ *](.+)$/);
    if (m) entries.set(m[2].replace(/^\.\//, ''), m[1]);
  }
  return entries;
}

const check = process.argv.includes('--check');
const next = render();
const manifestPath = path.join(ROOT, MANIFEST);

let current = '';
try {
  current = readFileSync(manifestPath, 'utf8');
} catch {
  if (check) {
    console.error(`${MANIFEST}: missing`);
    process.exit(1);
  }
}

if (check) {
  const want = parseManifest(current);
  const got = parseManifest(next);
  const problems = [];
  for (const [file, hash] of got) {
    if (!want.has(file)) problems.push(`UNLISTED  ./${file}`);
    else if (want.get(file) !== hash) problems.push(`MISMATCH  ./${file}\n            manifest ${want.get(file)}\n            actual   ${hash}`);
  }
  for (const file of want.keys()) {
    if (!got.has(file)) problems.push(`MISSING   ./${file} (listed, not present in the tree)`);
  }
  if (problems.length) {
    console.error(`${MANIFEST}: ${problems.length} problem(s)`);
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(`${MANIFEST}: OK (${got.size} files)`);
  process.exit(0);
}

if (next !== current) {
  writeFileSync(manifestPath, next);
  console.log(`wrote ${MANIFEST} (${parseManifest(next).size} files)`);
} else {
  console.log(`${MANIFEST}: unchanged (${parseManifest(next).size} files)`);
}
