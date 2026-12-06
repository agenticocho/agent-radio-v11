'use strict';
// Agent Radio — runtime controller browser client (AR-DJ-RUNTIME-04 candidate).
//
// Zero-argument `status` / `requestStop` / `requestStart` client for the
// dedicated runtime controller, reached only through the same-origin relay
// broker. This is the drop-in backend for the existing No-DJ runtime UI; the
// shipped app still constructs its controller with `backend = null`, so this
// module is source-only and never makes a live call unless explicitly wired.
//
// Contract surface (exactly three operations, each zero-argument):
//   status()        -> Promise<{ state, detail, since? }>
//   requestStop()   -> Promise<{ ok, accepted, state, reason?, detail? }>
//   requestStart()  -> Promise<{ ok, accepted, state, reason?, detail? }>
//
// The seven externally visible states:
//   unknown, unavailable, stopping, stopped, starting, running, error.
//
// No method accepts, sends, or interprets a service label, path, command, PID,
// port, model, environment value, or arbitrary argument. The browser only
// carries the fixed intent to the broker; only the native controller may act.

const RUNTIME_CONTROLLER_STATES = new Set([
  'unknown', 'unavailable', 'stopping', 'stopped', 'starting', 'running', 'error',
]);

function normalizeResponse(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.state !== 'string' || !RUNTIME_CONTROLLER_STATES.has(raw.state)) {
    return { state: 'error', detail: 'controller returned a malformed or unknown result' };
  }
  const out = {
    state: raw.state,
    detail: typeof raw.detail === 'string' ? raw.detail : '',
  };
  if (typeof raw.since === 'string') out.since = raw.since;
  if (typeof raw.ok === 'boolean') out.ok = raw.ok;
  if (typeof raw.accepted === 'boolean') out.accepted = raw.accepted;
  if (typeof raw.reason === 'string') out.reason = raw.reason;
  return out;
}

function createRuntimeControllerBrowserClient(fetcher) {
  const doFetch = fetcher || (typeof fetch !== 'undefined' ? fetch : null);
  if (typeof doFetch !== 'function') throw new TypeError('fetcher must be a function');

  // The last state the broker actually reported. A 409 means "another request is in
  // flight", so the truthful answer is whatever was true a moment ago - not an error.
  let lastKnown = { state: 'unknown', detail: '' };

  async function requestJson(route, options = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    let res;
    try {
      res = await doFetch(route, { method: 'POST', headers, body: options.body || '{}' });
    } catch (_) {
      return { state: 'error', detail: 'controller request failed' };
    }
    // 409 is the broker's `controller_busy` (contract §6): an operation is already in
    // flight. A status poll landing mid-start, or a second click on Start, is a collision
    // and not a fault. Reporting it as `error` is what made the app show
    // "controller request failed with status 409" for an ordinary double-activation.
    if (res && res.status === 409) {
      // A 409 during a start means the start is IN PROGRESS, so report the state the caller
      // asked for rather than the state before it. Saying "stopped" while the runtime is
      // coming up reads as failure and invites a second click that collides again.
      const inFlight = options.intent === 'start' ? 'starting'
                     : options.intent === 'stop'  ? 'stopping'
                     : lastKnown.state;
      return {
        state: inFlight,
        detail: 'another controller request is already in flight; retrying shortly is safe',
        busy: true,
      };
    }
    if (!res || res.ok !== true) {
      return { state: 'error', detail: 'controller request failed' + (res && res.status ? ' with status ' + res.status : '') };
    }
    let body;
    try { body = await res.json(); } catch (_) { body = null; }
    const normalized = normalizeResponse(body);
    if (normalized.state !== 'error') lastKnown = normalized;
    return normalized;
  }

  async function mintNonce() {
    const res = await doFetch('/runtime-controller/nonce', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!res || res.ok !== true) return null;
    const j = await res.json().catch(() => null);
    return j && typeof j.nonce === 'string' ? j.nonce : null;
  }

  const client = {
    status: function status() {
      if (arguments.length) throw new TypeError('status() takes no arguments');
      return requestJson('/runtime-controller/status');
    },
    requestStop: function requestStop() {
      if (arguments.length) throw new TypeError('requestStop() takes no arguments');
      return mintNonce().then(nonce => {
        if (!nonce) return { ok: false, accepted: false, state: 'error', reason: 'authorization_unavailable', detail: 'could not mint a request nonce' };
        return requestJson('/runtime-controller/request-stop', { intent: 'stop', headers: { 'X-Agent-Radio-Runtime-Nonce': nonce } });
      }).catch(() => ({ ok: false, accepted: false, state: 'error', reason: 'authorization_unavailable', detail: 'could not mint a request nonce' }));
    },
    requestStart: function requestStart() {
      if (arguments.length) throw new TypeError('requestStart() takes no arguments');
      return mintNonce().then(nonce => {
        if (!nonce) return { ok: false, accepted: false, state: 'error', reason: 'authorization_unavailable', detail: 'could not mint a request nonce' };
        return requestJson('/runtime-controller/request-start', { intent: 'start', headers: { 'X-Agent-Radio-Runtime-Nonce': nonce } });
      }).catch(() => ({ ok: false, accepted: false, state: 'error', reason: 'authorization_unavailable', detail: 'could not mint a request nonce' }));
    },
  };

  return Object.freeze(client);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createRuntimeControllerBrowserClient, RUNTIME_CONTROLLER_STATES };
}
if (typeof window !== 'undefined') {
  window.AgentRadioRuntimeControllerBrowser = { createRuntimeControllerBrowserClient, RUNTIME_CONTROLLER_STATES };
}