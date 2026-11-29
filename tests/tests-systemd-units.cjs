'use strict';
// systemd unit contract: user-scoped, loopback-bound, nothing auto-started, and no unit
// pretending to be complete when its command line is still unknown.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const dir = path.join(root, 'linux', 'systemd');
const installer = fs.readFileSync(path.join(root, 'linux', 'install-units.sh'), 'utf8');
const units = fs.readdirSync(dir).filter((f) => /\.(service|timer|path)$/.test(f)).sort();
assert.ok(units.length >= 6, `expected the unit set, found ${units.length}`);

const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const body = Object.fromEntries(units.map((f) => [f, read(f)]));

for (const f of units) {
  const text = body[f];
  assert.match(text, /^\[Unit\]/m, `${f}: missing [Unit]`);
  const main = f.endsWith('.timer') ? /^\[Timer\]$/m : f.endsWith('.path') ? /^\[Path\]$/m : /^\[Service\]$/m;
  assert.match(text, main, `${f}: missing main section`);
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

// The voice unit is the runtime controller's stop target: a placeholder here would be a
// killswitch with nothing to stop, and an invented command line would start a server that
// answers nothing.
const tts = body['agent-radio-tts.service'];
assert.doesNotMatch(tts, /TODO_UNRESOLVED/, 'the tts unit runs a server that exists');
assert.doesNotMatch(tts, /REPLACE_ME/, 'no placeholder survives in an installable unit');
assert.match(tts, /^ExecStart=%h\/workspace\/dj\/agent-radio\/linux\/tts-server\/agent-radio-neutts-server$/m,
  'the unit runs the repository\'s NeuTTS server, not a path outside it');
assert.match(tts, /^Environment=AGENT_RADIO_NEUTTS_DIR=%h\/models\/neutts-2e-gguf$/m,
  'the model directory is resolved from a documented variable, never guessed');
assert.match(tts, /^Environment=AGENT_RADIO_NEUTTS_PORT=8091$/m, 'port pinned, not inherited');
assert.match(tts, /^CPUAffinity=0-5$/m, 'six cores, leaving six for the relay, the text engine and the refresh job');
assert.match(tts, /^Restart=on-failure$/m, 'a crashed voice is restarted; a stopped one is not');
// The history of the retired engine is kept in comments on purpose; what must not mention it is
// any line systemd actually executes.
const ttsDirectives = tts.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
assert.ok(!ttsDirectives.some((l) => /kokoro/i.test(l)),
  'the retired engine must not survive in an executable line');

// The text engine is the other half of the runtime (contract §8). It is no longer a placeholder:
// the three facts the launchd unit never stated are answered in its wrapper, so a TODO here would
// mean the pair was half-built.
const jang = body['agent-radio-jang.service'];
assert.doesNotMatch(jang, /TODO_UNRESOLVED|REPLACE_ME/, 'the narration unit starts a real engine');
assert.match(jang, /^ExecStart=%h\/workspace\/dj\/agent-radio\/linux\/narration\/spark-server\.sh$/m,
  'the unit runs the repository\'s wrapper');
assert.match(jang, /^Environment=AGENT_RADIO_JANG_PORT=19081$/m,
  'port pinned to the one the shipped page\'s bridge already expects');
assert.match(jang, /^CPUAffinity=6-11$/m, 'the two engines do not share cores');
assert.match(jang, /^Restart=on-failure$/m);

// Both engines and their ports are the set the runtime controller confirms against.
const controllerSrc = fs.readFileSync(path.join(root, 'linux', 'runtime-controller',
  'agent-radio-runtime-controller.cjs'), 'utf8');
assert.match(controllerSrc, /unit: 'agent-radio-jang\.service', port: 19081/,
  'the controller stops the text engine the unit defines');
assert.match(controllerSrc, /unit: 'agent-radio-tts\.service', port: 8091/,
  'and the voice engine the unit defines');

// The controller's activation half: a .path unit, and the timer that re-activates a bounded drain.
const rcPath = body['agent-radio-runtime-controller.path'];
assert.match(rcPath, /^DirectoryNotEmpty=%h\/\.local\/state\/agent-radio\/runtime-controller\/requests$/m,
  'the trigger watches the directory the relay writes');
assert.match(rcPath, /^Unit=agent-radio-runtime-controller\.service$/m);
assert.match(rcPath, /^WantedBy=default\.target$/m, 'the .path unit is where the oneshot is enabled');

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

// The installer's own report, which is the acceptance criterion: the units the killswitch needs
// are installable, and nothing whose command line is still unknown pretends otherwise.
const dry = spawnSync(path.join(root, 'linux', 'install-units.sh'), ['--dry-run'], { encoding: 'utf8' });
assert.equal(dry.status, 0, `install-units.sh --dry-run failed: ${dry.stderr}`);
for (const name of ['agent-radio-tts.service', 'agent-radio-runtime-controller.service', 'agent-radio-runtime-controller.path']) {
  assert.match(dry.stdout, new RegExp(`WOULD INSTALL {2}${name.replace('.', '\\.')}`),
    `${name} must be installable — a SKIP here means its command line is still a placeholder`);
  assert.doesNotMatch(dry.stdout, new RegExp(`SKIP {2}${name.replace('.', '\\.')}`), `${name} must not be skipped`);
}
assert.match(dry.stdout, /SKIP {2}agent-radio-refresh\.timer — it drives agent-radio-refresh\.service/,
  'a timer whose service is skipped must still be skipped with it');

console.log(`PASS ${units.length} units are user-scoped, loopback-safe and provenance-labelled`);
console.log('PASS relay unit is ready, pins the port, binds nothing public');
console.log('PASS warm-up is a oneshot ordered onto the tts server, not a daemon');
console.log('PASS tts unit has a real command line, a resolved model directory and no marker');
console.log('PASS the controller and its .path unit are installable; a skipped service still skips its timer');
console.log('PASS refresh maps launchd StartInterval onto a persistent timer + oneshot');
console.log('PASS unresolved units name what they need; installer starts nothing');
console.log('ALL SYSTEMD UNIT TESTS PASSED');
