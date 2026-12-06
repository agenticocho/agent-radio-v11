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

// A correct table wired into one fetch point is the failure this whole letter was about, so the
// WIRING is asserted, not assumed. `streamUaFor` existing and answering correctly proves nothing
// about whether the proxy calls it -- and the redirect hop is the hop that gets missed: SomaFM
// answers on ice4.somafm.com and can redirect to another ice host, so a rule applied only to the
// first request is dropped exactly where it matters. Reading the two functions is the only offline
// way to see it; a behavioural test would need their server.
const fs = require('node:fs');
const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'agent-radio-relay-v11.2.js'), 'utf8');
function bodyOf(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `relay no longer defines ${name}()`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`could not read the body of ${name}()`);
}
for (const fn of ['openUpstream', 'resolveAudioUrl']) {
  const body = bodyOf(fn);
  assert.match(body, /streamUaFor\s*\(/, `${fn}() sends a fixed User-Agent — SomaFM would be refused at this hop`);
  assert.doesNotMatch(
    body,
    /'User-Agent'\s*:\s*STREAM_UA/,
    `${fn}() still hard-codes STREAM_UA where the per-host table belongs`,
  );
}

console.log(`PASS SomaFM proxied with UA ${JSON.stringify(relay.streamUaFor(SOMA))}, other hosts keep ${JSON.stringify(relay.STREAM_UA)}`);
console.log('PASS both fetch points (openUpstream, resolveAudioUrl) ask the per-host table');
