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

// A voice target the verb can act on without a service: same three methods, no systemd. The
// transition tests drive the real performRuntimeVerb through this, so what is asserted is the
// verb's behaviour (including its ordering rule) and not a re-implementation of it.
function fakeVoiceTarget({ installed = true, running = true } = {}) {
  const state = { installed, running, calls: [], gate: null, fail: null };
  return {
    unit: consumer.VOICE_UNIT,
    port: 8091,
    state,
    async installed() { state.calls.push('installed'); return state.installed; },
    async running() { state.calls.push('running'); return state.running; },
    async stop() {
      state.calls.push('stop');
      if (state.gate) await state.gate;                 // held open to observe the in-flight window
      if (state.fail) throw new Error(state.fail);
      state.running = false;
    },
    async start() { state.calls.push('start'); state.running = true; },
  };
}

// The pair, as the controller defines it: text first, voice second, each with its own port.
function fakeRuntimeSet(overrides = {}, journal = []) {
  const specs = [
    { role: 'text', unit: 'agent-radio-jang.service', port: 19081 },
    { role: 'voice', unit: 'agent-radio-tts.service', port: 8091 },
  ];
  return specs.map((spec) => {
    const opts = overrides[spec.role] || {};
    const state = { installed: opts.installed !== false, running: opts.running !== false, calls: [], fail: opts.fail || null };
    return {
      ...spec,
      state,
      async installed() { state.calls.push('installed'); return state.installed; },
      async running() { state.calls.push('running'); return state.running; },
      async stop() {
        state.calls.push('stop');
        journal.push(`${spec.role}:stop`);
        if (state.fail) throw new Error(state.fail);
        state.running = false;
      },
      async start() { state.calls.push('start'); journal.push(`${spec.role}:start`); state.running = true; },
    };
  });
}

const runRealVerbSet = (dirs, targets) => consumer
  .createRuntimeController({ dirs, targets, log: () => {} })
  .runOnce();

// Run the consumer's REAL verb (no injected runVerb) against an injected target.
const runRealVerb = (dirs, target) => consumer
  .createRuntimeController({ dirs, voiceTarget: target, log: () => {} })
  .runOnce();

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

// ── the mirror case: a claim nobody can answer ──────────────────────────────
// A file in processing/ whose name carries no 32-hex nonce cannot be answered — there is no nonce
// to correlate a response to. Today the first activation retires it and logs once; every later
// activation passes over it in silence. Silence there is the same defect as an unanswered orphan,
// arriving from the other direction: an operator reading the journal cannot tell "nothing landed"
// from "something landed that we could not parse". The file stays as evidence; the line repeats.
async function strayAuditScenario() {
  const dirs = stateDirs();
  const lines = [];
  const log = (l) => lines.push(String(l));
  const run = () => consumer.createRuntimeController({ dirs, runVerb: okVerb, log }).runOnce();

  const corpse = path.join(dirs.processing, 'garbage-with-no-nonce.rejected');
  fs.writeFileSync(corpse, JSON.stringify({ verb: 'requestStop' }));
  const junk = path.join(dirs.requests, 'stray-arrival.txt');
  fs.writeFileSync(junk, 'not a request either');

  const audit = () => lines.filter((l) => /reason_category=invalid_request/.test(l));

  await run();
  const first = audit().length;
  assert.ok(first >= 1,
    `an unanswerable claim must leave an audit line on the activation that meets it, saw ${first}`);

  await run();
  const second = audit().length;
  assert.ok(second > first,
    `each activation that finds an unanswerable claim must record one line, not one for the life of the file (${first} -> ${second})`);

  await run();
  assert.equal(audit().length, second + (second - first),
    'the audit grows by one line per activation, not by one line per file');

  assert.ok(fs.existsSync(corpse), 'the unparseable claim stays on disk as evidence: it is never deleted');
  assert.ok(audit().some((l) => l.includes('garbage-with-no-nonce.rejected')),
    'the audit line names the file, so an operator can find it');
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
  await check('audit: an unanswerable claim is recorded on every activation, not once', () => strayAuditScenario());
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

  // The verb, wired. Each of these drives the real performRuntimeVerb (no injected runVerb) at an
  // injected target, so the consumer's own code decides what the wire says.
  await check('status: reads the target and reports running/stopped without acting', async () => {
    const dirs = stateDirs();
    const target = fakeVoiceTarget({ running: true });
    writeRequest(dirs, nonceFor('status-up'), 'status');
    await runRealVerb(dirs, target);
    assert.deepEqual(readResponse(dirs, nonceFor('status-up')).result, { ok: true, runtime: 'running' },
      'status reports the voice as running');

    target.state.running = false;
    writeRequest(dirs, nonceFor('status-down'), 'status');
    await runRealVerb(dirs, target);
    assert.deepEqual(readResponse(dirs, nonceFor('status-down')).result, { ok: true, runtime: 'stopped' },
      'status reports the voice as stopped');
    assert.deepEqual(target.state.calls.filter((c) => c === 'stop' || c === 'start'), [],
      'status must be read-only: a status with a side effect is a stop with a friendly name');
  });

  await check('requestStop: stops the target and answers ok, not an error', async () => {
    const dirs = stateDirs();
    const target = fakeVoiceTarget({ running: true });
    writeRequest(dirs, nonceFor('stop-once'), 'requestStop');
    await runRealVerb(dirs, target);
    assert.deepEqual(readResponse(dirs, nonceFor('stop-once')).result, { ok: true },
      'a stop that reached terminal state answers {ok:true} — no reason_category on success');
    assert.equal(target.state.running, false, 'the target is stopped when the answer is written');
    assert.deepEqual(target.state.calls.filter((c) => c === 'stop'), ['stop'], 'the stop ran exactly once');
  });

  await check('requestStop twice: the second is ok too, because a killswitch is not a tripwire', async () => {
    const dirs = stateDirs();
    const target = fakeVoiceTarget({ running: true });
    writeRequest(dirs, nonceFor('stop-a'), 'requestStop');
    await runRealVerb(dirs, target);
    writeRequest(dirs, nonceFor('stop-b'), 'requestStop');   // already stopped
    await runRealVerb(dirs, target);
    for (const n of [nonceFor('stop-a'), nonceFor('stop-b')]) {
      assert.deepEqual(readResponse(dirs, n).result, { ok: true },
        `both stops answer ok; ${n} must not be reported as a failure for stopping a stopped voice`);
    }
    assert.equal(target.state.running, false, 'the voice is stopped — the state, not the attempt');
  });

  await check('requestStart: starts the target after a stop and answers ok', async () => {
    const dirs = stateDirs();
    const target = fakeVoiceTarget({ running: false });
    writeRequest(dirs, nonceFor('start'), 'requestStart');
    await runRealVerb(dirs, target);
    assert.deepEqual(readResponse(dirs, nonceFor('start')).result, { ok: true }, 'start reached terminal state');
    assert.equal(target.state.running, true, 'the target is running when the answer is written');
  });

  await check('terminal: a stop answer is written only after the effect, not while it is in flight', async () => {
    const dirs = stateDirs();
    const target = fakeVoiceTarget({ running: true });
    let release;
    target.state.gate = new Promise((r) => { release = r; });
    writeRequest(dirs, nonceFor('stop-terminal'), 'requestStop');

    const running = Promise.resolve(runRealVerb(dirs, target));
    await waitFor(() => target.state.calls.includes('stop'), 3000, 'the stop was never entered');
    const during = responseFiles(dirs);
    release();
    await running;

    assert.equal(during.length, 0,
      `terminal: ${during.length} response file(s) existed while the stop was still in flight — that is "stopped" said about audio that may still play`);
    assert.deepEqual(readResponse(dirs, nonceFor('stop-terminal')).result, { ok: true }, 'and one answer after it');
  });

  await check('verb_failed: a stop whose effect never lands is not reported as a success', async () => {
    const dirs = stateDirs();
    const target = fakeVoiceTarget({ running: true });
    target.state.fail = 'systemctl stop failed';
    writeRequest(dirs, nonceFor('stop-failed'), 'requestStop');
    await runRealVerb(dirs, target);
    const body = readResponse(dirs, nonceFor('stop-failed'));
    assert.equal(body.result.ok, false, 'nothing is claimed about the world when the verb throws');
    assert.equal(body.result.reason_category, 'verb_failed', 'the closed vocabulary names it');
  });

  // The refusal stays reachable: a host that never installed the voice must be told so, not told
  // "stopped". This is the same path requestStart takes on a fresh clone.
  await check('refusal: a host with no voice unit refuses all three verbs with no_voice_unit', async () => {
    const dirs = stateDirs();
    const target = fakeVoiceTarget({ installed: false });
    const verbs = ['status', 'requestStart', 'requestStop'];
    for (const verb of verbs) writeRequest(dirs, nonceFor(`refuse:${verb}`), verb);
    await runRealVerb(dirs, target);
    for (const verb of verbs) {
      const body = readResponse(dirs, nonceFor(`refuse:${verb}`));
      assert.equal(body.result.ok, false, `${verb} must not report success while nothing is installed to act on`);
      assert.equal(body.result.reason_category, 'no_voice_unit', `${verb} must name the refusal category`);
    }
    assert.deepEqual(target.state.calls.filter((c) => c === 'stop' || c === 'start'), [],
      'an uninstalled voice is not stopped or started in an attempt to make it exist');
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

  await check('consumer: process control is confined to the one seam and the set is closed', async () => {
    const src = fs.readFileSync(CONSUMER_PATH, 'utf8');
    assert.match(src, /function performRuntimeVerb/, 'the one seam every runtime action passes through');
    assert.match(src, /const RUNTIME_UNITS = Object\.freeze\(\[/, 'the targets are one frozen list');
    assert.match(src, /const VOICE_UNIT = 'agent-radio-tts\.service'/, 'the voice half keeps its name');
    assert.match(src, /require\(['"](?:node:)?child_process['"]\)/, 'the verb spawns systemctl now that there is a voice to stop');
    assert.match(src, /execFile\('systemctl', \['--user', \.\.\.args\]/, 'systemctl is invoked in exactly one place');
    assert.match(src, /AGENT_RADIO_RUNTIME_REQUEST_DIR/, 'the consumer must read the relay\'s own directory names');

    // Every .service literal in executable code, comments stripped: a second unit name here would be
    // a second thing this contract may stop, and the relay in particular is the witness.
    const code = src.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
    const units = new Set([...code.matchAll(/'(agent-radio-[a-z-]+\.service)'/g)].map((m) => m[1]));
    assert.deepEqual([...units].sort(), ['agent-radio-jang.service', 'agent-radio-tts.service'],
      `the verb may name the text and voice engines and nothing else, found ${[...units].join(', ') || 'nothing'}`);
    assert.doesNotMatch(code, /agent-radio-relay/, 'the relay is read-only in every verb: it is the witness');
    for (const leak of LEAK_TOKENS) assert.doesNotMatch(code, leak, `no recipe in the consumer (${leak})`);
  });

  await check('pair: requestStop stops the voice before the text engine', async () => {
    const dirs = stateDirs();
    const journal = [];
    const targets = fakeRuntimeSet({}, journal);
    const nonce = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    writeRequest(dirs, nonce, 'requestStop');
    await runRealVerbSet(dirs, targets);
    const order = targets.map((t) => ({ role: t.role, stopped: t.state.calls.includes('stop') }));
    assert.deepEqual(order.find((o) => o.role === 'voice').stopped, true);
    assert.equal(readResponse(dirs, nonce).result.ok, true, 'both ports closed is an ok stop');
    assert.deepEqual(journal.filter((e) => e.endsWith(':stop')), ['voice:stop', 'text:stop'],
      'stop order is voice then text: speech ends before the engine that generates it disappears');
  });

  await check('pair: requestStart starts the text engine before the voice', async () => {
    const dirs = stateDirs();
    const journal = [];
    const targets = fakeRuntimeSet({ text: { running: false }, voice: { running: false } }, journal);
    const nonce = 'b1b2c3d4e5f60718293a4b5c6d7e8f90';
    writeRequest(dirs, nonce, 'requestStart');
    await runRealVerbSet(dirs, targets);
    assert.deepEqual(journal.filter((e) => e.endsWith(':start')), ['text:start', 'voice:start'],
      'start order is text then voice: a voice server that answers always has a consumer');
    assert.equal(readResponse(dirs, nonce).result.ok, true);
  });

  await check('pair: a stop that leaves one engine answering is verb_failed, not ok', async () => {
    const dirs = stateDirs();
    // the voice target lies: it "stops" but its port keeps answering
    const targets = fakeRuntimeSet({ voice: { fail: 'stopped but 127.0.0.1:8091 still answers' } });
    const nonce = 'c1b2c3d4e5f60718293a4b5c6d7e8f90';
    writeRequest(dirs, nonce, 'requestStop');
    await runRealVerbSet(dirs, targets);
    assert.deepEqual(readResponse(dirs, nonce).result,
      { ok: false, reason_category: 'verb_failed' }, 'a partial stop claims nothing about the world');
  });

  await check('pair: status says running while either engine serves, stopped only when both are down', async () => {
    const dirs = stateDirs();
    const nonce = 'd1b2c3d4e5f60718293a4b5c6d7e8f90';
    const mixed = fakeRuntimeSet({ text: { running: true }, voice: { running: false } });
    writeRequest(dirs, nonce, 'status');
    await runRealVerbSet(dirs, mixed);
    assert.deepEqual(readResponse(dirs, nonce).result, { ok: true, runtime: 'running' },
      'one engine up is running: "stopped" is the answer that must never be optimistic');

    const down = stateDirs();
    writeRequest(down, nonce, 'status');
    await runRealVerbSet(down, fakeRuntimeSet({ text: { running: false }, voice: { running: false } }));
    assert.deepEqual(readResponse(down, nonce).result, { ok: true, runtime: 'stopped' });
  });

  await check('pair: a start on half the set refuses rather than starting half a runtime', async () => {
    const dirs = stateDirs();
    const targets = fakeRuntimeSet({ text: { installed: false, running: false }, voice: { running: false } });
    const nonce = 'e1b2c3d4e5f60718293a4b5c6d7e8f90';
    writeRequest(dirs, nonce, 'requestStart');
    await runRealVerbSet(dirs, targets);
    assert.deepEqual(readResponse(dirs, nonce).result,
      { ok: false, reason_category: 'no_voice_unit' }, 'half a runtime is not a runtime to start');
  });

  await check('pair: a stop of half the set is allowed and stops what exists', async () => {
    const dirs = stateDirs();
    const targets = fakeRuntimeSet({ text: { installed: false, running: false } });
    const nonce = 'f1b2c3d4e5f60718293a4b5c6d7e8f90';
    writeRequest(dirs, nonce, 'requestStop');
    await runRealVerbSet(dirs, targets);
    assert.equal(readResponse(dirs, nonce).result.ok, true, 'stopping what exists is the safety direction');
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

  // The controller is now installable: its verb stops a unit that exists.
  await check('unit: installable now, one real command line, still oneshot with no Restart= or WantedBy=', async () => {
    const unit = fs.readFileSync(UNIT_PATH, 'utf8');
    assert.match(unit, /^Type=oneshot$/m);
    assert.doesNotMatch(unit, /^Restart=/m, 'systemd refuses Restart= on a oneshot');
    assert.doesNotMatch(unit, /^WantedBy=/m, 'a path-activated oneshot is enabled through its .path unit');
    assert.ok(!unit.includes('TODO_UNRESOLVED'), 'the unit stops a voice that exists, so the marker must be gone');
    assert.doesNotMatch(unit, /REPLACE_ME/, 'a placeholder command line is the defect this marker warns about');
    assert.match(unit, /^ExecStart=\/usr\/bin\/env node linux\/runtime-controller\/agent-radio-runtime-controller\.cjs$/m,
      'the unit runs this consumer');
    assert.match(unit, /^After=agent-radio-relay\.service$/m, 'ordering onto the relay, so it starts after it');
    assert.doesNotMatch(unit, /^(BindsTo|Requires)=agent-radio-relay\.service$/m,
      'BindsTo implies Requires: activating the killswitch must not start the relay');

    const dry = spawnSync(path.join(root, 'linux', 'install-units.sh'), ['--dry-run'], { encoding: 'utf8' });
    assert.equal(dry.status, 0, `install-units.sh --dry-run failed: ${dry.stderr}`);
    assert.match(dry.stdout, /WOULD INSTALL {2}agent-radio-runtime-controller\.service/,
      'the controller must no longer be skipped: its command line is real');
    assert.doesNotMatch(dry.stdout, /SKIP {2}agent-radio-runtime-controller\.service/,
      'a skipped controller would leave the killswitch without a unit');
  });

  // The activation half. launchd's QueueDirectories has no systemd service analogue: presence in a
  // directory is what a per-request consumer is, so the trigger belongs to a .path unit.
  await check('path unit: activates the controller on a non-empty requests/, and is installable', async () => {
    const unitPath = path.join(root, 'linux', 'systemd', 'agent-radio-runtime-controller.path');
    assert.ok(fs.existsSync(unitPath), 'the .path unit is the activation half of the controller');
    const text = fs.readFileSync(unitPath, 'utf8');
    assert.match(text, /^\[Path\]$/m);
    assert.match(text, /^DirectoryNotEmpty=%h\/\.local\/state\/agent-radio\/runtime-controller\/requests$/m,
      'it watches the directory the relay writes (contract §1)');
    assert.match(text, /^Unit=agent-radio-runtime-controller\.service$/m, 'and activates the consumer');
    assert.doesNotMatch(text, /TODO_UNRESOLVED/);

    const dry = spawnSync(path.join(root, 'linux', 'install-units.sh'), ['--dry-run'], { encoding: 'utf8' });
    assert.match(dry.stdout, /WOULD INSTALL {2}agent-radio-runtime-controller\.path/,
      'the trigger must be installable for the controller to have any activation at all');
  });

  await check('unit: systemd-analyze has nothing to complain about', async () => {
    const analyze = spawnSync('systemd-analyze', ['--user', 'verify', UNIT_PATH], { encoding: 'utf8' });
    if (analyze.error) { console.log('     skip: systemd-analyze not available on this host'); return; }
    const lines = `${analyze.stdout}${analyze.stderr}`.split('\n').filter((l) => l.includes('agent-radio-runtime-controller'));
    assert.deepEqual(lines, [], `unexpected diagnostic from the unit: ${lines.join(' | ')}`);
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
  console.log('PASS the verb: status reads, stop stops and stops again, start starts, answers are terminal');
  console.log('PASS refusals, schema, contract and relay line agreement, installable controller + .path unit');
  console.log('ALL RUNTIME CONTROLLER TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
