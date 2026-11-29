'use strict';
// Runtime controller contract test — the two obligations that make a stop mean "stopped".
//
//   drain      : three requests queued before one invocation -> three responses, requests/ empty
//   sweep      : a file left in processing/ -> an `interrupted` answer under THAT file's nonce
//   terminal   : no response file exists while the verb is still running
//
// Each obligation is also asserted to FAIL against a deliberately broken consumer (a one-shot
// consumer, a consumer that ignores processing/, a consumer that claims success before acting).
// An obligation whose assertion cannot be made to fail is not testing the obligation, so those
// negative controls run on every invocation rather than being a story in a commit message.
//
// Offline, no services, nothing installed, nothing started. Runs in throwaway directories.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const CONSUMER_PATH = path.join(root, 'linux', 'runtime-controller', 'agent-radio-runtime-controller.cjs');
const CONTRACT_PATH = path.join(root, 'linux', 'RUNTIME-CONTROLLER-CONTRACT.md');
const RELAY_PATH = path.join(root, 'app', 'agent-radio-relay-v11.2.js');
const UNIT_PATH = path.join(root, 'linux', 'systemd', 'agent-radio-runtime-controller.service');
const REQUEST_NAME = /^req-([0-9a-f]{32})\.json$/;

// Recipe tokens the contract and the skeleton must never contain. Reconciled: the two that name a
// real bypass mechanism are kept, plus escalation; a phrase like "without the relay" is NOT here
// because the contract's whole argument is that the killswitch does not go through the relay, so
// forbidding that wording bans the correct sentence.
const LEAK_TOKENS = [/bypass/i, /kickstart/i, /disable.{0,20}authoriz/i, /^\s*(?:sudo|pkexec)\b/m];

const consumer = require(CONSUMER_PATH);
assert.equal(typeof consumer.createRuntimeController, 'function',
  'the consumer must expose createRuntimeController({dirs, runVerb}) so the obligations are testable in-process');

// ── harness ──────────────────────────────────────────────────────────────────
const made = [];
const failures = [];

function stateDirs() {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-radio-rc-'));
  made.push(stateDir);
  const dirs = {
    stateDir,
    requests: path.join(stateDir, 'requests'),
    responses: path.join(stateDir, 'responses'),
    processing: path.join(stateDir, 'processing'),
  };
  for (const d of [dirs.requests, dirs.responses, dirs.processing]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  return dirs;
}

const nonceFor = (seed) => crypto.createHash('sha256').update(`runtime-controller:${seed}`).digest('hex').slice(0, 32);
const requestName = (nonce) => `req-${nonce}.json`;

function writeRequest(dirs, nonce, verb, extra = {}) {
  const body = { nonce, verb, ...extra };
  fs.writeFileSync(path.join(dirs.requests, requestName(nonce)), JSON.stringify(body), { mode: 0o600 });
}

const responseFiles = (dirs) => fs.readdirSync(dirs.responses).filter((f) => f.endsWith('.json')).sort();

function readResponse(dirs, nonce) {
  const file = path.join(dirs.responses, `resp-${nonce}.json`);
  assert.ok(fs.existsSync(file), `expected responses/resp-${nonce}.json, found [${responseFiles(dirs).join(', ') || 'nothing'}]`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const okVerb = async () => ({ ok: true, runtime: 'stopped' });

async function waitFor(predicate, ms, message) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(message);
}

async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failures.push({ name, error: e });
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

// ── the real consumer, as the unit would run it ──────────────────────────────
const runConsumer = (dirs, opts) => consumer
  .createRuntimeController({ dirs, runVerb: opts && opts.runVerb ? opts.runVerb : okVerb, log: () => {} })
  .runOnce();

// ── obligation 1: drain ──────────────────────────────────────────────────────
// The .path unit with DirectoryNotEmpty= is edge-triggered: three files landing at once are ONE
// trigger. A consumer that services one per invocation strands the other two.
async function drainScenario(run, label) {
  const dirs = stateDirs();
  const nonces = [1, 2, 3].map(nonceFor);
  for (const n of nonces) writeRequest(dirs, n, 'requestStop');
  await run(dirs, { runVerb: okVerb });

  const files = responseFiles(dirs);
  assert.equal(files.length, 3,
    `drain (${label}): one invocation must answer all three queued requests, answered ${files.length} — a consumer that services one per invocation answers 1 here and strands the rest`);

  const answered = files.map((f) => JSON.parse(fs.readFileSync(path.join(dirs.responses, f), 'utf8')).nonce).sort();
  assert.deepEqual(answered, [...nonces].sort(), `drain (${label}): answer every nonce exactly once, got [${answered.join(', ')}]`);
  for (const n of nonces) assert.equal(readResponse(dirs, n).result.ok, true, `drain (${label}): nonce ${n} must be answered ok`);

  assert.deepEqual(fs.readdirSync(dirs.requests), [],
    'drain: requests/ must be empty when the consumer exits, or the directory never empties and the .path unit never re-triggers');
  assert.deepEqual(fs.readdirSync(dirs.processing), [],
    'drain: a completed transaction must not be left in processing/, or the next start reports a finished stop as interrupted');
  return dirs;
}

// ── the drain's ceiling ──────────────────────────────────────────────────────
// A drain with no ceiling under a writer that never stops is a spin: it starves everything
// behind it. The bound must be visible as "one activation CANNOT finish the queue", or the test
// is asserting the drain and not the bound.
async function boundScenario(run, label) {
  const dirs = stateDirs();
  const total = 40;
  const nonces = Array.from({ length: total }, (_, i) => nonceFor(`bound-${i}`));
  for (const n of nonces) writeRequest(dirs, n, 'requestStatus');

  await run(dirs, { runVerb: okVerb });
  const firstPass = responseFiles(dirs).length;
  const leftAfterFirst = fs.readdirSync(dirs.requests).filter((n) => REQUEST_NAME.test(n)).length;
  assert.equal(firstPass, consumer.MAX_CLAIMS_PER_ACTIVATION,
    `bound (${label}): one activation must stop at ${consumer.MAX_CLAIMS_PER_ACTIVATION}, answered ${firstPass})`);
  assert.equal(leftAfterFirst, total - consumer.MAX_CLAIMS_PER_ACTIVATION,
    `bound (${label}): the remainder must be left in requests/, left ${leftAfterFirst}`);
  assert.notEqual(firstPass, total, `bound (${label}): one activation must not be able to finish ${total}`);

  await run(dirs, { runVerb: okVerb });
  assert.equal(responseFiles(dirs).length, total,
    `bound (${label}): the next activation takes the rest, total answered ${responseFiles(dirs).length}`);
  assert.deepEqual(fs.readdirSync(dirs.requests), [], 'bound: two activations drain the queue');
  assert.deepEqual(fs.readdirSync(dirs.processing), [], 'bound: nothing left claimed');
  return dirs;
}

// ── obligation 2: sweep ──────────────────────────────────────────────────────
// A file in processing/ means a transaction that never reached terminal state. Silence there is
// indistinguishable from a request nobody answered, against a relay that waits 300 s.
async function sweepScenario(run, label) {
  const dirs = stateDirs();
  const nonce = nonceFor('sweep');
  writeRequest(dirs, nonce, 'requestStop');
  fs.renameSync(path.join(dirs.requests, requestName(nonce)), path.join(dirs.processing, requestName(nonce))); // crashed mid-transaction

  const executed = [];
  await run(dirs, { runVerb: async (verb) => { executed.push(verb); return { ok: true }; } });

  const file = path.join(dirs.responses, `resp-${nonce}.json`);
  assert.ok(fs.existsSync(file),
    `sweep (${label}): a file in processing/ at start must be answered — a consumer that ignores processing/ writes nothing, and the operator cannot tell a crashed stop from a request nobody made`);

  const body = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(body.nonce, nonce, "sweep: the answer must carry the file's OWN nonce, not a fresh one");
  assert.equal(body.result.ok, false, 'sweep: an interrupted transaction must not be reported as a success');
  assert.equal(body.result.reason_category, 'interrupted', 'sweep: the reason category is the contract\'s fixed vocabulary');
  assert.deepEqual(executed, [], 'sweep: an interrupted transaction is reported, never re-executed');
  assert.deepEqual(fs.readdirSync(dirs.processing), [], 'sweep: the swept file must be removed, or every start repeats the same answer');
}

// ── obligation 3: terminal state ─────────────────────────────────────────────
// The relay unlinks the first matching response and returns it. There is no correction channel,
// so a file written before the verb returns says "stopped" about a process that may still run.
async function terminalScenario(run, label) {
  const dirs = stateDirs();
  const nonce = nonceFor('terminal');
  writeRequest(dirs, nonce, 'requestStop');

  let release;
  const gate = new Promise((r) => { release = r; });
  let entered = false;
  const runVerb = async () => { entered = true; await gate; return { ok: true, runtime: 'stopped' }; };

  const done = Promise.resolve(run(dirs, { runVerb }));
  await waitFor(() => entered, 3000, `terminal (${label}): the verb function was never reached`);
  const during = responseFiles(dirs);
  release();
  await done;

  assert.equal(during.length, 0,
    `terminal (${label}): ${during.length} response file(s) existed while the verb was still running — a response written before the verb returns is a claim about the future`);
  assert.equal(responseFiles(dirs).length, 1, `terminal (${label}): exactly one response after the verb returns`);
}

// ── deliberately broken consumers: the proof the assertions can fail ─────────
// Serviced one request per invocation. The defect the drain obligation exists for.
async function oneShotConsumer(dirs, opts) {
  const ctl = consumer.createRuntimeController({ dirs, runVerb: opts.runVerb, log: () => {} });
  ctl.ensureDirs();
  const names = fs.readdirSync(dirs.requests).filter((n) => REQUEST_NAME.test(n)).sort();
  if (names[0]) await ctl.serviceOne(names[0]);
}

// Drains requests/ but never looks at processing/. The defect the sweep obligation exists for.
async function sweeplessConsumer(dirs, opts) {
  const ctl = consumer.createRuntimeController({ dirs, runVerb: opts.runVerb, log: () => {} });
  ctl.ensureDirs();
  await ctl.drain();
}

// Answers first, acts second. The defect the terminal-state rule exists for.
async function optimisticConsumer(dirs, opts) {
  const name = fs.readdirSync(dirs.requests).find((n) => REQUEST_NAME.test(n));
  const nonce = REQUEST_NAME.exec(name)[1];
  fs.writeFileSync(path.join(dirs.responses, `resp-${nonce}.json`),
    JSON.stringify({ nonce, result: { ok: true, runtime: 'stopped' } }), { mode: 0o600 });
  await opts.runVerb('requestStop', { nonce });
}

// ── the suite ────────────────────────────────────────────────────────────────
(async () => {
  await check('drain: three queued requests are answered by one invocation', () => drainScenario(runConsumer, 'consumer'));
  await check('bound: forty queued requests need two activations, never one', () => boundScenario(runConsumer, 'consumer'));
  await check('drain: the assertion rejects a one-shot consumer', () =>
    assert.rejects(() => drainScenario(oneShotConsumer, 'one-shot control'), /answered 1/,
      'the drain assertion must fail for a consumer that services one request per invocation'));

  await check('sweep: a file left in processing/ is answered "interrupted" under its own nonce', () => sweepScenario(runConsumer, 'consumer'));
  await check('sweep: the assertion rejects a consumer that ignores processing/', () =>
    assert.rejects(() => sweepScenario(sweeplessConsumer, 'no-sweep control'), /must be answered/,
      'the sweep assertion must fail for a consumer that never reads processing/'));

  await check('terminal: no response exists before the verb returns', () => terminalScenario(runConsumer, 'consumer'));
  await check('terminal: the assertion rejects a consumer that answers before acting', () =>
    assert.rejects(() => terminalScenario(optimisticConsumer, 'optimistic control'), /claim about the future/,
      'the terminal-state assertion must fail for a consumer that writes its answer first'));

  // Sweeping is a claim that nothing is in flight, so a second consumer may never make it while a
  // first one owns processing/ — that is why the sweep and the lock travel together.
  await check('lock: a second consumer never sweeps a transaction the first one still owns', async () => {
    const dirs = stateDirs();
    const nonce = nonceFor('lock');
    writeRequest(dirs, nonce, 'requestStop');

    let release;
    const gate = new Promise((r) => { release = r; });
    let entered = false;
    const first = consumer.createRuntimeController({
      dirs,
      runVerb: async () => { entered = true; await gate; return { ok: true, runtime: 'stopped' }; },
      log: () => {},
    }).runOnce();
    await waitFor(() => entered, 3000, 'the first consumer never reached the verb');
    assert.equal(fs.readdirSync(dirs.processing).length, 1, 'the in-flight transaction is claimed in processing/');

    const second = await consumer.createRuntimeController({ dirs, runVerb: okVerb, log: () => {} }).runOnce();
    assert.equal(second.skipped, true, 'a second consumer must exit without sweeping');
    assert.equal(responseFiles(dirs).length, 0, "the second consumer must not answer the first consumer's in-flight transaction");

    release();
    await first;
    assert.equal(readResponse(dirs, nonce).result.ok, true, 'the owner answers its own transaction');
  });

  // Refusals: on this host there is no voice unit, so every verb must refuse honestly rather than
  // report a success it did not perform. This runs the consumer's real (unstubbed) verb.
  await check('refusal: every verb refuses with no_voice_unit while no Linux voice exists', async () => {
    const dirs = stateDirs();
    const verbs = ['status', 'requestStart', 'requestStop'];
    for (const verb of verbs) writeRequest(dirs, nonceFor(`refuse:${verb}`), verb);
    await consumer.createRuntimeController({ dirs, log: () => {} }).runOnce(); // no injected verb: the real stub
    for (const verb of verbs) {
      const body = readResponse(dirs, nonceFor(`refuse:${verb}`));
      assert.equal(body.nonce, nonceFor(`refuse:${verb}`));
      assert.equal(body.result.ok, false, `${verb} must not report success while there is nothing to act on`);
      assert.equal(body.result.reason_category, 'no_voice_unit', `${verb} must name the refusal category`);
    }
    assert.deepEqual(fs.readdirSync(dirs.requests), [], 'a refused request is still answered and drained');
  });

  await check('schema: extra fields, unknown verbs and uncorrelatable names are all closed out', async () => {
    const dirs = stateDirs();
    const extra = nonceFor('extra'), unknown = nonceFor('unknown'), oversized = nonceFor('oversize');
    writeRequest(dirs, extra, 'requestStop', { command: 'rm -rf /' });        // a smuggled field
    writeRequest(dirs, unknown, 'restart');                                   // not one of the three verbs
    fs.writeFileSync(path.join(dirs.requests, requestName(oversized)), 'x'.repeat(8192), { mode: 0o600 });
    fs.writeFileSync(path.join(dirs.requests, 'notes.txt'), 'not a request', { mode: 0o600 });
    await runConsumer(dirs, {});

    assert.equal(readResponse(dirs, extra).result.reason_category, 'malformed_request', 'an extra field is malformed, never ignored');
    assert.equal(readResponse(dirs, unknown).result.reason_category, 'unsupported_verb', 'the verb vocabulary is closed');
    assert.equal(readResponse(dirs, oversized).result.reason_category, 'malformed_request', 'the body cap is the relay\'s 4096 bytes');
    assert.deepEqual(fs.readdirSync(dirs.requests), [], 'a file that cannot be correlated must not park the directory full');
  });

  await check('contract: names the verb set, both nonce regimes, the 300 s wait, and the obligations', async () => {
    const text = fs.readFileSync(CONTRACT_PATH, 'utf8');
    for (const line of [':85', ':133', ':194', ':208', ':210']) {
      assert.ok(text.includes(line), `contract must name relay line ${line} so drift is visible`);
    }
    for (const term of ['status', 'requestStop', 'requestStart', '24', '16', '300 000', 'DirectoryNotEmpty=', 'interrupted', 'terminal state']) {
      assert.ok(text.includes(term), `contract must define ${term}`);
    }
  });

  await check('contract: states the refusal and narrates no route around the relay', async () => {
    const text = fs.readFileSync(CONTRACT_PATH, 'utf8');
    assert.match(text, /no supported non-browser path/i, 'the refusal is part of the interface');
    for (const leak of LEAK_TOKENS) {
      assert.doesNotMatch(text, leak, `a way round the relay's authorization is a how-to, not an interface (${leak})`);
    }
  });

  await check('consumer: the verb is a single stub with no process control anywhere in the file', async () => {
    const src = fs.readFileSync(CONSUMER_PATH, 'utf8');
    assert.match(src, /function performRuntimeVerb/, 'the one seam the day a voice lands');
    assert.match(src, /no_voice_unit/, 'the refusal the stub implements today');
    assert.match(src, /AGENT_RADIO_RUNTIME_REQUEST_DIR/, 'the consumer must read the relay\'s own directory names');
    assert.doesNotMatch(src, /require\(['"](?:node:)?child_process['"]\)/,
      'a skeleton that can spawn a process can stop the wrong thing; the verb is stubbed on purpose');
    for (const leak of LEAK_TOKENS) assert.doesNotMatch(src, leak, `no recipe in the skeleton (${leak})`);
  });

  // The relay's half is frozen. These line numbers are the ones the contract quotes.
  await check('relay: the shipped lines the contract agrees with are still there', async () => {
    const relay = fs.readFileSync(RELAY_PATH, 'utf8').split('\n');
    const at = (n) => relay[n - 1] || '';
    assert.match(at(85), /AGENT_RADIO_RUNTIME_NONCE_TTL_MS = 30_000/, ':85 browser nonce TTL');
    assert.match(at(87), /AGENT_RADIO_RUNTIME_WAIT_MS[\s\S]*300000/, ':87 the 300 s wait');
    assert.match(at(133), /crypto\.randomBytes\(16\)/, ':133 16-byte correlation nonce');
    assert.match(at(134), /'req-' \+ nonce \+ '\.json'/, ':134 request filename');
    assert.match(at(137), /writeFile\(tmpPath, JSON\.stringify\(\{ nonce, verb \}\)/, ':137 request body is {nonce, verb} only');
    assert.match(at(153), /'resp-' \+ nonce \+ '\.json'/, ':153 response filename the consumer must match');
    assert.match(at(161), /parsed\.nonce !== nonce/, ':161 a mismatched response is silence, not an error');
    assert.match(at(164), /unlink/, ':164 the relay deletes the response it accepted');
    assert.match(at(188), /Object\.keys\(body\)\.length/, ':188 the relay refuses extra fields');
    assert.match(at(189), /unexpected_fields/, ':189 and names the refusal');
    assert.match(at(194), /crypto\.randomBytes\(24\)/, ':194 24-byte browser nonce');
    assert.match(at(204), /verb !== 'status'/, ':204 only status is exempt from the browser nonce');
    assert.match(at(208), /missing_or_invalid_nonce/, ':208 403');
    assert.match(at(210), /nonce_expired/, ':210 410');
    assert.match(at(231), /agentRadioRuntimeReply\(res, 200, response\.result\)/, ':231 result is the browser body');
  });

  // Nothing may become installable this turn: the consumer exists, but its verb stops nothing.
  await check('unit: still skipped by the installer, still oneshot, still no Restart= or WantedBy=', async () => {
    const unit = fs.readFileSync(UNIT_PATH, 'utf8');
    assert.match(unit, /^Type=oneshot$/m);
    assert.doesNotMatch(unit, /^Restart=/m, 'systemd refuses Restart= on a oneshot');
    assert.doesNotMatch(unit, /^WantedBy=/m, 'a path-activated oneshot is enabled through its .path unit');
    assert.ok(unit.includes('TODO_UNRESOLVED'), 'the unit stays uninstallable while the verb refuses');

    const dry = spawnSync(path.join(root, 'linux', 'install-units.sh'), ['--dry-run'], { encoding: 'utf8' });
    assert.equal(dry.status, 0, `install-units.sh --dry-run failed: ${dry.stderr}`);
    assert.match(dry.stdout, /SKIP {2}agent-radio-runtime-controller\.service — command line not yet known/,
      'the controller must still be skipped: making it installable this turn would mean guessing');
  });

  await check('unit: systemd-analyze complains about the placeholder and nothing else', async () => {
    const analyze = spawnSync('systemd-analyze', ['--user', 'verify', UNIT_PATH], { encoding: 'utf8' });
    if (analyze.error) { console.log('     skip: systemd-analyze not available on this host'); return; }
    const lines = `${analyze.stdout}${analyze.stderr}`.split('\n').filter((l) => l.includes('agent-radio-runtime-controller'));
    assert.ok(lines.length >= 1, 'the placeholder command is expected to be reported');
    for (const line of lines) {
      assert.match(line, /\/home\/REPLACE_ME\//, `unexpected diagnostic from the unit: ${line.trim()}`);
    }
  });

  for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }

  if (failures.length) {
    console.log('');
    for (const f of failures) console.log(`--- ${f.name}\n${f.error.stack || f.error.message}\n`);
    console.log(`${failures.length} RUNTIME CONTROLLER TEST(S) FAILED`);
    process.exit(1);
  }
  console.log('PASS drain: one invocation answers every queued request and leaves requests/ empty');
  console.log('PASS sweep: an interrupted transaction is answered under its own nonce, not re-executed');
  console.log('PASS terminal: the answer is written after the verb returns, never before');
  console.log('PASS each obligation fails when a consumer breaks it (three negative controls)');
  console.log('PASS refusals, schema, contract and relay line agreement, unit still uninstallable');
  console.log('ALL RUNTIME CONTROLLER TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
