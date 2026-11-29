#!/usr/bin/env node
'use strict';
// Agent Radio runtime controller (Linux) — consumer skeleton.
//
// The producer half is app/agent-radio-relay-v11.2.js, which drops one fixed-schema request into
// requests/ and waits for responses/resp-<nonce>.json. This half claims the request by renaming it
// into processing/, performs the verb, and answers once, at terminal state. The agreement between
// the two halves is linux/RUNTIME-CONTROLLER-CONTRACT.md; this file is one implementation of the
// consumer side of it, not the definition of it.
//
// STATUS: wired. The verb acts on a CLOSED SET OF TWO units — agent-radio-jang.service (text) then
// agent-radio-tts.service (voice) — and on nothing else. `status` reads both /health endpoints;
// `requestStop` stops voice then text and resolves only once both ports are closed; `requestStart`
// starts text then voice and resolves only once both /health endpoints answer. A stop of a runtime
// that is already stopped is `{ok:true}`: the difference between a killswitch and a tripwire. Each
// unit is resolved through systemd (`systemctl --user show LoadState`), so a host missing either one
// still refuses rather than reporting a success it did not perform.
//
// The relay is read-only in every verb: this file never starts, stops or restarts
// agent-radio-relay.service, because the relay is the only process that can report that the stop
// happened.
//
// The two obligations this file exists to honour (contract §7):
//   1. DRAIN requests/ to empty in one invocation. The .path unit is edge-triggered: a request that
//      arrives while we are running produces no second trigger, so a consumer that services one
//      request per invocation strands the rest behind a relay timeout.
//   2. SWEEP processing/ on start. A file there is a transaction that never reached terminal state.
//      Answer it `interrupted` under its own nonce, or a crashed stop is indistinguishable on the
//      wire from a request nobody made.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');

const VERBS = Object.freeze(['status', 'requestStop', 'requestStart']);
const REQUEST_NAME = /^req-([0-9a-f]{32})\.json$/;
const MAX_REQUEST_BYTES = 4096;          // the relay's own body cap (:86)
// A drain with no ceiling under a writer that never stops is a spin, not a queue: it starves
// everything behind it, which is the same defect as servicing one request, arriving from the
// other side. The bound is a safety valve, not the normal path — 32 requests landing in one
// edge-trigger is already pathological. The remainder is left in requests/ for the next
// activation, which is why the .path unit is paired with a timer (contract §7.1).
const MAX_CLAIMS_PER_ACTIVATION = 32;
const TMP_GRACE_MS = 10_000;             // the relay writes req-*.json.tmp then renames
const WRITER_WAIT_MS = 1_000;            // bounded wait for a writer's rename to land
const LOCK_NAME = '.controller.lock';

// THE RUNTIME IS TWO UNITS, AND THE SET IS CLOSED (contract §8). Narration needs a text engine and a
// voice engine, so "the shared local AI runtime" is the pair below and nothing else:
//
//   agent-radio-jang.service   text   llama-server + Spark-X2.6-4B Q4_K_M   127.0.0.1:19081
//   agent-radio-tts.service    voice  NeuTTS-2E Q8_0 GGUF                   127.0.0.1:8091
//
// Order is carried here because it is a property of the pair, not of a caller: text first on the way
// up (so a voice server that answers always has a consumer), voice first on the way down (so speech
// stops before the engine that generates it disappears). The list is not configurable and a verb
// never names a unit — the request schema has exactly two fields (contract §4), and the whole point
// of refusing a third is that no caller gets to widen this set.
const RUNTIME_UNITS = Object.freeze([
  Object.freeze({ role: 'text', unit: 'agent-radio-jang.service', port: 19081, portEnv: 'AGENT_RADIO_JANG_PORT' }),
  Object.freeze({ role: 'voice', unit: 'agent-radio-tts.service', port: 8091, portEnv: 'AGENT_RADIO_TTS_PORT' }),
]);
const START_ORDER = RUNTIME_UNITS;                                        // text, then voice
const STOP_ORDER = Object.freeze([...RUNTIME_UNITS].reverse());           // voice, then text
const VOICE_UNIT = 'agent-radio-tts.service';   // the browser half and the relay key on this name
const TEXT_UNIT = 'agent-radio-jang.service';
const DEFAULT_TTS_PORT = 8091;
const HEALTH_TIMEOUT_MS = 1_000;          // a loopback /health that takes longer is not answering
const STOP_CONFIRM_MS = 20_000;           // > the unit's TimeoutStopSec=15, so a hung stop is reported as failed
const START_CONFIRM_MS = 60_000;          // model load measured at 0.31 s; far inside the relay's 300 s
const CONFIRM_POLL_MS = 100;

// The response vocabulary is closed (contract §4). Diagnostics go to the journal, never the wire.
const REASON = Object.freeze({
  INTERRUPTED: 'interrupted',
  NO_VOICE_UNIT: 'no_voice_unit',
  UNSUPPORTED_VERB: 'unsupported_verb',
  MALFORMED_REQUEST: 'malformed_request',
  VERB_FAILED: 'verb_failed',
});
const REASONS = Object.freeze(Object.values(REASON));

function resolveDirs(env = process.env) {
  const stateDir = env.AGENT_RADIO_RUNTIME_STATE_DIR ||
    path.join(os.homedir(), '.local', 'state', 'agent-radio', 'runtime-controller');
  // The relay's own names and defaults (:93, :98): a consumer reading different ones cannot be
  // pointed at the same tree as the relay it is answering.
  const requests = env.AGENT_RADIO_RUNTIME_REQUEST_DIR || path.join(stateDir, 'requests');
  const responses = env.AGENT_RADIO_RUNTIME_RESPONSE_DIR || path.join(stateDir, 'responses');
  const processing = env.AGENT_RADIO_RUNTIME_PROCESSING_DIR || path.join(path.dirname(requests), 'processing');
  return { stateDir, requests, responses, processing };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The one seam: every runtime action a Linux host can be asked for passes through here, and
 * nothing else in this file can touch a service, a PID, a signal or a port.
 *
 * The targets are the two units in TARGETS and only those, acted on in the order TARGETS declares.
 * Each is resolved through the user manager (`systemctl --user show -p LoadState`), not by looking
 * for a file at a guessed path, so `no_voice_unit` stays reachable on a host that never installed
 * one of them — a start that begins nothing and reports success is the defect this contract exists
 * to prevent.
 *
 *   status       Read-only: ask the voice server's own /health. Returns
 *                `{ok:true, runtime:'running'|'stopped'}`, never a third value, never a PID,
 *                never a port. A status with a side effect is a stop with a friendly name.
 *
 *   requestStop  `systemctl --user stop agent-radio-tts.service`, then WAIT until the port stops
 *                answering and only then return. SIGTERM cuts in-flight audio — a stop that waits
 *                for the current utterance is a volume control. Stopping a unit that is already
 *                stopped is not an error: systemd treats it as a no-op, the port is already shut,
 *                and the caller gets `{ok:true}` exactly as it does on the first call.
 *
 *   requestStart `systemctl --user start agent-radio-tts.service`, then wait until /health
 *                answers. Resolving before that would report "started" about a process that has
 *                not bound a port.
 *
 * Return only at terminal state: when this promise resolves with `ok: true`, the effect has
 * already happened; when it resolves with `ok: false`, nothing is claimed about the world. The
 * caller writes the response after this settles and never before (contract §5). Nothing here
 * stops, starts or restarts the relay: the relay is the witness, and a control that kills its own
 * witness cannot be verified.
 *
 * @param {'status'|'requestStop'|'requestStart'} verb one of the three allowlisted verbs
 * @param {{ nonce: string, dirs: object, log: (line: string) => void, voiceTarget?: object }} ctx
 *        correlation nonce, the fixed state directories, a journal sink — never a caller-supplied
 *        path or command — and, for tests only, an injected voice target.
 * @returns {Promise<{ ok: boolean, runtime?: 'running'|'stopped', reason_category?: string }>}
 */
async function performRuntimeVerb(verb, ctx) {
  const context = ctx || {};
  const log = context.log || (() => {});
  // Tests inject either one legacy target or a whole set; the unit injects nothing.
  const targets = context.targets
    || (context.voiceTarget ? [context.voiceTarget] : createSystemdRuntimeTargets({ log }));

  const installed = [];
  for (const target of targets) {
    if (await target.installed()) installed.push(target);
  }
  if (!installed.length) {
    log(`verb=${verb} refusing: no runtime unit installed (looked for ${targets.map((t) => t.unit).join(', ')})`);
    return { ok: false, reason_category: REASON.NO_VOICE_UNIT };
  }

  if (verb === 'status') {
    // Probed across the whole set, installed or not: a hand-started engine on a target port is still
    // a running runtime, and "stopped" is the one answer that must never be optimistic.
    const up = [];
    for (const target of targets) {
      if (await target.running()) up.push(target.role || target.unit);
    }
    const runtime = up.length ? 'running' : 'stopped';
    log(`verb=status runtime=${runtime} up=${up.length ? up.join('+') : 'none'} of ${targets.length}`
      + ` installed=${installed.map((t) => t.unit).join(',')}`);
    return { ok: true, runtime };
  }

  const startOrder = [...targets];              // as given: text, then voice
  const stopOrder = [...targets].reverse();     // voice, then text

  if (verb === 'requestStop') {
    for (const target of stopOrder) {
      if (!installed.includes(target)) continue;      // not installed: nothing there to stop
      await target.stop();                            // resolves only once its port is closed
    }
    // A start requires the whole set, a stop does not: stopping is the safety direction, so stopping
    // what exists is correct. But the answer is `ok` only when the WHOLE set is down — a port that
    // answers after the stops is a runtime that is still running, whatever systemd said.
    const still = [];
    for (const target of targets) {
      if (await target.running()) still.push(target.role || target.unit);
    }
    if (still.length) {
      throw new Error(`stopped the units but ${still.join(',')} still answers /health`);
    }
    log(`verb=requestStop stop confirmed: all ${targets.length} target ports closed`);
    return { ok: true };
  }

  if (verb === 'requestStart') {
    // A start on half a runtime is the "begins nothing and reports success" defect in a new dress:
    // the contract defines the set, so a host missing part of it has no runtime to start.
    const missing = targets.filter((target) => !installed.includes(target));
    if (missing.length) {
      log(`verb=requestStart refusing: not installed (${missing.map((t) => t.unit).join(', ')})`);
      return { ok: false, reason_category: REASON.NO_VOICE_UNIT };
    }
    for (const target of startOrder) {
      await target.start();                           // resolves only once its /health answers
    }
    log(`verb=requestStart start confirmed: all ${targets.length} targets answer /health`);
    return { ok: true };
  }

  throw new Error(`unhandled verb ${verb}`);   // unreachable: the caller allowlists the three
}

/**
 * The systemd target the verb acts on, with its two effects and its two confirmations.
 *
 * Everything observable here is injectable (`run`, `probe`, `sleep`) so the transition can be
 * tested in-process without a service, and so a test can prove the ordering rule — the promise
 * resolves after the port closes, not before — without racing a real daemon.
 */
function createSystemdRuntimeTarget(spec, options = {}) {
  const log = options.log || (() => {});
  const unit = spec.unit;
  const role = spec.role;
  const port = Number(options.port || process.env[spec.portEnv] || spec.port);
  const run = options.run || ((args) => new Promise((resolve, reject) => {
    execFile('systemctl', ['--user', ...args], { timeout: 30_000 }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = String(stderr || '');
        reject(err);
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  }));
  const probe = options.probe || ((p) => probeHealth(p));
  const sleep = options.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = options.now || (() => Date.now());

  async function waitUntil(predicate, budgetMs, message) {
    const deadline = now() + budgetMs;
    for (;;) {
      if (await predicate()) return;
      if (now() >= deadline) throw new Error(message);
      await sleep(CONFIRM_POLL_MS);
    }
  }

  return {
    unit,
    role,
    port,
    // `systemctl --user show` answers `LoadState=loaded` only for a unit the manager knows about.
    async installed() {
      try {
        const { stdout } = await run(['show', '-p', 'LoadState', '--value', unit]);
        return stdout.trim() === 'loaded';
      } catch (err) {
        log(`unit lookup failed for ${unit}: ${err && err.message}`);   // not installed is not an error
        return false;
      }
    },
    async running() {
      return probe(port);
    },
    // A stop is confirmed by the port, not by systemctl's exit status: systemctl returns when the
    // process is gone, and the port being shut is the fact the caller needs before it may write
    // "stopped" (contract §5).
    async stop() {
      await run(['stop', unit]);
      await waitUntil(async () => !(await probe(port)), STOP_CONFIRM_MS,
        `stopped ${unit} but 127.0.0.1:${port} is still answering /health`);
      log(`${unit} stopped; 127.0.0.1:${port} is closed`);
    },
    async start() {
      await run(['start', unit]);
      await waitUntil(() => probe(port), START_CONFIRM_MS,
        `started ${unit} but 127.0.0.1:${port}/health never answered`);
      log(`${unit} started; 127.0.0.1:${port}/health answers`);
    },
  };
}

function createSystemdRuntimeTargets(options = {}) {
  return RUNTIME_UNITS.map((spec) => createSystemdRuntimeTarget(spec, options));
}

// The single-target factory kept for the tests that predate the pair, and for anything that wants
// the voice half alone. It is the same implementation, not a second one.
function createSystemdVoiceTarget(options = {}) {
  return createSystemdRuntimeTarget(RUNTIME_UNITS.find((spec) => spec.role === 'voice'), options);
}

/**
 * Ask a runtime server's /health. Resolves true only for a 200 whose body says `status: "ok"` — a
 * port that accepts a connection and answers nothing is not a running engine.
 */

/**
 * Ask the voice server's /health. Resolves true only for a 200 whose body says `status: "ok"` — a
 * port that accepts a connection and answers nothing is not a running voice.
 */
function probeHealth(port, timeoutMs = HEALTH_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    const request = http.get({ host: '127.0.0.1', port, path: '/health', timeout: timeoutMs }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > 4096) { request.destroy(); done(false); }
      });
      response.on('end', () => {
        if (response.statusCode !== 200) { done(false); return; }
        try { done(JSON.parse(body).status === 'ok'); } catch (_) { done(false); }
      });
    });
    request.on('timeout', () => { request.destroy(); done(false); });
    request.on('error', () => done(false));
  });
}


function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

// Sweeping is a claim that nothing is in flight. Two consumers must never make it at once, or one
// answers the other's live transaction as `interrupted` (contract §7.3).
function acquireLock(lockPath, log) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try { fs.writeSync(fd, `${process.pid}\n`); } finally { fs.closeSync(fd); }
      return {
        release() {
          try {
            const held = Number(String(fs.readFileSync(lockPath, 'utf8')).trim());
            if (held === process.pid) fs.unlinkSync(lockPath);
          } catch (_) { /* already gone: nothing to release */ }
        },
      };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let holder = NaN;
      try { holder = Number(String(fs.readFileSync(lockPath, 'utf8')).trim()); } catch (_) {}
      if (pidAlive(holder)) {
        log(`lock held by pid ${holder}; exiting without sweeping — that process owns processing/`);
        return null;
      }
      log(`stale lock from pid ${Number.isFinite(holder) ? holder : 'unknown'}; taking it over to sweep what it left behind`);
      try { fs.unlinkSync(lockPath); } catch (_) {}
    }
  }
  log('could not take the controller lock; refusing to sweep another instance\'s transactions');
  return null;
}

// The wire is a closed vocabulary: a verb implementation cannot smuggle a field, a path or free
// text onto it by returning one. Anything unrecognised collapses to `verb_failed`.
function normalizeResult(out) {
  if (!out || typeof out !== 'object') return null;
  if (out.ok === true) {
    if (out.runtime === undefined) return { ok: true };
    return (out.runtime === 'running' || out.runtime === 'stopped') ? { ok: true, runtime: out.runtime } : null;
  }
  if (out.ok === false && REASONS.includes(out.reason_category)) return { ok: false, reason_category: out.reason_category };
  return null;
}

function createRuntimeController(options = {}) {
  const dirs = options.dirs || resolveDirs(process.env);
  const runVerb = options.runVerb || performRuntimeVerb;
  const log = options.log || (() => {});
  const voiceTarget = options.voiceTarget || null;      // tests inject one target…
  const runtimeTargets = options.targets || null;       // …or the whole ordered set
  const lockPath = path.join(path.dirname(dirs.requests), LOCK_NAME);

  function ensureDirs() {
    for (const dir of [dirs.requests, dirs.responses, dirs.processing]) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(dir, 0o700); } catch (_) { /* not ours to chmod: leave it */ }
    }
  }

  // One response per nonce, written at terminal state only, atomically so the relay's 50 ms poll
  // can never parse a half file (contract §4, §5).
  function writeResponse(nonce, result) {
    const target = path.join(dirs.responses, `resp-${nonce}.json`);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ nonce, result }), { mode: 0o600 });
    fs.renameSync(tmp, target);
  }

  function responseExists(nonce) {
    try { fs.accessSync(path.join(dirs.responses, `resp-${nonce}.json`)); return true; } catch (_) { return false; }
  }

  // Obligation 2 (contract §7.2). A file in processing/ is a transaction that did not reach terminal
  // state; it is reported, never re-executed — a first attempt may have partially landed.
  function sweep() {
    const swept = [];
    let entries;
    try { entries = fs.readdirSync(dirs.processing); } catch (err) {
      if (err.code === 'ENOENT') return swept;      // nothing was ever claimed: nothing to report
      throw err;
    }
    for (const name of entries.sort()) {
      if (!REQUEST_NAME.test(name)) {                // not a transaction of ours, but not nothing
        auditUnanswerable(name, 'processing');       // every activation, or the silence is a lie
        continue;
      }
      const nonce = REQUEST_NAME.exec(name)[1];
      const file = path.join(dirs.processing, name);
      let verb = 'unknown';
      try {
        const body = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (body && typeof body.verb === 'string') verb = body.verb;
      } catch (_) { /* an unreadable corpse is still a corpse */ }

      if (responseExists(nonce)) {
        log(`nonce=${nonce} verb=${verb} outcome=already_answered (discarding a claim that a previous run answered before it died)`);
      } else {
        writeResponse(nonce, { ok: false, reason_category: REASON.INTERRUPTED });
        log(`nonce=${nonce} verb=${verb} outcome=interrupted (a transaction never reached terminal state; it is reported, not repeated)`);
      }
      try { fs.unlinkSync(file); } catch (_) {}
      swept.push({ nonce, verb });
    }
    return swept;
  }

  // A name that carries no 32-hex nonce cannot be correlated to anything the relay is holding, so
  // there is no one to answer. Move it out anyway: the directory must return to empty or the
  // edge-triggered .path unit never fires again.
  // The mirror of the orphan sweep: a claim nobody can answer. There is no nonce to correlate a
  // response to, so it is never answered and never deleted — the file stays as evidence — but it
  // cannot be silent either. One line per activation that meets it, because an audit that says
  // nothing reads exactly like an arrival that never happened.
  const AUDIT_LINES_PER_ACTIVATION = 25;
  let auditLinesThisRun = 0;
  function auditUnanswerable(name, source) {
    auditLinesThisRun += 1;
    if (auditLinesThisRun === AUDIT_LINES_PER_ACTIVATION + 1) {
      log('audit outcome=rejected reason_category=invalid_request truncated=25 (further unanswerable files this activation are not listed)');
      return;
    }
    if (auditLinesThisRun > AUDIT_LINES_PER_ACTIVATION) return;
    log(`audit outcome=rejected reason_category=invalid_request source=${source} file=${name} nonce=none`);
  }

  function retireStray(name) {
    try {
      fs.renameSync(path.join(dirs.requests, name), path.join(dirs.processing, `${name}.rejected`));
      auditUnanswerable(name, 'requests');       // retired is not the same as accounted for
    } catch (_) { /* it moved or vanished under us: the next scan sees the truth */ }
  }

  async function serviceOne(name) {
    const nonce = REQUEST_NAME.exec(name)[1];
    const claimed = path.join(dirs.processing, name);
    try {
      fs.renameSync(path.join(dirs.requests, name), claimed);   // the claim: atomic, and single-use
    } catch (err) {
      if (err.code === 'ENOENT') return null;                  // another instance got there first
      log(`nonce=${nonce} outcome=claim_failed detail=${err.code || err.message}`);
      return { nonce, result: null, claimFailed: true };
    }

    const startedAt = Date.now();
    let verb = 'none';
    const settle = (result) => {
      writeResponse(nonce, result);
      try { fs.unlinkSync(claimed); } catch (_) {}             // terminal: processing/ holds nothing finished
      log(`nonce=${nonce} verb=${verb} outcome=${result.ok ? 'ok' : result.reason_category} ms=${Date.now() - startedAt}`);
      return { nonce, result };
    };

    // Schema: exactly { nonce, verb }, the filename's nonce, one of the three verbs, at most 4096
    // bytes. Anything else is answered as malformed rather than "handled" — an extra field is a
    // caller trying to supply a command, which is the one thing this interface never accepts.
    let body = null;
    let reason = null;
    try {
      const stat = fs.statSync(claimed);
      if (!stat.isFile() || stat.size > MAX_REQUEST_BYTES) reason = REASON.MALFORMED_REQUEST;
      else body = JSON.parse(fs.readFileSync(claimed, 'utf8'));
    } catch (_) { reason = REASON.MALFORMED_REQUEST; }

    if (!reason) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) reason = REASON.MALFORMED_REQUEST;
      else if (Object.keys(body).sort().join(',') !== 'nonce,verb') reason = REASON.MALFORMED_REQUEST;
      else if (body.nonce !== nonce) reason = REASON.MALFORMED_REQUEST;   // the filename is authoritative
      else if (typeof body.verb !== 'string' || !VERBS.includes(body.verb)) reason = REASON.UNSUPPORTED_VERB;
    }
    if (reason) {
      verb = typeof body === 'object' && body && typeof body.verb === 'string' ? body.verb : 'none';
      return settle({ ok: false, reason_category: reason });
    }

    verb = body.verb;
    let result;
    try {
      const seamCtx = { nonce, dirs, log };
      if (runtimeTargets) seamCtx.targets = runtimeTargets;
      else if (voiceTarget) seamCtx.voiceTarget = voiceTarget;
      result = normalizeResult(await runVerb(verb, seamCtx));
      if (!result) throw new Error('the verb returned nothing the wire may carry');
    } catch (err) {
      log(`nonce=${nonce} verb=${verb} outcome=verb_failed detail=${err && err.message}`);
      result = { ok: false, reason_category: REASON.VERB_FAILED };
    }
    return settle(result);   // written here and nowhere else: after the verb has returned
  }

  // Obligation 1 (contract §7.1). Read until the directory is empty, then exit — the .path unit will
  // not fire again for requests that arrive while this process is running.
  async function drain() {
    const handled = [];
    const attempted = new Set();
    const startedAt = Date.now();
    for (;;) {
      const entries = fs.readdirSync(dirs.requests);
      let writerPending = false;

      for (const name of entries) {
        if (REQUEST_NAME.test(name)) continue;
        if (name.endsWith('.tmp')) {
          // The relay writes req-*.json.tmp then renames. Retiring a live temp file would make its
          // own rename fail; a temp file older than the grace period is a crashed writer.
          let age = 0;
          try { age = Date.now() - fs.statSync(path.join(dirs.requests, name)).mtimeMs; } catch (_) { continue; }
          if (age < TMP_GRACE_MS) { writerPending = true; continue; }
        }
        retireStray(name);
      }

      const names = entries.filter((n) => REQUEST_NAME.test(n) && !attempted.has(n)).sort();
      if (names.length) {
        for (const name of names) {
          if (attempted.size >= MAX_CLAIMS_PER_ACTIVATION) {
            const left = fs.readdirSync(dirs.requests).filter((n) => REQUEST_NAME.test(n)).length;
            log(`claim-bound reached: ${MAX_CLAIMS_PER_ACTIVATION} claimed this activation, ${left} left for the next`);
            return handled;                        // the unclaimed files stay put, unanswered
          }
          attempted.add(name);
          const out = await serviceOne(name);
          if (out) handled.push(out);
        }
        continue;                                  // re-scan: more may have landed meanwhile
      }
      if (writerPending && Date.now() - startedAt < WRITER_WAIT_MS) { await sleep(25); continue; }
      break;
    }
    return handled;
  }

  async function runOnce() {
    ensureDirs();
    auditLinesThisRun = 0;
    const lock = acquireLock(lockPath, log);
    if (!lock) return { skipped: true, swept: [], handled: [], failed: false };
    try {
      const swept = sweep();                       // before draining, always
      const handled = await drain();
      return { skipped: false, swept, handled, failed: handled.some((h) => h && h.claimFailed) };
    } finally {
      lock.release();
    }
  }

  return { dirs, lockPath, ensureDirs, writeResponse, sweep, serviceOne, drain, runOnce };
}

module.exports = {
  createRuntimeController, performRuntimeVerb, createSystemdRuntimeTarget, createSystemdRuntimeTargets,
  createSystemdVoiceTarget, probeHealth, resolveDirs, normalizeResult, REASON, VERBS, VOICE_UNIT,
  TEXT_UNIT, RUNTIME_UNITS, START_ORDER, STOP_ORDER, MAX_CLAIMS_PER_ACTIVATION,
};

if (require.main === module) {
  const log = (line) => process.stdout.write(`runtime-controller ${line}\n`);
  createRuntimeController({ log }).runOnce()
    .then((outcome) => {
      if (outcome.skipped) { log('another instance is running; nothing to do'); process.exit(0); }
      log(`done swept=${outcome.swept.length} answered=${outcome.handled.length}`);
      process.exit(outcome.failed ? 1 : 0);
    })
    .catch((err) => {
      process.stderr.write(`runtime-controller: ${err && err.message}\n`);
      process.exit(1);
    });
}
