'use strict';
// The circle-of-fifths projection is arithmetic, so it can be pinned exactly.
//
// The whole Motion redesign rests on two numbers coming out of a chroma vector: an angle that means
// "which key", and a radius that means "how committed". If either is wrong, the ribbon is a pleasing
// lie. These tests fix the coordinate system, the projection's behaviour at its boundaries, and the
// shape of the summary that the panel prints.

const assert = require('node:assert/strict');
const path = require('node:path');
const H = require(path.join(__dirname, '..', 'app', 'agent-radio-harmonic-position.js'));

// ── the coordinate system itself ────────────────────────────────────────────────────────────────
// Multiplying a pitch class by 7 mod 12 walks the circle of fifths; if this drifts, every angle in
// the UI is wrong.
const expected = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: 7, 8: 8, 3: 9, 10: 10, 5: 11 };
for (const [pc, idx] of Object.entries(expected)) {
  assert.equal(H.fifthsIndex(Number(pc)), idx, `pitch class ${pc} should sit at fifths position ${idx}`);
}
// and the inverse has to round-trip, or keyName and the drawn angle disagree
for (let pc = 0; pc < 12; pc++) {
  assert.equal(H.pitchClassOfFifths(H.fifthsIndex(pc)), pc, `round trip failed for pitch class ${pc}`);
}
console.log('PASS  pitch classes map onto the circle of fifths and round-trip');

// ── a single pitch class: fully committed, at its own angle ─────────────────────────────────────
function single(pc) { const c = new Array(12).fill(0); c[pc] = 1; return c; }
const C = H.project(single(0));
assert.ok(Math.abs(C.radius - 1) < 1e-9, `one pitch class should give radius 1, got ${C.radius}`);
assert.ok(Math.abs(C.angle) < 1e-9, `C should sit at angle 0, got ${C.angle}`);
assert.equal(C.keyName, 'C');
const G = H.project(single(7));
assert.equal(G.keyName, 'G');
assert.ok(Math.abs(G.angle - Math.PI * 2 / 12) < 1e-9, 'G should be one twelfth clockwise from C');
console.log('PASS  a single pitch class projects to radius 1 at its own position');

// ── note gravity and key identity are different questions, and both are asked here ─────────────
// A C major triad's NOTES sit at 0°, 30° and 120° on the circle, so their mean gravity falls between
// them — near D. That is not a bug, it is what the notes average to. "The key" is a profile question.
const CM = new Array(12).fill(0); CM[0] = 1; CM[4] = 1; CM[7] = 1;   // C E G
const gravity = H.project(CM);
assert.ok(gravity && gravity.radius > 0.2 && gravity.radius <= 1,
  `a triad should have a measurable centre of gravity, got ${gravity && gravity.radius}`);
assert.notEqual(gravity.keyName, 'C',
  'the notes of a C triad do not average to C — if this ever passes, the model has been changed by accident');

const cMajor = H.keyFromChroma(CM);
assert.equal(cMajor.keyName, 'C', `C E G is C major, got ${cMajor.keyName} ${cMajor.mode}`);
assert.equal(cMajor.mode, 'major');
assert.ok(cMajor.confidence > 0 && cMajor.confidence <= 1, `confidence should be a fraction, got ${cMajor.confidence}`);

const Am = new Array(12).fill(0); Am[9] = 1; Am[0] = 1; Am[4] = 1;   // A C E
const aMinor = H.keyFromChroma(Am);
assert.equal(aMinor.keyName, 'A', `A C E is A minor, got ${aMinor.keyName} ${aMinor.mode}`);
assert.equal(aMinor.mode, 'minor');
console.log('PASS  a triad identifies as its key (C major / A minor) while its note gravity sits elsewhere');

// one pitch class is genuinely ambiguous as a key, and must not report certainty
const lonely = H.keyFromChroma(new Array(12).fill(0).map((_, i) => i === 0 ? 1 : 0));
assert.ok(lonely && lonely.confidence < 0.5, `a single pitch class should be unsure, got ${lonely && lonely.confidence}`);
console.log('PASS  a single pitch class declines to be confident about the key');

// ── uniform chroma: no key at all ──────────────────────────────────────────────────────────────
const flat = H.project(new Array(12).fill(1));
assert.ok(flat.radius < 1e-9, `equal weights cancel to radius 0, got ${flat.radius}`);
console.log('PASS  equal weights across all twelve cancel to radius 0');

// ── nothing to weigh ───────────────────────────────────────────────────────────────────────────
assert.equal(H.project(new Array(12).fill(0)), null, 'an empty chroma has no position');
assert.equal(H.project(null), null);
console.log('PASS  an empty chroma returns null rather than a made-up position');

// ── distances ──────────────────────────────────────────────────────────────────────────────────
assert.equal(H.fifthsDistance(0, 0), 0);
assert.equal(H.fifthsDistance(0, 1), 1);
assert.equal(H.fifthsDistance(0, 6), 6, 'the circle is 12 wide, so 6 is the furthest');
assert.equal(H.fifthsDistance(1, 11), 2, 'distance wraps the short way round');
assert.equal(H.fifthsDistance(0, 11), 1);
assert.equal(H.angleDelta(350 * Math.PI / 180, 10 * Math.PI / 180), 20, 'angle deltas wrap across zero');
assert.equal(H.angleDelta(10 * Math.PI / 180, 350 * Math.PI / 180), -20);
console.log('PASS  distances and angle deltas take the short way round');

// ── the summary the panel prints ───────────────────────────────────────────────────────────────
function series(fromPc, toPc, seconds, stepMs) {
  const out = [];
  for (let t = 0; t <= seconds * 1000; t += stepMs) {
    const pc = t >= seconds * 1000 / 2 ? toPc : fromPc;
    const k = H.keyFromChroma(single(pc));
    out.push({ t, angle: k.angle, radius: 1, fifths: k.fifths, sigFifths: H.signatureFifths(k.tonic, k.mode),
               keyName: k.keyName, mode: k.mode, entropy: 1, density: 0.5 });
  }
  return out;
}

// a track that moves C -> G and stays there: one modulation, and it did not come home
const moved = H.summarise(series(0, 7, 60, 500));
assert.equal(moved.modulations, 1, `expected 1 modulation, got ${moved.modulations}`);
assert.ok(moved.modulationRatePerMin > 0.5 && moved.modulationRatePerMin < 1.5, `rate looked wrong: ${moved.modulationRatePerMin}`);
assert.ok(moved.fifthsTravelled >= 1, 'the journey C to G should register as travelled fifths');
assert.ok(moved.events.some(e => e.kind === 'modulation' && e.from === 'C' && e.to === 'G'), 'the modulation should name both ends');
console.log('PASS  a move from C to G registers as one modulation, with both keys named');

// a track that never leaves its key: no modulations and no invented events
const still = H.summarise(series(0, 0, 60, 500));
assert.equal(still.modulations, 0);
assert.equal(still.events.length, 0, `a stationary track should raise no events, got ${JSON.stringify(still.events)}`);
console.log('PASS  a stationary track raises no events at all');

// it left and came back: a return-home event, which is the question a listener actually asks
// C -> A -> C: three fifths out and back. A one-fifth excursion (C -> G -> C) is a tonicisation, not a
// journey, and the summary deliberately does not call that coming home.
const home = [];
for (const pc of [0, 0, 0, 9, 9, 9, 0, 0, 0]) {
  const k = H.keyFromChroma(single(pc));
  home.push({ t: home.length * 10000, angle: k.angle, radius: 1, fifths: k.fifths,
              sigFifths: H.signatureFifths(k.tonic, k.mode), keyName: k.keyName, mode: k.mode, entropy: 1 });
}
const round = H.summarise(home);
assert.ok(round.events.some(e => e.kind === 'return-home'), `expected a return-home event, got ${JSON.stringify(round.events.map(e => e.kind))}`);
assert.ok(round.returnRatio > 0.9, `coming back should read as a high return ratio, got ${round.returnRatio}`);
console.log('PASS  a departure and a return is recorded as coming home');

// an ambiguous frame never counts as a modulation, however far the angle swings
const fuzzy = [
  { t: 0, angle: 0, radius: 0.1, fifths: 0, keyName: 'C', entropy: 1 },
  { t: 1000, angle: Math.PI, radius: 0.1, fifths: 6, keyName: 'F#', entropy: 1 }
];
assert.equal(H.summarise(fuzzy).modulations, 0, 'a swing between two unclear frames is not a key change');
console.log('PASS  an unclear frame cannot manufacture a modulation');

// too short to say anything: no rate, no return claim
const brief = H.summarise(series(0, 7, 0.4, 100));
assert.equal(brief.modulationRatePerMin, 0);
assert.equal(brief.returnRatio, null);
console.log('PASS  a series too short to summarise declines to claim a rate');


// C major and A minor are the same point on the circle: moving between them is not a modulation, and
// a key estimate that alternates between them must not be reported as one.
const relative = [];
for (let i = 0; i < 40; i++) {
  const tonic = i % 2 ? 0 : 9;           // alternating C major / A minor
  const mode = i % 2 ? 'major' : 'minor';
  relative.push({ t: i * 500, angle: 0, radius: 1, fifths: H.fifthsIndex(tonic),
                  sigFifths: H.signatureFifths(tonic, mode),
                  keyName: H.NOTE_NAMES[tonic], mode, entropy: 1 });
}
assert.equal(H.summarise(relative).modulations, 0,
  `relative keys are the same signature; got ${H.summarise(relative).modulations} modulations`);
console.log('PASS  C major alternating with A minor is not a modulation');

console.log('\nALL HARMONIC POSITION TESTS PASSED');
