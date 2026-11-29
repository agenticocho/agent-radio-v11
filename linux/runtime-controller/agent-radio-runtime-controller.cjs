#!/usr/bin/env node
'use strict';
// Agent Radio runtime controller (Linux) — the NAIVE shape, kept for one commit only.
//
// This is the consumer a first pass produces: it reads the first request it finds, acts on it,
// answers it, and exits. It knows nothing about processing/.
//
// It is in the tree for exactly one commit, so that `node tests/tests-runtime-controller.cjs`
// can be shown failing against it (drain: 1 of 3 answered; sweep: no answer at all) before the
// real consumer lands. The contract it does not yet satisfy is linux/RUNTIME-CONTROLLER-CONTRACT.md.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const VERBS = Object.freeze(['status', 'requestStop', 'requestStart']);
const REQUEST_NAME = /^req-([0-9a-f]{32})\.json$/;
const MAX_REQUEST_BYTES = 4096;
const REASON = Object.freeze({
  INTERRUPTED: 'interrupted',
  NO_VOICE_UNIT: 'no_voice_unit',
  UNSUPPORTED_VERB: 'unsupported_verb',
  MALFORMED_REQUEST: 'malformed_request',
  VERB_FAILED: 'verb_failed',
});

function resolveDirs(env = process.env) {
  const stateDir = env.AGENT_RADIO_RUNTIME_STATE_DIR ||
    path.join(os.homedir(), '.local', 'state', 'agent-radio', 'runtime-controller');
  const requests = env.AGENT_RADIO_RUNTIME_REQUEST_DIR || path.join(stateDir, 'requests');
  const responses = env.AGENT_RADIO_RUNTIME_RESPONSE_DIR || path.join(stateDir, 'responses');
  const processing = env.AGENT_RADIO_RUNTIME_PROCESSING_DIR || path.join(path.dirname(requests), 'processing');
  return { stateDir, requests, responses, processing };
}

// See linux/RUNTIME-CONTROLLER-CONTRACT.md §8. Today there is no Linux voice unit: every backend
// loads through mlx_audio, which is Apple Silicon only, so every verb refuses.
async function performRuntimeVerb(verb) {
  return { ok: false, reason_category: REASON.NO_VOICE_UNIT };
}

function createRuntimeController(options = {}) {
  const dirs = options.dirs || resolveDirs(process.env);
  const runVerb = options.runVerb || performRuntimeVerb;
  const log = options.log || (() => {});

  function ensureDirs() {
    fs.mkdirSync(dirs.requests, { recursive: true, mode: 0o700 });
    fs.mkdirSync(dirs.responses, { recursive: true, mode: 0o700 });
  }

  function writeResponse(nonce, result) {
    const target = path.join(dirs.responses, `resp-${nonce}.json`);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ nonce, result }), { mode: 0o600 });
    fs.renameSync(tmp, target);
  }

  async function serviceOne(name) {
    const file = path.join(dirs.requests, name);
    const nonce = REQUEST_NAME.exec(name)[1];
    let body;
    try {
      if (fs.statSync(file).size > MAX_REQUEST_BYTES) throw new Error('oversized');
      body = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
      fs.unlinkSync(file);
      writeResponse(nonce, { ok: false, reason_category: REASON.MALFORMED_REQUEST });
      return { nonce, result: { ok: false, reason_category: REASON.MALFORMED_REQUEST } };
    }
    if (!VERBS.includes(body.verb)) {
      fs.unlinkSync(file);
      writeResponse(nonce, { ok: false, reason_category: REASON.UNSUPPORTED_VERB });
      return { nonce, result: { ok: false, reason_category: REASON.UNSUPPORTED_VERB } };
    }
    fs.unlinkSync(file);
    let result;
    try {
      result = await runVerb(body.verb, { nonce, dirs, log });
    } catch (_) {
      result = { ok: false, reason_category: REASON.VERB_FAILED };
    }
    writeResponse(nonce, result);
    return { nonce, result };
  }

  async function drain() {
    const names = fs.readdirSync(dirs.requests).filter((n) => REQUEST_NAME.test(n)).sort();
    if (!names.length) return [];
    return [await serviceOne(names[0])];
  }

  async function runOnce() {
    ensureDirs();
    return { handled: await drain() };
  }

  return { dirs, ensureDirs, writeResponse, serviceOne, drain, runOnce };
}

module.exports = { createRuntimeController, performRuntimeVerb, resolveDirs, REASON, VERBS };

if (require.main === module) {
  createRuntimeController().runOnce().then(() => process.exit(0)).catch((e) => {
    process.stderr.write(`runtime-controller: ${e && e.message}\n`);
    process.exit(1);
  });
}
