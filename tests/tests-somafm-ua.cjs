'use strict';
// SomaFM is one host with a gate rather than a policy problem.
//
// The relay refuses to proxy a station only when linkOutForStream() names it. SomaFM used to be in
// that list; the owner vacated it on 2026-12-01, so SomaFM must be proxied like anything else — and
// that only works if the proxy sends a User-Agent SomaFM accepts. Measured: 200 + audio for
// 'VLC/3.0.20 LibVLC/3.0.20', 403 for the relay's own string. This keeps the two halves together:
// no link-out, and a UA the host names.
//
// Loads the relay module (it exports without starting a server) — offline, no network.

const assert = require('node:assert/strict');
const path = require('node:path');

// The relay logs a catalogue-load warning when it is required without a catalogue present. That is
// expected here — this test wants its pure functions, not its data — so the warning is swallowed
// rather than left to look like a failure in the suite output.
const realError = console.error;
console.error = () => {};
let relay;
try {
  relay = require(path.join(__dirname, '..', 'app', 'agent-radio-relay-v11.2.js'));
} finally {
  console.error = realError;
}

const SOMA = 'https://ice4.somafm.com/beatblender-128-mp3';
const OTHER = 'https://example.com/stream.mp3';

assert.equal(typeof relay.streamUaFor, 'function', 'relay no longer exports streamUaFor');
assert.equal(relay.linkOutForStream(SOMA), null, 'SomaFM is link-out-only again — the owner vacated that');
assert.match(relay.streamUaFor(SOMA), /VLC|LibVLC/, 'SomaFM would get 403: the proxy UA is not one they accept');
assert.equal(relay.streamUaFor(OTHER), relay.STREAM_UA, 'non-SomaFM hosts must keep the default proxy UA');

// The audio fix is useless if the metadata probe still introduces itself as us: the station plays and
// the title stays blank, which reads as a broken station rather than a gate. Both call sites are
// checked in source because they are the two places a future edit would drop the rule.
const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'app', 'agent-radio-relay-v11.2.js'), 'utf8');
const icyProbe = src.slice(src.indexOf('function fetchIcy'), src.indexOf('function fetchIcy') + 900);
assert.match(icyProbe, /streamUaFor\(/, 'the ICY metadata probe does not use the per-host User-Agent — titles will be blank on SomaFM');

// ...and the same wiring question at the two STREAM fetch points, not just the metadata probe. A
// correct table called from the probe but not from the proxy is the failure this letter describes,
// and the hop that gets missed is the redirect: SomaFM answers on ice4.somafm.com and can redirect
// to another ice host, so a rule applied only to the first request is dropped where it matters.
const fs = require('node:fs');
const relaySource = fs.readFileSync(path.join(__dirname, '..', 'app', 'agent-radio-relay-v11.2.js'), 'utf8');
function bodyOf(name) {
  const start = relaySource.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `relay no longer defines ${name}()`);
  const open = relaySource.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < relaySource.length; i += 1) {
    if (relaySource[i] === '{') depth += 1;
    else if (relaySource[i] === '}') {
      depth -= 1;
      if (depth === 0) return relaySource.slice(open, i + 1);
    }
  }
  throw new Error(`could not read the body of ${name}()`);
}
for (const fn of ['openUpstream', 'resolveAudioUrl']) {
  const body = bodyOf(fn);
  assert.match(body, /streamUaFor\s*\(/, `${fn}() sends a fixed User-Agent — SomaFM would be refused at this hop`);
  assert.doesNotMatch(body, /'User-Agent'\s*:\s*STREAM_UA/, `${fn}() still hard-codes STREAM_UA where the per-host table belongs`);
}
console.log('PASS openUpstream and resolveAudioUrl both ask the per-host table');

console.log(`PASS SomaFM proxied with UA ${JSON.stringify(relay.streamUaFor(SOMA))}, other hosts keep ${JSON.stringify(relay.STREAM_UA)}`);
