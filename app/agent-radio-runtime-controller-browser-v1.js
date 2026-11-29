/*
 * Agent Radio — runtime controller browser client (v1)
 *
 * The same-origin half of the shared-runtime killswitch. It performs no process, port, PID,
 * unit or credential operation: it asks the relay, and the relay asks the local controller,
 * which is the only thing that may act. This module's whole surface is three calls that resolve
 * to one of the seven states the page already understands.
 *
 * The protocol is the relay's own, published in app/agent-radio-relay-v11.2.js:
 *   POST /runtime-controller/nonce           -> { nonce (24 bytes hex), expiresInSeconds, singleUse }
 *   POST /runtime-controller/request-stop    -> header x-agent-radio-runtime-nonce: <nonce>
 *   POST /runtime-controller/request-start   -> same
 *   POST /runtime-controller/status          -> no nonce: status changes nothing
 * State-changing calls are single-use: the relay consumes the nonce before it acts, and answers
 * 403 for a missing or replayed one, 410 for an expired one. The relay waits up to 300 s for the
 * controller's response file, so this client waits longer than that and reports 'unknown' rather
 * than inventing an outcome.
 *
 * Deliberately absent, and it stays absent: any route that identifies a unit, path, port, PID or
 * command, and any fallback that acts when the relay is unreachable. An unreachable relay means
 * the runtime state is unknown, and the dialog says so.
 */
(function () {
  'use strict';

  var DEFAULT_TIMEOUT_MS = 315000;   // the relay's 300 s wait, plus a margin
  var VALID_STATES = ['unknown', 'unavailable', 'stopping', 'stopped', 'starting', 'running', 'error'];

  function fail(state, detail) {
    return { state: VALID_STATES.indexOf(state) === -1 ? 'error' : state, detail: String(detail || '') };
  }

  function createRuntimeControllerBrowserClient(options) {
    var opts = options || {};
    var base = typeof opts.base === 'string' && opts.base ? opts.base.replace(/\/+$/, '') : '';
    var timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;

    // One request, bounded. Returns {status, body} and never throws.
    async function call(route, headers) {
      var controller = new AbortController();
      var timer = setTimeout(function () { controller.abort(); }, timeoutMs);
      try {
        var response = await fetch(base + route, {
          method: 'POST',
          headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
          body: '{}',                                  // the relay rejects any caller-supplied field
          signal: controller.signal,
          cache: 'no-store',
          credentials: 'same-origin',
        });
        var body = null;
        try { body = await response.json(); } catch (_) { body = null; }
        return { status: response.status, body: body };
      } catch (err) {
        var aborted = err && (err.name === 'AbortError' || err.name === 'TimeoutError');
        return { status: 0, body: null, error: aborted ? 'timeout' : 'unreachable' };
      } finally {
        clearTimeout(timer);
      }
    }

    // Relay-level failures are reported as states, not exceptions: the dialog has to say
    // something true, and "the relay is not answering" is not the same as "the runtime stopped".
    function fromFailure(result) {
      if (result.error === 'timeout') {
        return fail('unknown', 'the local relay did not answer in time; the runtime state is unknown');
      }
      return fail('unavailable', 'no local controller connected — the relay is not reachable');
    }

    function fromVerbResult(result) {
      if (!result || result.status === 0) return fromFailure(result || {});
      var body = result.body || {};
      var status = result.status;

      if (status === 403) return fail('error', 'the relay rejected the request: missing or replayed nonce');
      if (status === 410) return fail('error', 'the relay rejected the request: nonce expired before use');
      if (status === 409) return fail('unknown', 'the controller is busy with another request');
      if (status === 503) return fail('unavailable', body.error || 'the runtime controller is unavailable');
      if (status === 504) return fail('unknown', 'the controller did not answer in time; the runtime state is unknown');
      if (status !== 200) return fail('error', 'the relay answered ' + status + (body.error ? ' (' + body.error + ')' : ''));

      if (body.ok === true) return { state: null, detail: '' };        // caller decides the state
      if (body.reason_category === 'no_voice_unit') {
        return fail('unavailable', 'no voice unit is installed on this host, so there is nothing to stop');
      }
      if (body.reason_category) return fail('error', 'the controller refused: ' + body.reason_category);
      return fail('error', 'the controller returned an unusable result');
    }

    async function askNonce() {
      var result = await call('/runtime-controller/nonce');
      if (!result || result.status !== 200 || !result.body || typeof result.body.nonce !== 'string') {
        return { error: fromFailure(result || {}) };
      }
      return { nonce: result.body.nonce };
    }

    async function act(route, successState, failureState) {
      var got = await askNonce();
      if (got.error) return got.error;

      var result = await call(route, { 'x-agent-radio-runtime-nonce': got.nonce });
      var mapped = fromVerbResult(result);
      if (mapped.state === null) return { state: successState, detail: '' };
      // A verb that failed still has to say which way it failed: a stop that could not be
      // confirmed is 'unknown', never 'stopped'.
      if (mapped.state === 'error' && failureState) return { state: failureState, detail: mapped.detail };
      return mapped;
    }

    return {
      status: async function status() {
        var result = await call('/runtime-controller/status');
        if (!result || result.status === 0) return fromFailure(result || {});
        var body = result.body || {};
        if (result.status === 200 && body.ok === true) {
          if (body.runtime === 'running') return { state: 'running', detail: '' };
          if (body.runtime === 'stopped') return { state: 'stopped', detail: '' };
          return fail('unknown', 'the controller answered without a runtime state');
        }
        if (body.reason_category === 'no_voice_unit') {
          return fail('unavailable', 'no voice unit is installed on this host');
        }
        if (result.status === 503 || result.status === 409) return fromVerbResult(result);
        return fail('unknown', 'the controller could not report a state');
      },

      // The seven-state vocabulary has no 'stopping' member to settle into:  the wait happens
      // inside the call, and the answer is only 'stopped' once the controller confirmed it.
      requestStop: function requestStop() { return act('/runtime-controller/request-stop', 'stopped', 'unknown'); },
      requestStart: function requestStart() { return act('/runtime-controller/request-start', 'running', 'unknown'); },
    };
  }

  var api = Object.freeze({ createRuntimeControllerBrowserClient: createRuntimeControllerBrowserClient });
  if (typeof window !== 'undefined') window.AgentRadioRuntimeControllerBrowser = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
}());
