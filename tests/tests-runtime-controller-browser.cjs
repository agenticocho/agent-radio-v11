'use strict';
// The browser client must not report a collision as a fault.
//
// The relay answers `409 controller_busy` while another request is in flight (contract §6),
// and that is a normal event: a status poll landing mid-start, or a second click on Start.
// Treating every non-2xx as `error` turned it into "controller request failed with status
// 409" in the app. These tests pin the distinction - and include negative controls, because
// a guard that also swallows genuine failures would pass the first test and break the app.
//
// Offline: a fake fetcher, no services, nothing started.

const assert = require('node:assert/strict');
const path = require('node:path');

const clientPath = path.join(__dirname, '..', 'docs', 'agent-radio-runtime-controller-browser-v1.js');
const { createRuntimeControllerBrowserClient } = require(clientPath);

const reply = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    const next = responses.shift();
    if (!next) throw new Error('fake fetcher ran out of responses');
    if (next instanceof Error) throw next;
    return next;
  };
  fn.calls = calls;
  return fn;
}

const busy = () => reply(409, { ok: false, error: 'controller_busy' });

(async () => {
  // 1. A collision before anything is known must not read as a failure.
  {
    const f = fakeFetch([busy()]);
    const c = createRuntimeControllerBrowserClient(f);
    const r = await c.status();
    assert.notEqual(r.state, 'error', 'a busy collision must never be reported as an error');
    assert.equal(r.busy, true, 'the collision must be marked busy so a UI can say "in progress"');
    assert.equal(r.state, 'unknown', 'with nothing known yet, the honest state is unknown');
    console.log('PASS a 409 reports busy + unknown, never error');
  }

  // 2. A collision after a good read keeps the last real state.
  {
    const f = fakeFetch([
      reply(200, { state: 'stopped', detail: 'runtime is unloaded and the loopback listener is absent' }),
      busy(),
    ]);
    const c = createRuntimeControllerBrowserClient(f);
    const first = await c.status();
    assert.equal(first.state, 'stopped');
    const second = await c.status();
    assert.equal(second.state, 'stopped', 'the last known state must survive a collision');
    assert.equal(second.busy, true);
    assert.ok(!second.detail.includes('failed'), 'the detail must not claim a failure');
    console.log('PASS a 409 keeps the last known state ("stopped")');
  }

  // 3. A 409 during a start means the start is in progress - report `starting`, not `stopped`.
  {
    const f = fakeFetch([
      reply(200, { ok: true, nonce: 'a'.repeat(48) }),
      busy(),
    ]);
    const c = createRuntimeControllerBrowserClient(f);
    const r = await c.requestStart();
    assert.equal(r.state, 'starting', 'a collision during start must read as starting');
    assert.equal(r.busy, true);
    console.log('PASS a 409 during requestStart reports starting');
  }

  // 4. And during a stop - report `stopping`.
  {
    const f = fakeFetch([
      reply(200, { ok: true, nonce: 'b'.repeat(48) }),
      busy(),
    ]);
    const c = createRuntimeControllerBrowserClient(f);
    const r = await c.requestStop();
    assert.equal(r.state, 'stopping', 'a collision during stop must read as stopping');
    assert.equal(r.busy, true);
    console.log('PASS a 409 during requestStop reports stopping');
  }

  // 5. Negative control: a genuine server failure is still an error.
  {
    const f = fakeFetch([reply(500, { ok: false, error: 'boom' })]);
    const c = createRuntimeControllerBrowserClient(f);
    const r = await c.status();
    assert.equal(r.state, 'error', 'a genuine 500 must still be an error');
    assert.match(r.detail, /500/);
    console.log('PASS a 500 is still an error (the guard is specific to 409)');
  }

  // 4. Negative control: an unreachable broker is still an error.
  {
    const f = fakeFetch([new Error('network down')]);
    const c = createRuntimeControllerBrowserClient(f);
    const r = await c.status();
    assert.equal(r.state, 'error', 'an unreachable broker must still be an error');
    console.log('PASS an unreachable broker is still an error');
  }

  // 5. Negative control: a malformed body is still an error.
  {
    const f = fakeFetch([reply(200, { state: 'not-a-real-state' })]);
    const c = createRuntimeControllerBrowserClient(f);
    const r = await c.status();
    assert.equal(r.state, 'error', 'an unknown state must still be an error');
    console.log('PASS a malformed result is still an error');
  }

  console.log('ALL RUNTIME CONTROLLER BROWSER TESTS PASSED');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
