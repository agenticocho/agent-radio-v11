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
// STATUS: the verbs refuse. There is no Linux voice unit — every narration backend loads through
// mlx_audio, which is Apple Silicon only — so `performRuntimeVerb` below is a stub that refuses with
// `no_voice_unit` instead of reporting a stop that stopped nothing. Wiring it is one function body.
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
 * What it must do on the day a Linux voice unit exists — and nothing beyond it:
 *
 *   status       Ask the supervisor and report, changing nothing. On systemd that is
 *                `systemctl --user is-active agent-radio-tts.service` (plus the narration engine
 *                once it has a unit). Return `{ ok: true, runtime: 'running' | 'stopped' }`; never
 *                a third value, never a PID, never a port. Read-only: `status` that has a side
 *                effect is a stop with a friendly name.
 *
 *   requestStop  Stop the voice target and its TTS satellite, and only those: the Linux counterpart
 *                of the Mac's native-authorized `launchctl bootout` of the voice job. In-flight
 *                audio is CUT, not gated — do not wait for the current utterance to finish, because
 *                a stop that arrives after the audio does is a volume control. The relay is
 *                read-only in this transaction: never stop or restart agent-radio-relay.service,
 *                because it is the only process that can report that the stop happened.
 *
 *   requestStart Start the voice target. Before starting anything, check that the unit is installed
 *                on THIS host and refuse with `{ ok: false, reason_category: 'no_voice_unit' }` if
 *                it is not — a start that begins nothing and reports success is the defect this
 *                whole contract exists to prevent.
 *
 * Return only at terminal state: when this promise resolves with `ok: true`, the effect has already
 * happened; when it resolves with `ok: false`, nothing is claimed about the world. The caller writes
 * the response after this settles and never before (contract §5). Throw or return nothing useful and
 * the caller answers `verb_failed`, which is honest and is not a success.
 *
 * @param {'status'|'requestStop'|'requestStart'} verb one of the three allowlisted verbs
 * @param {{ nonce: string, dirs: object, log: (line: string) => void }} ctx correlation nonce, the
 *        fixed state directories, and a journal sink — never a caller-supplied path or command
 * @returns {Promise<{ ok: boolean, runtime?: 'running'|'stopped', reason_category?: string }>}
 */
async function performRuntimeVerb(verb, ctx) {
  // No Linux voice unit exists, so there is nothing to report, start or stop. Every verb refuses
  // with the same category for the same reason, and `requestStart` in particular does not pretend
  // to have started a service that is not installed (contract §8).
  ctx.log(`verb=${verb} refusing: no voice unit is installed on this host`);
  return { ok: false, reason_category: REASON.NO_VOICE_UNIT };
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
      if (!REQUEST_NAME.test(name)) continue;       // not a transaction of ours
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
  function retireStray(name) {
    try {
      fs.renameSync(path.join(dirs.requests, name), path.join(dirs.processing, `${name}.rejected`));
      log(`retired ${name} — no 32-hex nonce in the name, so there is nothing to correlate a response to`);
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
      result = normalizeResult(await runVerb(verb, { nonce, dirs, log }));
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

module.exports = { createRuntimeController, performRuntimeVerb, resolveDirs, normalizeResult, REASON, VERBS, MAX_CLAIMS_PER_ACTIVATION };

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
