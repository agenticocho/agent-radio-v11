'use strict';
// The opt-in Agent tier: one command provisions it, it refuses before changing
// anything, it verifies a download by digest, and it never turns anything on at
// boot. Tier 1 (./run.sh) must not depend on any of this.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const installer = fs.readFileSync(path.join(root, 'install-agent.sh'), 'utf8');
const uninstaller = fs.readFileSync(path.join(root, 'uninstall-agent.sh'), 'utf8');
const unitsInstaller = fs.readFileSync(path.join(root, 'linux', 'install-units.sh'), 'utf8');

// ── static: the shape of the installer ───────────────────────────────────────
assert.match(installer, /^#!\/usr\/bin\/env bash/);
assert.match(installer, /set -euo pipefail/);

// No pipes of the form "curl … | bash/sh": the installer must run, not execute
// someone else's script.
assert.doesNotMatch(installer, /curl[^\n|]*\|\s*(ba)?sh/);
// sudo may appear only as guidance printed for the user to run. Nothing executes it.
const executedSudo = installer.split('\n').filter((l) => /^\s*sudo\s/.test(l));
assert.deepEqual(executedSudo, [], 'sudo is printed for the user, never executed');

// Nothing is enabled at boot: start-now is the whole of it.
assert.match(installer, /systemctl --user start/);
assert.doesNotMatch(installer, /systemctl --user enable/);
assert.doesNotMatch(installer, /--now\b/, 'enable --now would install a boot hook');

// Preflight covers the five refusals the card names, each with a fix line.
for (const [label, needle] of [
  ['node', 'Node.js'],
  ['python', 'Python'],
  ['systemd', 'systemd --user'],
  ['disk', 'GB free'],
  ['ram', 'GB RAM'],
]) {
  assert.ok(installer.includes(needle), `preflight must check ${label}`);
}
assert.match(installer, /fix: /);
assert.match(installer, /Nothing was installed or changed/);

// The pinned digests are constants, not lookups: verification is the point.
const digests = [...installer.matchAll(/^[A-Z_]+_SHA="([0-9a-f]{64})"$/gm)].map((m) => m[1]);
assert.equal(digests.length, 3, 'spark, neutts and llama.cpp are all pinned');
assert.equal(new Set(digests).size, 3, 'the three pins are distinct files');
const sizes = [...installer.matchAll(/^[A-Z_]+_BYTES=([0-9]{6,})$/gm)].map((m) => m[1]);
assert.equal(sizes.length, 3, 'each pinned file has a size too');

// Resumable, and a mismatch refuses rather than continuing.
assert.match(installer, /curl[^\n]*-C -/, 'downloads resume');
assert.match(installer, /sha256sum/, 'downloads are checked by digest');

// The catalog comes from run.sh, not from a second implementation.
assert.match(installer, /run\.sh --catalog-only/);
assert.doesNotMatch(installer, /node tools\/build-catalog\.mjs/, 'no parallel catalog path');
assert.match(fs.readFileSync(path.join(root, 'run.sh'), 'utf8'), /--catalog-only/);

// The units are rewritten to this checkout, because the shipped ones name the
// reference host's path.
assert.match(unitsInstaller, /%h\/workspace\/dj\/agent-radio/);
assert.match(unitsInstaller, /sed "s\|%h\/workspace\/dj\/agent-radio\|/);

// All three back ends are verified before a browser is opened.
for (const port of ['4211', '8091', '19081']) {
  assert.ok(installer.includes(port), `the installer waits for :${port}`);
}
assert.ok(installer.indexOf('/health') < installer.indexOf('step_open'),
  'health checks precede opening the page');

// The desktop entry must work whether or not the Agent tier's unit is running:
// a second `run.sh` on a live port opens the page instead of dying on EADDRINUSE.
const launcher = fs.readFileSync(path.join(root, 'run.sh'), 'utf8');
assert.match(launcher, /already running/, 'run.sh opens the running instance');
assert.match(launcher, /Path=\$HERE/, 'the desktop entry has an absolute working directory');

// ── behavioral helpers ───────────────────────────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-install-test-'));
const run = (args, env = {}) => spawnSync('bash', [path.join(root, 'install-agent.sh'), ...args], {
  cwd: root,
  encoding: 'utf8',
  timeout: 120000,
  env: { ...process.env, ...env },
});

// A venv that satisfies the readiness probe without being one: the tests below
// are about the steps after provisioning, not about a 6.5 GB pip run.
function fakeVenv(stateDir) {
  const bin = path.join(stateDir, 'venv', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'python'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}

// install-agent.sh provisions systemd USER units: Linux only, by design. On any other
// host the honest expectation is a refusal that says so, not a suite run against a
// platform the installer does not target. Assert that refusal - and assert it does not
// invent a RAM figure for a host it cannot measure, which it used to ("0 GB RAM" on a
// 32 GB Mac).
if (process.platform !== 'linux') {
  const state = path.join(tmp, 'nonlinux-state');
  const out = run(['--dry-run'], {
    AGENT_RADIO_STATE_DIR: state,
    AGENT_RADIO_MODELS_DIR: path.join(tmp, 'nonlinux-models'),
  });
  const text = `${out.stdout}${out.stderr}`;
  assert.equal(out.status, 1, `a non-Linux host must be refused with exit 1 (got ${out.status}): ${text}`);
  assert.match(text, /systemd/i, 'the refusal must name systemd as the reason');
  assert.match(text, /run\.sh/, 'and point at the path that does work here');
  assert.doesNotMatch(text, /0 GB RAM/, 'the RAM probe must not report 0 GB on a host it cannot measure');
  assert.ok(!fs.existsSync(state), 'a refusal must not create the state directory');
  console.log(`PASS non-Linux (${process.platform}): refused, named systemd and ./run.sh, invented no RAM figure`);
  process.exit(0);
}

// 1. --dry-run changes nothing.
{
  const state = path.join(tmp, 'dry-state');
  const out = run(['--dry-run'], { AGENT_RADIO_STATE_DIR: state, AGENT_RADIO_MODELS_DIR: path.join(tmp, 'dry-models') });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /Would do/);
  assert.ok(!fs.existsSync(state), 'a dry run must not create the state directory');
  console.log('PASS --dry-run plans and creates nothing');
}

// 2. A preflight failure refuses, names the fix, and stops before any change.
{
  const stub = path.join(tmp, 'stub-node');
  fs.mkdirSync(stub, { recursive: true });
  fs.writeFileSync(path.join(stub, 'node'),
    '#!/bin/sh\ncase "$1" in --version) echo v16.20.2 ;; -p) echo 16 ;; esac\n', { mode: 0o755 });
  const state = path.join(tmp, 'refuse-state');
  const out = run([], {
    PATH: `${stub}:${process.env.PATH}`,
    AGENT_RADIO_STATE_DIR: state,
    AGENT_RADIO_MODELS_DIR: path.join(tmp, 'refuse-models'),
  });
  assert.equal(out.status, 1, 'a failed preflight exits non-zero');
  const said = `${out.stdout}\n${out.stderr}`;
  assert.match(said, /Node\.js 16 is too old/);
  assert.match(said, /fix: sudo apt install -y nodejs/);
  assert.match(said, /Nothing was installed or changed/);
  assert.ok(!fs.existsSync(state), 'nothing was provisioned');
  console.log('PASS a preflight failure prints the one command and changes nothing');
}

// 3. A corrupt download is refused by name instead of loading into a server.
{
  const state = path.join(tmp, 'corrupt-state');
  const models = path.join(tmp, 'corrupt-models');
  fakeVenv(state);
  const dest = path.join(models, 'spark-x2.6', 'Spark-X2.6-4B-Q4_K_M.gguf');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const bytes = Number(installer.match(/^SPARK_BYTES=([0-9]+)$/m)[1]);
  // The right size, the wrong bytes: exactly what an interrupted-then-patched
  // file looks like, and what a size check alone would wave through.
  const fd = fs.openSync(dest, 'w');
  fs.ftruncateSync(fd, bytes);
  fs.closeSync(fd);
  const out = run(['--no-open'], { AGENT_RADIO_STATE_DIR: state, AGENT_RADIO_MODELS_DIR: models });
  assert.equal(out.status, 5, `expected the corruption refusal, got ${out.status}: ${out.stderr}`);
  assert.match(out.stderr, /Spark-X2\.6 Q4_K_M is corrupt/);
  assert.ok(out.stderr.includes(dest), 'the refusal names the file');
  assert.match(out.stderr, /sha256/);
  assert.ok(fs.existsSync(dest), 'the evidence is left where the user can see it');
  console.log('PASS a corrupt model is refused by name, before any server starts');
}

// 4. Without the Hugging Face token the gate is one sentence, not a stack trace.
{
  const state = path.join(tmp, 'gate-state');
  const models = path.join(tmp, 'gate-models');
  fakeVenv(state);
  const stub = path.join(tmp, 'stub-curl');
  fs.mkdirSync(stub, { recursive: true });
  // curl -f on a gated repo exits 22 and prints the status; -w '%{http_code}'
  fs.writeFileSync(path.join(stub, 'curl'), '#!/bin/sh\necho 401\nexit 22\n', { mode: 0o755 });
  const out = run(['--no-open'], {
    PATH: `${stub}:${process.env.PATH}`,
    AGENT_RADIO_STATE_DIR: state,
    AGENT_RADIO_MODELS_DIR: models,
    HF_TOKEN: '',
    HF_HOME: path.join(tmp, 'no-token'),
  });
  assert.equal(out.status, 4, `expected the gate exit, got ${out.status}: ${out.stderr}`);
  const said = `${out.stdout}\n${out.stderr}`;
  assert.match(said, /huggingface\.co\/XHToken\/Spark-X2\.6-4B-GGUF/);
  assert.match(said, /Agree and access repository/);
  assert.match(said, /huggingface-cli login/);
  assert.doesNotMatch(said, /Traceback/, 'no stack trace');
  console.log('PASS the gated model fails with the URL and the login command');
}

// 5. The uninstaller is explicit about what it keeps.
{
  const out = spawnSync('bash', [path.join(root, 'uninstall-agent.sh'), '--dry-run'], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, AGENT_RADIO_STATE_DIR: path.join(tmp, 'un-state'), AGENT_RADIO_MODELS_DIR: path.join(tmp, 'un-models') },
  });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /pure would: systemctl --user stop agent-radio-relay\.service|would: systemctl --user stop/);
  assert.match(out.stdout, /Left alone on purpose/);
  assert.match(out.stdout, /\.\/run\.sh/);
  for (const unit of ['agent-radio-relay.service', 'agent-radio-tts.service', 'agent-radio-jang.service']) {
    assert.ok(uninstaller.includes(unit), `uninstall removes ${unit}`);
  }
  assert.match(uninstaller, /agent-radio-runtime-controller\.path/);
  console.log('PASS uninstall removes the units and says what it left alone');
}

console.log('ALL INSTALL-AGENT TESTS PASSED');
