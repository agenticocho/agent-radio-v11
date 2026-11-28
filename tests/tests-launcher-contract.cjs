'use strict';
// Launcher contract: a fresh clone must start with one command, and a clone with no
// catalog must say so on the page instead of looking broken.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const run = fs.readFileSync(path.join(root, 'run.sh'), 'utf8');
const relay = fs.readFileSync(path.join(root, 'app', 'agent-radio-relay-v11.2.js'), 'utf8');

// run.sh: strict mode, a real runtime check, and the two steps it promises.
assert.match(run, /^#!\/usr\/bin\/env bash/);
assert.match(run, /set -euo pipefail/);
assert.match(run, /command -v node/);
assert.match(run, /-lt 18/);                                   // refuses an old Node explicitly
assert.match(run, /tools\/build-catalog\.mjs/);
assert.match(run, /app\/agent-radio-relay-v11\.2\.js/);
assert.match(run, /exec node app\/agent-radio-relay-v11\.2\.js/);
assert.match(run, /--install-desktop/);
assert.match(run, /update-desktop-database/);
// It must not start a browser or relay of its own before the runtime check passes.
assert.ok(run.indexOf('command -v node') < run.indexOf('exec node app/'), 'runtime check precedes start');
console.log('PASS run.sh is strict, checks Node 18+, builds the catalog, then starts the relay');

// Desktop entry: user-scoped, no root, visible in the app menu.
assert.match(run, /\[Desktop Entry\]/);
assert.match(run, /Type=Application/);
assert.match(run, /Exec=\$HERE\/run\.sh/);
assert.match(run, /Icon=\$icon/);
assert.match(run, /Terminal=true/);
assert.match(run, /\$HOME\/\.local\/share\/applications/);
// Never escalates: `sudo` may appear only as printed guidance for installing Node, and
// nothing may be written outside $HOME.
const sudoLines = run.split('\n').filter((l) => /\bsudo\b/.test(l));
assert.equal(sudoLines.length, 3, 'sudo appears only in the three distro install hints');
assert.ok(sudoLines.every((l) => /^\s{2}On /.test(l)), 'sudo is guidance text, never a command');
assert.doesNotMatch(run, /pkexec|^[^#\n]*\/usr\/share/m);
console.log('PASS desktop entry installs per-user with no root');

// The icon it points at must exist and be a self-contained SVG: the xmlns namespace is
// the only URL allowed, and nothing may be fetched or embedded.
const icon = fs.readFileSync(path.join(root, 'assets', 'agent-radio.svg'), 'utf8');
assert.match(icon, /<svg[^>]+viewBox="0 0 128 128"/);
assert.doesNotMatch(icon, /<script|<image|xlink:href|\burl\(/i);
const iconUrls = icon.match(/https?:\/\/\S+?(?=["'\s>])/gi) || [];
assert.deepEqual(iconUrls, ['http://www.w3.org/2000/svg'], 'only the SVG namespace may be a URL');
console.log('PASS launcher icon is self-contained');

// Relay: empty catalog is announced on the page and in the console, both without network.
assert.match(relay, /function emptyCatalogBanner/);
assert.match(relay, /if \(!CATALOG\.length\)/);
assert.match(relay, /id="ar-empty-catalog"/);
assert.match(relay, /role="status"/);                           // announced to screen readers
assert.match(relay, /No stations loaded yet/);
assert.match(relay, /node tools\/build-catalog\.mjs --limit 1320/);
const banner = relay.slice(relay.indexOf('function emptyCatalogBanner'), relay.indexOf('// ── Stream proxy'));
assert.doesNotMatch(banner, /https?:\/\/|<script|fetch\(/);      // inline, no external assets
assert.match(relay, /NO CATALOG: the station list is empty/);
console.log('PASS empty catalog is explained on the page and in the console');

// A catalog present but empty must still render the page, not a 404.
assert.match(relay, /if \(err\) \{\s*res\.writeHead\(404/);
assert.doesNotMatch(relay, /if \(!CATALOG\.length\) \{\s*res\.writeHead\(404/);
console.log('ALL LAUNCHER CONTRACT TESTS PASSED');
