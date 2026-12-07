#!/usr/bin/env node
'use strict';
/**
 * Time-shift (DVR) tests for the Agent Radio relay.
 *
 * No internet: a synthetic upstream on loopback emits numbered 8 KB chunks, and
 * the relay runs with AGENT_RADIO_TEST=1 so loopback upstreams are permitted.
 * The relay is a child process on a free port with a 10 s / 2 MB window.
 *
 * Assertions:
 *   1. plain /stream/:id is still a passthrough (no timeshift headers)   [regression]
 *   2. /stream/:id?timeshift=1 returns audio and starts the buffer
 *   3. /timeshift/:id reports a bounded, filling window
 *   4. /stream/:id?offset=-2 returns DIFFERENT bytes than the live start
 *   5. Range bytes=0-4095 on a timeshift request returns exactly 4096 bytes, 206
 *   6. an offset older than the window returns 416 + a stated JSON error
 *   7. a positive offset is rejected as a client error
 */
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const CHUNK = 8192;
const CHUNK_MS = 80;

let failures = 0;
function check(cond, msg, detail) {
  if (cond) {
    console.log('PASS  ' + msg);
  } else {
    failures++;
    console.error('FAIL  ' + msg + (detail ? '  (' + detail + ')' : ''));
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

// ── Synthetic station: monotonically numbered chunks so "live" and "2 s ago" ──
// are provably different byte sequences, not just different lengths.
const upstreamSockets = new Set();
const upstream = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' });
  let n = 0;
  const timer = setInterval(() => {
    const b = Buffer.alloc(CHUNK);
    b.writeUInt32BE(n, 0);
    for (let i = 4; i < b.length; i++) b[i] = (n * 17 + i) & 0xff;
    n++;
    try { res.write(b); } catch { /* client gone */ }
  }, CHUNK_MS);
  const stop = () => clearInterval(timer);
  req.on('close', stop);
  res.on('close', stop);
});
upstream.on('connection', s => { upstreamSockets.add(s); s.on('close', () => upstreamSockets.delete(s)); });

function httpGet(port, urlPath, opts = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (val) => { if (!settled) { settled = true; resolve(val); } };
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, headers: opts.headers || {} }, res => {
      const chunks = [];
      let n = 0;
      // Hard wall-clock deadline: a live stream always has bytes, so a socket
      // inactivity timer would never fire on the case we need to catch (an
      // endpoint that streams forever instead of refusing).
      const hardTimer = setTimeout(() => {
        finish({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), timedOut: true });
        req.destroy();
      }, opts.timeoutMs || 20000);
      const done = () => { clearTimeout(hardTimer); finish({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }); };
      res.on('data', c => {
        chunks.push(c); n += c.length;
        if (opts.maxBytes && n >= opts.maxBytes) {
          clearTimeout(hardTimer);
          finish({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
          req.destroy();
        }
      });
      res.on('end', done);
      res.on('error', e => { if (n > 0) done(); else { clearTimeout(hardTimer); reject(e); } });
    });
    req.on('error', e => { if (opts.maxBytes) { /* destroyed by us */ } else reject(e); });
  });
}

async function waitForHealth(port, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const r = await httpGet(port, '/health', { timeoutMs: 1000 });
      if (r.status === 200) return JSON.parse(r.body.toString('utf8'));
    } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error('relay did not become healthy');
}

(async () => {
  const watchdog = setTimeout(() => { console.error('FAIL  watchdog: test exceeded 60 s'); process.exit(1); }, 60000);
  watchdog.unref();

  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  const upstreamPort = upstream.address().port;
  const relayPort = await freePort();

  const relayPath = process.env.AGENT_RADIO_RELAY_PATH || path.join(__dirname, '..', 'app', 'agent-radio-relay-v11.2.js');
  // ── Memory bounds, exercised directly on the buffer ───────────────────────
  // The byte cap must evict by itself even when the age window has room: that is
  // what stops a 320 kbps stream eating the machine.
  try {
    const { TimeshiftBuffer } = require(relayPath);
    const byBytes = new TimeshiftBuffer({ id: 'unit-bytes', streamUrl: 'http://127.0.0.1/' });
    byBytes.windowSeconds = 900;
    byBytes.maxBytes = 30000;
    for (let i = 0; i < 20; i++) byBytes.push(Buffer.alloc(4096, i & 0xff));
    check(byBytes.bufferedBytes <= 30000 && byBytes.chunks.length < 20,
      'buffer byte cap evicts oldest chunks before the age window fills',
      `buffered=${byBytes.bufferedBytes} chunks=${byBytes.chunks.length}`);

    const byAge = new TimeshiftBuffer({ id: 'unit-age', streamUrl: 'http://127.0.0.1/' });
    byAge.windowSeconds = 2;
    byAge.push(Buffer.alloc(1000, 1));
    byAge.chunks[0].t0 = Date.now() - 5000;
    byAge.chunks[0].t1 = byAge.chunks[0].t0;
    byAge.push(Buffer.alloc(1000, 2));
    check(byAge.chunks.length === 1 && byAge.bufferedBytes === 1000,
      'buffer age cap evicts audio older than the window',
      `chunks=${byAge.chunks.length} buffered=${byAge.bufferedBytes}`);

    const aged = new TimeshiftBuffer({ id: 'unit-miss', streamUrl: 'http://127.0.0.1/' });
    aged.windowSeconds = 2;
    aged.push(Buffer.alloc(1000, 3));
    aged.chunks[0].t0 = Date.now() - 60000;
    aged.chunks[0].t1 = aged.chunks[0].t0;
    // Older than the oldest retained byte (-60 s) must be refused, not clamped
    // silently to the head.
    const miss = aged.locate(-90);
    check(miss.error === 'exhausted' && miss.windowSeconds > 50,
      'buffer reports exhaustion instead of returning stale bytes', JSON.stringify(miss));
  } catch (e) {
    check(false, 'buffer class is exported and testable', e.message);
  }

  const child = spawn(process.execPath, [relayPath], {
    env: {
      ...process.env,
      AGENT_RADIO_PORT: String(relayPort),
      AGENT_RADIO_TEST: '1',
      AGENT_RADIO_NO_OPEN: '1',
      AGENT_RADIO_TIMESHIFT_SECONDS: '3',
      AGENT_RADIO_TIMESHIFT_MAX_MB: '2',
      AGENT_RADIO_TIMESHIFT_MAX_STATIONS: '1',
      AGENT_RADIO_TIMESHIFT_IDLE_SECONDS: '4',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let relayLog = '';
  child.stdout.on('data', d => { relayLog += d; });
  child.stderr.on('data', d => { relayLog += d; });
  const exitPromise = new Promise(r => child.on('exit', r));

  const cleanup = async () => {
    try { child.kill('SIGTERM'); } catch {}
    await Promise.race([exitPromise, sleep(3000)]);
    for (const s of upstreamSockets) s.destroy();
    await new Promise(r => upstream.close(r));
  };

  try {
    const health = await waitForHealth(relayPort, 15000);
    check(health.ok === true, 'relay starts and /health is 200');
    check(health.timeshift && health.timeshift.maxBytesPerStation === 2 * 1024 * 1024,
      '/health reports the configured time-shift bounds', JSON.stringify(health.timeshift));

    // POST registration (the relay accepts registration from loopback only)
    const regBody = JSON.stringify({ stations: [{ id: 'testsrc', name: 'Synthetic Test', streamUrl: `http://127.0.0.1:${upstreamPort}/live` }] });
    const regRes = await new Promise((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port: relayPort, path: '/radio/register-stations', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(regBody) } }, res => {
        let b = ''; res.on('data', c => b += c); res.on('end', () => resolve({ status: res.statusCode, body: b }));
      });
      r.on('error', reject); r.end(regBody);
    });
    check(regRes.status === 200 && JSON.parse(regRes.body).accepted === 1, 'station registered', regRes.body);

    // 1. Regression: plain passthrough must not acquire a buffer.
    const passthrough = await httpGet(relayPort, '/stream/testsrc', { maxBytes: 16384 });
    check(passthrough.status === 200 && passthrough.body.length >= 16384,
      'plain /stream/:id still returns audio', `status=${passthrough.status} bytes=${passthrough.body.length}`);
    check(!passthrough.headers['x-agent-radio-timeshift'],
      'plain /stream/:id does not enable time-shift (old behaviour intact)');
    const liveHead = Buffer.from(passthrough.body.subarray(0, 32));

    // 2. Start the DVR and read from live.
    const tsLive = await httpGet(relayPort, '/stream/testsrc?timeshift=1', { maxBytes: 40960 });
    check(tsLive.status === 200 && tsLive.body.length >= 40960,
      '?timeshift=1 returns a live audio stream', `status=${tsLive.status} bytes=${tsLive.body.length}`);
    check(tsLive.headers['x-agent-radio-timeshift'] === '1', 'timeshift response is marked with X-Agent-Radio-Timeshift');
    check(/^audio\//.test(String(tsLive.headers['content-type'])), 'timeshift response keeps the audio content type',
      String(tsLive.headers['content-type']));

    // A media element sends `Range: bytes=0-` on an ORDINARY live request. Honouring that as a window
    // slice answered 206 with about 5 kB, so every station played a third of a second and stopped —
    // the failure a listener reports as "nothing plays in the app, though some blip". Live stays live.
    const tsLiveRanged = await httpGet(relayPort, '/stream/testsrc?timeshift=1',
      { maxBytes: 40960, headers: { Range: 'bytes=0-' } });
    check(tsLiveRanged.status === 200 && tsLiveRanged.body.length >= 40960,
      'live timeshift under Range: bytes=0- still streams (not a finite 206 slice)',
      `status=${tsLiveRanged.status} bytes=${tsLiveRanged.body.length}`);

    // Let ~4 s accumulate against a 3 s window: the oldest audio must be dropped.
    await sleep(4000);

    // 3. The window is filling and is bounded.
    const st = JSON.parse((await httpGet(relayPort, '/timeshift/testsrc')).body.toString('utf8'));
    check(st.enabled === true && st.recording === true, '/timeshift/:id reports an active recorder', JSON.stringify(st));
    check(st.windowSeconds > 2.0 && st.windowSeconds <= 3.5,
      'rolling window holds ~3 s after 4 s of audio (old audio evicted)',
      `windowSeconds=${st.windowSeconds}`);
    check(st.windowBytes > 0 && st.windowBytes <= 2 * 1024 * 1024,
      'window bytes are within the 2 MB per-station cap', `windowBytes=${st.windowBytes}`);

    // 4. Seek backwards: same station, different moment in the stream.
    const behind = await httpGet(relayPort, '/stream/testsrc?offset=-2', { maxBytes: 40960 });
    check(behind.status === 200 && behind.body.length >= 40960,
      'offset=-2 returns audio', `status=${behind.status} bytes=${behind.body.length}`);
    const actualOffset = Number(behind.headers['x-agent-radio-offset-seconds']);
    check(actualOffset <= -1.5 && actualOffset >= -3.0,
      'server states the actual start offset', `X-Agent-Radio-Offset-Seconds=${behind.headers['x-agent-radio-offset-seconds']}`);
    check(!Buffer.from(behind.body.subarray(0, 32)).equals(liveHead),
      'bytes at offset=-2 differ from the live bytes (a real seek, not a replay of the head)');

    // 5. Range within the window.
    const ranged = await httpGet(relayPort, '/stream/testsrc?offset=-2', {
      headers: { Range: 'bytes=0-4095' }, maxBytes: 100000,
    });
    check(ranged.status === 206 && ranged.body.length === 4096,
      'Range bytes=0-4095 yields exactly 4096 bytes as 206', `status=${ranged.status} bytes=${ranged.body.length}`);
    check(/^bytes 0-4095\/\d+$/.test(String(ranged.headers['content-range'])),
      'Content-Range describes the buffered window', String(ranged.headers['content-range']));

    // 6. Beyond the window: a stated 416, never silence.
    const tooOld = await httpGet(relayPort, '/stream/testsrc?offset=-600', { timeoutMs: 8000 });
    let oldBody = null;
    try { oldBody = JSON.parse(tooOld.body.toString('utf8')); } catch {}
    check(tooOld.status === 416, 'offset=-600 beyond the window returns 416', `status=${tooOld.status}`);
    check(oldBody && oldBody.ok === false && oldBody.error === 'timeshift-window-exhausted',
      'the 416 carries a stated JSON error',
      JSON.stringify(tooOld.body.subarray(0, 200).toString('utf8')));
    check(oldBody && oldBody.windowSeconds > 0 && oldBody.maxWindowSeconds === 3,
      'the error reports the available window and the configured maximum',
      oldBody ? `window=${oldBody.windowSeconds} max=${oldBody.maxWindowSeconds}` : 'no body');

    // 7. Client error, not a crash.
    const positive = await httpGet(relayPort, '/stream/testsrc?offset=30', { timeoutMs: 8000 });
    check(positive.status === 400, 'positive offset is rejected with 400', `status=${positive.status}`);

    // 8. Resume after a pause: a new request at a valid offset still works.
    const resumed = await httpGet(relayPort, '/stream/testsrc?offset=-1', { maxBytes: 16384 });
    check(resumed.status === 200 && resumed.body.length >= 16384,
      'resume after pause (new request at offset=-1) returns audio',
      `status=${resumed.status} bytes=${resumed.body.length}`);

    // 9. Idle reaping: with no listener, the station's buffer is released.
    await sleep(6500);
    const reaped = JSON.parse((await httpGet(relayPort, '/timeshift/testsrc')).body.toString('utf8'));
    check(reaped.enabled === false,
      'an unused station is reaped and its buffer released', JSON.stringify(reaped));
    const healthAfter = JSON.parse((await httpGet(relayPort, '/health')).body.toString('utf8'));
    check(healthAfter.timeshift && healthAfter.timeshift.stations === 0 && healthAfter.timeshift.bufferedBytes === 0,
      '/health confirms zero time-shift bytes retained after reaping', JSON.stringify(healthAfter.timeshift));
  } catch (e) {
    failures++;
    console.error('FAIL  unexpected error: ' + e.message);
    if (relayLog) console.error('--- relay log ---\n' + relayLog);
  } finally {
    await cleanup();
    clearTimeout(watchdog);
  }

  if (failures) {
    console.error(`\n${failures} FAILURE(S)`);
    process.exit(1);
  }
  console.log('\nALL TIMESHIFT TESTS PASSED');
  process.exit(0);
})();
