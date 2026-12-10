/**
 * Harmonic position — where a chroma vector sits on the circle of fifths, and how that moves.
 *
 * The circle of fifths is a real coordinate system, not a diagram: multiplying a pitch class by 7
 * (mod 12) walks the fifths, so C=0, G=1, D=2, A=3, E=4, B=5, F#=6, C#=7, G#=8, D#=9, A#=10, F=11.
 * Treating those as angles and taking the weighted vector sum of the 12 chroma bins gives two numbers
 * per frame, and both are meaningful:
 *
 *   angle   which key the music is in — the weighted mean direction around the circle
 *   radius  how committed it is to that key, 0 = spread across many, 1 = one pitch class dominating
 *
 * That pair is the whole of this module's model. Time is the caller's business.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AgentRadioHarmonicPosition = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = 'agent-radio-harmonic-position-v1';
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const TAU = Math.PI * 2;

  // pitch class -> position on the circle of fifths (0 = C at the top)
  function fifthsIndex(pc) {
    return ((pc % 12) + 12) % 12 * 7 % 12;
  }

  // inverse: circle position -> pitch class
  function pitchClassOfFifths(index) {
    return ((index % 12) + 12) % 12 * 7 % 12;
  }

  /**
   * Project a chroma vector (12 non-negative weights, C..B) onto the circle of fifths.
   * Returns {angle, radius, fifths, key, keyName, power} or null if there is nothing to weigh.
   *
   * angle   radians, 0 = C, increasing clockwise around the circle
   * radius  0..1 resultant length, normalised by total weight
   * fifths  the circle position nearest the resultant, 0..11 (0 = C, 1 = G, ... 11 = F)
   * power   the raw resultant magnitude, useful for ranking frames by how decided they are
   */
  function project(chroma) {
    if (!Array.isArray(chroma) || chroma.length !== 12) return null;
    let total = 0;
    for (let i = 0; i < 12; i++) {
      const w = Number(chroma[i]);
      if (Number.isFinite(w) && w > 0) total += w;
    }
    if (!(total > 0)) return null;

    let x = 0, y = 0;
    for (let pc = 0; pc < 12; pc++) {
      const w = Number(chroma[pc]);
      if (!Number.isFinite(w) || w <= 0) continue;
      const angle = TAU * fifthsIndex(pc) / 12;
      x += w * Math.cos(angle);
      y += w * Math.sin(angle);
    }
    const power = Math.sqrt(x * x + y * y);
    const angle = (Math.atan2(y, x) + TAU) % TAU;
    const fifths = Math.round(angle / TAU * 12) % 12;
    const pc = pitchClassOfFifths(fifths);
    return {
      angle,
      radius: power / total,
      fifths,
      key: pc,
      keyName: NOTE_NAMES[pc],
      power
    };
  }

  // ── key identification, which is a different question from note gravity ──────────────────────
  //
  // project() above answers "where is the centre of gravity of the notes". For a C major triad that
  // is NOT C: C, E and G sit at 0°, 120° and 30° on the circle, so their mean lands between them —
  // near D. Musicians mean something else by "the key", and the standard answer is Krumhansl's key
  // profiles: correlate the chroma against the 12 major and 12 minor profiles and take the best.
  const PROFILE_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const PROFILE_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  function correlation(a, b) {
    let ma = 0, mb = 0;
    for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; }
    ma /= 12; mb /= 12;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < 12; i++) {
      const x = a[i] - ma, y = b[i] - mb;
      num += x * y; da += x * x; db += y * y;
    }
    if (!(da > 0) || !(db > 0)) return 0;
    return num / Math.sqrt(da * db);
  }

  /**
   * Which key is this chroma in? Returns {tonic, mode, keyName, fifths, angle, confidence, scores} or
   * null. confidence is the margin between the best and the runner-up, mapped to 0..1 — a chroma that
   * fits two keys equally reports low confidence rather than picking one and sounding sure.
   */
  function keyFromChroma(chroma) {
    if (!Array.isArray(chroma) || chroma.length !== 12) return null;
    let total = 0;
    for (let i = 0; i < 12; i++) { const v = Number(chroma[i]); if (Number.isFinite(v) && v > 0) total += v; }
    if (!(total > 0)) return null;

    const scores = [];
    for (let tonic = 0; tonic < 12; tonic++) {
      const rotatedMaj = new Array(12), rotatedMin = new Array(12);
      for (let i = 0; i < 12; i++) {
        rotatedMaj[i] = PROFILE_MAJOR[(i - tonic + 12) % 12];
        rotatedMin[i] = PROFILE_MINOR[(i - tonic + 12) % 12];
      }
      scores.push({ tonic, mode: 'major', r: correlation(chroma, rotatedMaj) });
      scores.push({ tonic, mode: 'minor', r: correlation(chroma, rotatedMin) });
    }
    scores.sort((a, b) => b.r - a.r);
    const best = scores[0], second = scores[1];
    const margin = best.r - second.r;
    const fifths = fifthsIndex(best.tonic);
    return {
      tonic: best.tonic,
      mode: best.mode,
      keyName: NOTE_NAMES[best.tonic],
      fifths,
      angle: TAU * fifths / 12,
      confidence: Math.max(0, Math.min(1, margin / 0.25)),
      scores
    };
  }

  // The position a key occupies on the circle of fifths is its SIGNATURE position: a minor key sits
  // with its relative major (tonic + 3 semitones). C major and A minor are the same point. Comparing
  // tonic letters instead makes every relative shift look like a modulation, which is most of a
  // flickering key estimate.
  function signatureFifths(tonic, mode) {
    const majorTonic = (String(mode).toLowerCase() === 'minor') ? (tonic + 3) % 12 : tonic;
    return fifthsIndex(majorTonic);
  }

  // Shortest distance between two circle positions, in fifths (0..6).
  function fifthsDistance(a, b) {
    const d = Math.abs(((a - b) % 12 + 12) % 12);
    return Math.min(d, 12 - d);
  }

  // Signed turn between two angles, in degrees, wrapped to (-180, 180].
  function angleDelta(a, b) {
    let d = (b - a) * 180 / Math.PI;
    while (d <= -180) d += 360;
    while (d > 180) d -= 360;
    return d;
  }

  /**
   * Fold a series of samples into the numbers a listener would want to read.
   * A sample is {t, angle, radius, entropy?, centroid?, density?} with t in milliseconds.
   */
  function summarise(samples, opts) {
    opts = opts || {};
    const modTurnDeg = opts.modTurnDeg == null ? 30 : opts.modTurnDeg;
    const clarityFloor = opts.clarityFloor == null ? 0.55 : opts.clarityFloor;
    const out = {
      version: VERSION,
      samples: 0,
      seconds: 0,
      modulations: 0,
      modulationRatePerMin: 0,
      fifthsTravelled: 0,
      maxAwayFromHome: 0,
      returnRatio: null,
      clarityMean: null,
      clarityRise: null,
      entropyRange: null,
      events: []
    };
    if (!Array.isArray(samples) || samples.length < 2) return out;

    const first = samples[0];
    const last = samples[samples.length - 1];
    out.samples = samples.length;
    out.seconds = Math.max(0, (last.t - first.t) / 1000);

    let travelled = 0, claritySum = 0, clarityN = 0;
    let entMin = Infinity, entMax = -Infinity;
    // A modulation is a change of committed key POSITION, sustained enough not to be flicker.
    //
    // An angle threshold is the wrong instrument here: one fifth is exactly 30 degrees, the smallest
    // key change there is, and floating-point rounds it to 29.999999... so a threshold of ">= 30"
    // silently rejects every single-fifth move. Comparing circle positions has no such edge, and
    // requiring the change to persist removes single-frame flips from an ambiguous passage.
    const confirm = opts.confirmSamples == null ? 8 : opts.confirmSamples;
    // Two changes this close together are almost always one unstable reading, not two modulations.
    const minGapMs = opts.minGapMs == null ? 12000 : opts.minGapMs;
    let lastModulationAt = -Infinity;
    const eventGap = opts.eventGapMs == null ? 12000 : opts.eventGapMs;
    const lastByKind = Object.create(null);
    const mayEmit = (kind, t) => (lastByKind[kind] == null || (t - lastByKind[kind]) >= eventGap);
    const mark = (kind, t) => { lastByKind[kind] = t; };
    let committedFifths = null, pendingFifths = null, pendingCount = 0, pendingStartT = null;
    let maxAwayFromHome = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (typeof s.radius === 'number') { claritySum += s.radius; clarityN++; }
      if (typeof s.sigFifths === 'number' && typeof first.sigFifths === 'number') {
        const away = fifthsDistance(s.sigFifths, first.sigFifths);
        if (away > maxAwayFromHome) maxAwayFromHome = away;
      }
      if (typeof s.entropy === 'number' && Number.isFinite(s.entropy)) {
        if (s.entropy < entMin) entMin = s.entropy;
        if (s.entropy > entMax) entMax = s.entropy;
      }
      if (i > 0) {
        const prev = samples[i - 1];
        if (typeof prev.sigFifths === 'number' && typeof s.sigFifths === 'number') {
          travelled += fifthsDistance(prev.sigFifths, s.sigFifths);
        }
        // Key position, committed only while the frame is clear enough to mean anything.
        const confidence = typeof s.confidence === 'number' ? s.confidence : s.radius;
        if (typeof s.sigFifths === 'number' && typeof confidence === 'number' && confidence >= clarityFloor) {
          if (committedFifths === null) {
            committedFifths = s.sigFifths;
          } else if (s.sigFifths !== committedFifths) {
            if (pendingFifths === s.sigFifths) pendingCount++;
            else { pendingFifths = s.sigFifths; pendingCount = 1; pendingStartT = s.t; }
            if (pendingCount >= confirm && (s.t - lastModulationAt) >= minGapMs) {
              const turn = (typeof s.angle === 'number' && typeof prev.angle === 'number')
                ? angleDelta(prev.angle, s.angle) : 0;
              out.modulations++;
              // Report the key we LEFT, taken from the committed position rather than the previous
              // sample: by the time a change is confirmed, the previous sample is already the new key.
              const leftName = NOTE_NAMES[pitchClassOfFifths(committedFifths)];
              out.events.push({
                kind: 'modulation',
                t: pendingStartT == null ? s.t : pendingStartT,
                from: leftName,
                to: s.keyName || null,
                fifthsFrom: committedFifths,
                fifthsTo: s.sigFifths,
                mode: s.mode || null,
                turnDeg: Math.round(turn),
                radius: +s.radius.toFixed(3)
              });
              committedFifths = s.sigFifths;
              pendingFifths = null;
              pendingCount = 0;
              lastModulationAt = s.t;
            }
          } else {
            pendingFifths = null;
            pendingCount = 0;
          }
        }
      }
      // Tension peak: a local maximum of harmonic entropy that stands out.
      if (i > 0 && i < samples.length - 1) {
        const p = samples[i - 1], n = samples[i + 1];
        const e = s.entropy, pe = p.entropy, ne = n.entropy;
        if ([e, pe, ne].every(v => typeof v === 'number' && Number.isFinite(v)) &&
            e > pe && e >= ne && e - Math.min(pe, ne) >= (opts.peakRise || 1.0)) {
          out.events.push({ kind: 'tension-peak', t: s.t, entropy: +e.toFixed(2) });
        }
      }
      // Density surge, if the caller supplied density.
      if (i > 0 && i < samples.length - 1) {
        const p = samples[i - 1], n = samples[i + 1];
        const d = s.density, pd = p.density, nd = n.density;
        if ([d, pd, nd].every(v => typeof v === 'number' && Number.isFinite(v)) &&
            d > pd && d >= nd && d - Math.min(pd, nd) >= (opts.surgeRise || 0.45)) {
          out.events.push({ kind: 'density-surge', t: s.t, density: +d.toFixed(2) });
        }
      }
    }

    out.fifthsTravelled = travelled;
    out.maxAwayFromHome = maxAwayFromHome;
    out.clarityMean = clarityN ? claritySum / clarityN : null;
    if (typeof first.radius === 'number' && typeof last.radius === 'number') {
      out.clarityRise = +(last.radius - first.radius).toFixed(3);
    }
    if (entMin !== Infinity) out.entropyRange = [+entMin.toFixed(2), +entMax.toFixed(2)];
    if (out.seconds > 1) {
      out.modulationRatePerMin = +(out.modulations / (out.seconds / 60)).toFixed(2);
      // Did it come home? Compare the opening position with the closing one, needing enough travel
      // for the question to mean anything.
      const home = fifthsDistance(first.sigFifths == null ? first.fifths : first.sigFifths,
                                 last.sigFifths == null ? last.fifths : last.sigFifths);
      out.returnRatio = travelled > 0 ? +(1 - Math.min(1, home / 6)).toFixed(3) : null;
      // "Came home" only means something if it went somewhere: a track that stayed in its key for a
      // minute did not return anywhere, and reporting that it did would be an invented event.
      if (maxAwayFromHome >= (opts.returnNeedsFifths == null ? 2 : opts.returnNeedsFifths) &&
          home <= 1 && out.seconds >= (opts.returnAfterSeconds || 20)) {
        out.events.push({ kind: 'return-home', t: last.t, from: first.keyName, to: last.keyName,
                          fifthsApart: home, maxAwayFromHome });
      }
    }
    out.events.sort((a, b) => a.t - b.t);
    return out;
  }

  return {
    VERSION, NOTE_NAMES,
    fifthsIndex, pitchClassOfFifths, signatureFifths, project, keyFromChroma, fifthsDistance, angleDelta, summarise, correlation
  };
});
