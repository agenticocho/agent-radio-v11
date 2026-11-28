'use strict';
// systemd unit contract: user-scoped, loopback-bound, nothing auto-started, and no unit
// pretending to be complete when its command line is still unknown.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const dir = path.join(root, 'linux', 'systemd');
const installer = fs.readFileSync(path.join(root, 'linux', 'install-units.sh'), 'utf8');
const units = fs.readdirSync(dir).filter((f) => /\.(service|timer)$/.test(f)).sort();
assert.ok(units.length >= 6, `expected the unit set, found ${units.length}`);

const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const body = Object.fromEntries(units.map((f) => [f, read(f)]));

for (const f of units) {
  const text = body[f];
  assert.match(text, /^\[Unit\]/m, `${f}: missing [Unit]`);
  assert.match(text, f.endsWith('.timer') ? /^\[Timer\]/m : /^\[Service\]/m, `${f}: missing main section`);
  // User units only: nothing may write outside $HOME, and nothing may demand root.
  assert.doesNotMatch(text, /^ExecStart=.*\b(sudo|pkexec)\b/m, `${f}: must not escalate`);
  assert.doesNotMatch(text, /^\s*(User|Group)=/m, `${f}: user units must not set User=`);
  assert.doesNotMatch(text, /\/(etc|usr\/share|var\/lib)\//, `${f}: no system-wide paths`);
  // Every unit says what it corresponds to on the reference host.
  assert.match(text, /com\.ocho\.|counterpart|Linux/i, `${f}: no provenance comment`);
}

// The ready unit: the relay, exactly as the launcher runs it.
const relay = body['agent-radio-relay.service'];
assert.match(relay, /ExecStart=\/usr\/bin\/env node app\/agent-radio-relay-v11\.2\.js/);
assert.match(relay, /WorkingDirectory=%h\//);
assert.match(relay, /Environment=AGENT_RADIO_PORT=4211/, 'port must be pinned, not inherited');
assert.match(relay, /Environment=AGENT_RADIO_NO_OPEN=1/, 'a service must never open a browser');
assert.match(relay, /Restart=on-failure/);
assert.match(relay, /WantedBy=default\.target/);
assert.doesNotMatch(relay, /TODO_UNRESOLVED/, 'the relay unit is supposed to be ready');
const relayDirectives = relay.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
assert.ok(!relayDirectives.some((l) => /^(ListenStream|ListenDatagram)=/.test(l)), 'relay is loopback-only by design');
assert.ok(!relayDirectives.some((l) => /0\.0\.0\.0/.test(l)), 'nothing may bind all interfaces');

// The warm-up is a one-shot ordered onto the server, never a second daemon.
const warm = body['agent-radio-tts-warmup.service'];
assert.match(warm, /^Type=oneshot$/m, 'warm-up must not be a daemon');
assert.match(warm, /^After=agent-radio-tts\.service$/m);
assert.match(warm, /^Requires=agent-radio-tts\.service$/m);
assert.doesNotMatch(warm, /^Restart=/m, 'a one-shot does not restart');

// The refresh maps launchd's StartInterval onto a timer + oneshot, and the pair agrees.
const refreshSvc = body['agent-radio-refresh.service'];
const refreshTimer = body['agent-radio-refresh.timer'];
assert.match(refreshSvc, /^Type=oneshot$/m);
assert.match(refreshTimer, /^OnCalendar=/m);
assert.match(refreshTimer, /^Persistent=true$/m);
assert.match(refreshTimer, /^Unit=agent-radio-refresh\.service$/m);
assert.ok(body['agent-radio-refresh.service'].includes('TODO_UNRESOLVED'), 'refresh command is still unknown');

// Unresolved units must be marked with the exact token the installer greps for, and must
// name what they need — a bare TODO teaches nobody anything.
for (const f of units) {
  if (!body[f].includes('TODO_UNRESOLVED')) continue;
  const block = body[f].slice(body[f].indexOf('TODO_UNRESOLVED'), body[f].indexOf('TODO_UNRESOLVED') + 400);
  assert.match(block, /(ExecStart|command|binary|model|port|which)/i, `${f}: TODO must say what is missing`);
}

// The installer copies and reloads; it must never enable or start anything.
assert.match(installer, /set -euo pipefail/);
assert.match(installer, /systemctl --user daemon-reload/);
assert.doesNotMatch(installer, /systemctl --user (enable|start|restart)\b[^\n]*$[\s\S]*?^\s*systemctl --user (enable|start)/m);
const executed = installer.split('\n').filter((l) => /^\s*systemctl --user (enable|start|restart)/.test(l));
assert.deepEqual(executed, [], 'installer must print enable/start commands, never run them');
assert.match(installer, /--dry-run/);
assert.match(installer, /TODO_UNRESOLVED/);
assert.match(installer, /it drives \$target/, 'a timer whose service is skipped must be skipped');

// The one launchd unit that must never exist here.
assert.ok(!units.some((f) => /optiq/i.test(f)), 'optiq-swap-proxy belongs to another project');

console.log(`PASS ${units.length} units are user-scoped, loopback-safe and provenance-labelled`);
console.log('PASS relay unit is ready, pins the port, binds nothing public');
console.log('PASS warm-up is a oneshot ordered onto the tts server, not a daemon');
console.log('PASS refresh maps launchd StartInterval onto a persistent timer + oneshot');
console.log('PASS unresolved units name what they need; installer starts nothing');
console.log('ALL SYSTEMD UNIT TESTS PASSED');
