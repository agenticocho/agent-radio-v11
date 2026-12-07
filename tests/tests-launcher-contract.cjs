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
// THE RELAY IS A CHILD, NOT AN EXEC. `exec` replaces the shell, which would drop the traps that stop
// the engines — so the launcher runs it in the background and waits. Asserted both ways round,
// because "start the relay" is satisfied by the exec form too and that form cannot clean up.
assert.match(run, /node app\/agent-radio-relay-v11\.2\.js &/);
assert.match(run, /wait "\$RELAY_PID"/);
assert.doesNotMatch(run, /^\s*exec node app\/agent-radio-relay/m, 'exec would orphan the engines on Ctrl-C');
assert.match(run, /--install-desktop/);
assert.match(run, /update-desktop-database/);
// It must not start a browser or relay of its own before the runtime check passes.
assert.ok(run.indexOf('command -v node') < run.indexOf('node app/agent-radio-relay-v11.2.js &'), 'runtime check precedes start');

// ── The engines: started by the app, stopped by the app ─────────────────────────────────────────
// This is the directive, and it is asserted as a contract rather than as prose:
//   the three engines exist          voice (page bridge port), narration (page bridge port), relay
//   they start with the launcher     start_engines, called before the relay starts
//   they stop when it ends           stop_engines reached from a trap on INT, TERM and EXIT
//   they can be skipped              --no-engines, because a box without the weights must still play
assert.match(run, /^start_engine\(\) \{/m, 'run.sh has no engine supervisor');
assert.match(run, /^stop_engines\(\) \{/m);
assert.match(run, /trap 'cleanup; exit 130' INT/);
assert.match(run, /trap 'cleanup; exit 143' TERM/);
assert.match(run, /trap cleanup EXIT/);
assert.match(run, /stop_engines\n/, 'cleanup must actually call stop_engines');
assert.match(run, /--no-engines/);
assert.match(run, /AGENT_RADIO_TTS_PORT:-8091/, 'the voice port must be the one the page calls');
assert.match(run, /AGENT_RADIO_JANG_PORT:-19081/, 'the narration port must be the one the page calls');
assert.match(run, /spark-server\.sh/, 'the narration wrapper is the only thing that knows binary, model and flags');
assert.match(run, /agent-radio-neutts-server\.py/, 'the voice server is started from this tree, not from a package');
assert.ok(
  run.indexOf('start_engines') < run.indexOf('node app/agent-radio-relay-v11.2.js &'),
  'engines start before the app the user is waiting for',
);
// A stop that only sends TERM is not a stop. The supervisor waits, then kills.
assert.match(run, /kill -TERM/);
assert.match(run, /kill -KILL/);
console.log('PASS run.sh starts its engines on launch and stops them on INT, TERM and EXIT');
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
