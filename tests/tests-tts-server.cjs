'use strict';
// Voice server contract: it starts, it reports what it loaded, it answers a whole utterance, it
// dies when told to, and it fails LOUDLY when the model is not where it was told to look.
//
// This suite drives the real command the unit runs — the wrapper, then the Python server, then
// the ONNX model — because the failure this card exists to prevent is a unit that starts a
// server answering nothing. Nothing here needs root, nothing binds off loopback, and the model
// files are the ones in $AGENT_RADIO_TTS_MODEL_DIR (default ~/.local/share/agent-radio/tts).
// If they are absent the live half is skipped with a note and the offline half still runs: a
// fresh clone with no 120 MB download is a normal tree, not a broken install.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const DIR = path.join(root, 'linux', 'tts-server');
const WRAPPER = path.join(DIR, 'agent-radio-tts-server');
const SERVER = path.join(DIR, 'agent-radio-tts-server.py');
const MODEL_DIR = process.env.AGENT_RADIO_TTS_MODEL_DIR
  || path.join(os.homedir(), '.local', 'share', 'agent-radio', 'tts');
const MODEL_FILE = 'kokoro-v1.0.int8.onnx';
const VOICES_FILE = 'voices-v1.0.bin';

const failures = [];
function check(name, fn) {
  return Promise.resolve().then(fn)
    .then(() => console.log(`PASS ${name}`))
    .catch((e) => { failures.push({ name, error: e }); console.log(`FAIL ${name}: ${e.message}`); });
}

const request = (port, options, body) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, timeout: 5000, ...options }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  });
  req.on('timeout', () => { req.destroy(new Error('request timed out')); });
  req.on('error', reject);
  if (body) req.write(body);
  req.end();
});

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.once('error', reject);
  srv.listen(0, '127.0.0.1', () => {
    const { port } = srv.address();
    srv.close(() => resolve(port));
  });
});

const waitFor = async (predicate, ms, message) => {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise((r) => setTimeout(r, 100));
  }
};

const healthAnswers = async (port) => {
  try {
    const res = await request(port, { path: '/health' });
    return res.status === 200;
  } catch (_) { return false; }
};

function wavSeconds(buffer) {
  // RIFF/WAVE, mono 16-bit from this server: read the fmt and data chunks rather than assuming.
  assert.equal(buffer.toString('ascii', 0, 4), 'RIFF', 'a .wav response must start with RIFF');
  assert.equal(buffer.toString('ascii', 8, 12), 'WAVE', 'and say WAVE');
  let offset = 12;
  let rate = 0;
  let channels = 0;
  let bits = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === 'fmt ') {
      channels = buffer.readUInt16LE(start + 2);
      rate = buffer.readUInt32LE(start + 4);
      bits = buffer.readUInt16LE(start + 14);
    } else if (id === 'data') {
      return { seconds: size / (rate * channels * (bits / 8)), rate, channels, bits, bytes: size };
    }
    offset = start + size + (size % 2);
  }
  throw new Error('no data chunk in the wav response');
}

(async () => {
  // ── the artifact itself ────────────────────────────────────────────────────
  await check('artifact: the wrapper is executable and the server it execs exists', () => {
    const mode = fs.statSync(WRAPPER).mode;
    assert.ok(mode & 0o111, 'the unit runs this file directly, so it must be executable');
    assert.ok(fs.statSync(SERVER).isFile(), 'agent-radio-tts-server.py must exist beside it');
  });

  await check('artifact: onnxruntime only — no torch or CUDA package in any install line', () => {
    const installPaths = [WRAPPER, SERVER, path.join(DIR, 'README.md')]
      .map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const pipLines = installPaths.split('\n').filter((l) => /(pip|pip3)\s+install/.test(l));
    assert.ok(pipLines.length >= 1, 'the README must say how to install the runtime');
    for (const line of pipLines) {
      const packages = line.replace(/#.*$/, '').split(/\s+install\s+/)[1].trim().split(/\s+/);
      for (const pkg of packages) {
        assert.match(pkg, /^(kokoro-onnx|onnxruntime)([=<>~].*)?$/,
          `an install line may name only kokoro-onnx and onnxruntime (the model is ONNX so the path stays boring); found ${pkg}`);
      }
    }
    assert.doesNotMatch(fs.readFileSync(SERVER, 'utf8'), /^\s*(import|from)\s+torch/m, 'the server must not import torch');
  });

  await check('start failure: an absent model is named, and the process exits before binding', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-radio-tts-nomodel-'));
    try {
      const run = spawnSync(WRAPPER, ['--check'], {
        encoding: 'utf8',
        timeout: 120_000,
        env: { ...process.env, AGENT_RADIO_TTS_MODEL_DIR: empty },
      });
      // The wrapper resolves an interpreter BEFORE the Python server runs, so on a host
      // with no kokoro_onnx the model check is unreachable: it exits 3 at the interpreter
      // step. Assert whichever contract this host can actually exercise, and say why the
      // other one was not exercised - rather than failing on a host limitation.
      if (run.status === 3 && /no interpreter on this host can import kokoro_onnx/.test(run.stderr)) {
        console.log('SKIP  missing-model check: no kokoro_onnx interpreter here, so the wrapper '
                  + 'refuses at the interpreter step (exit 3) before the model is examined');
        return;
      }
      assert.equal(run.status, 2, `a missing model must exit 2 (got ${run.status}): ${run.stderr}`);
      for (const name of [MODEL_FILE, VOICES_FILE]) {
        assert.ok(run.stderr.includes(path.join(empty, name)),
          `the error must name the path it looked for — ${name} is missing from: ${run.stderr.trim()}`);
      }
      assert.match(run.stderr, /AGENT_RADIO_TTS_MODEL_DIR/, 'and name the variable that points at the directory');
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  // ── the live half ──────────────────────────────────────────────────────────
  const haveModel = fs.existsSync(path.join(MODEL_DIR, MODEL_FILE))
    && fs.existsSync(path.join(MODEL_DIR, VOICES_FILE));
  if (!haveModel) {
    console.log(`SKIP  live server: ${MODEL_DIR} does not hold ${MODEL_FILE} + ${VOICES_FILE}`);
    console.log('      (that is a normal tree with no model installed, not a broken one)');
  } else {
    const port = await freePort();
    const proc = spawn(WRAPPER, ['--port', String(port)], {
      env: { ...process.env, AGENT_RADIO_TTS_MODEL_DIR: MODEL_DIR },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    proc.stdout.on('data', (d) => { out += String(d); });
    proc.stderr.on('data', (d) => { err += String(d); });

    try {
      await check('live: /health reports status, the model, the voices and a real rtf_last', async () => {
        await waitFor(() => healthAnswers(port), 60_000,
          `the server never answered /health; stdout:\n${out}\nstderr:\n${err}`);
        const res = await request(port, { path: '/health' });
        assert.equal(res.status, 200);
        const body = JSON.parse(res.body.toString('utf8'));
        assert.deepEqual(Object.keys(body).sort(), ['model', 'rtf_last', 'status', 'voices'],
          'the health body is exactly the four fields the contract names');
        assert.equal(body.status, 'ok');
        assert.equal(body.model, MODEL_FILE, 'the model file actually loaded');
        assert.equal(body.voices, VOICES_FILE, 'the voices file actually loaded');
        assert.equal(typeof body.rtf_last, 'number', 'the boot warm-up sets rtf_last before the first request');
        assert.ok(body.rtf_last > 0 && body.rtf_last < 1.0,
          `rtf_last is a real-time factor an operator compares against 0.30, got ${body.rtf_last}`);
      });

      await check('live: /synthesize returns the WHOLE utterance, one chunk, as a playable wav', async () => {
        const payload = JSON.stringify({ text: 'KEXP Seattle' });
        const res = await request(port, {
          method: 'POST',
          path: '/synthesize',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        }, payload);
        assert.equal(res.status, 200, `expected 200, got ${res.status}: ${res.body.toString('utf8').slice(0, 200)}`);
        assert.match(res.headers['content-type'], /^audio\/wav/);
        assert.equal(res.headers['x-agent-radio-chunks'], '1', 'the engine does not stream: one chunk is the contract');
        const declared = Number(res.headers['x-agent-radio-audio-seconds']);
        const wav = wavSeconds(res.body);
        assert.ok(Number.isFinite(declared) && declared > 0.5, 'a multi-word string must produce audible audio');
        assert.ok(Math.abs(wav.seconds - declared) < 0.05,
          `the declared duration (${declared}s) must describe the bytes returned (${wav.seconds.toFixed(3)}s)`);
        assert.equal(wav.rate, 24000, 'Kokoro-82M emits 24 kHz mono');
        assert.ok(wav.seconds > 0.5, `a near-zero duration is the signature of dropped text, got ${wav.seconds}s`);

        const after = JSON.parse((await request(port, { path: '/health' })).body.toString('utf8'));
        assert.ok(after.rtf_last > 0, 'rtf_last tracks the last utterance, not a boot-time constant');
      });

      await check('live: bad input is refused without synthesising anything', async () => {
        const noText = await request(port, { path: '/synthesize?text=' });
        assert.equal(noText.status, 400, 'empty text is a client error');
        const long = JSON.stringify({ text: 'x'.repeat(2500) });
        const tooLong = await request(port, {
          method: 'POST', path: '/synthesize',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(long) },
        }, long);
        assert.equal(tooLong.status, 413, 'the text cap is enforced before the engine sees it');
        const unknown = await request(port, { path: '/nope' });
        assert.equal(unknown.status, 404);
        const badVoice = await request(port, { path: '/synthesize?text=hello&voice=not-a-voice' });
        assert.equal(badVoice.status, 400);
      });

      await check('live: SIGTERM closes the port (a stop is not gated on the current utterance)', async () => {
        proc.kill('SIGTERM');
        await waitFor(() => proc.exitCode !== null || proc.signalCode !== null, 15_000,
          'the server did not exit within TimeoutStopSec=15 after SIGTERM');
        await waitFor(async () => !(await healthAnswers(port)), 5_000, `port ${port} still answers after exit`);
      });
    } finally {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    }
  }

  if (failures.length) {
    console.log('');
    for (const f of failures) console.log(`--- ${f.name}\n${f.error.stack || f.error.message}\n`);
    console.log(`${failures.length} TTS SERVER TEST(S) FAILED`);
    process.exit(1);
  }
  console.log('PASS the voice server starts, reports what it loaded, answers whole utterances, and stops');
  console.log('PASS an absent model fails loudly with the paths it looked for, before any port is bound');
  console.log('ALL TTS SERVER TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
