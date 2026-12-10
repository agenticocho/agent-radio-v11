#!/usr/bin/env node
'use strict';
// Analyse a captured radio session offline, through the same engine the live page runs.
//
// The engine consumes a frequency-domain array (dBFS per bin) rather than an AnalyserNode, so a WAV and a
// plain radix-2 FFT are enough to reproduce exactly what the app measures — 20 minutes in seconds instead
// of real time, with no browser, no autoplay policy and no stalled stream.
//
//   node tools/harmonic-session.mjs <file.wav> [--hop 0.5] [--window 300]
//
// Prints a summary per whole session and per window, in the numbers the Motion panel shows.

// the analysis modules are UMD, so bridge into them from ESM rather than duplicating their maths
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const __dirname = fileURLToPath(new URL('.', import.meta.url));
const fs = require('fs');
const path = require('path');
const E = require(path.join(__dirname, '..', 'app', 'agent-radio-analysis-engine-v1.1.js'));
const H = require(path.join(__dirname, '..', 'app', 'agent-radio-harmonic-position.js'));

const FFT_SIZE = 8192;

function readWav(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a WAV');
  }
  let pos = 12, fmt = null, data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      fmt = { channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4),
              bits: buf.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      data = buf.subarray(body, body + size);
    }
    pos = body + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('missing fmt/data chunk');
  if (fmt.bits !== 16) throw new Error(`expected 16-bit PCM, got ${fmt.bits}`);
  const ch = fmt.channels;
  const frames = Math.floor(data.length / (2 * ch));
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < ch; c++) sum += data.readInt16LE((i * ch + c) * 2);
    mono[i] = sum / (ch * 32768);
  }
  return { samples: mono, rate: fmt.rate };
}

// iterative radix-2 FFT, in place
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

// Hann window, and the same normalisation a reference FFT analyser applies: dBFS per bin
const window = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1));

function spectrumDb(samples, start) {
  const re = new Float64Array(FFT_SIZE), im = new Float64Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    const s = start + i < samples.length ? samples[start + i] : 0;
    re[i] = s * window[i];
  }
  fft(re, im);
  const db = new Float32Array(FFT_SIZE / 2);
  for (let k = 0; k < FFT_SIZE / 2; k++) {
    const mag = Math.hypot(re[k], im[k]) / (FFT_SIZE / 4);   // Hann coherent gain = 0.5
    db[k] = 20 * Math.log10(mag + 1e-12);
  }
  return db;
}

function analyse(file, hopSec, alpha, dump, integrateSec) {
  const { samples, rate } = readWav(file);
  const seconds = samples.length / rate;
  const hop = Math.max(1, Math.round(hopSec * rate));
  const out = [];
  // Same EMA the live orbit applies before key detection: raw chroma at 2 Hz flaps between neighbour
  // keys on real broadcasts, and an unsmoothed estimate reports hundreds of fifths travelled per minute
  // while the confirmation rule suppresses every modulation — contradictory numbers from one signal.
  let smooth = null;
  // Key is a property of seconds, not of half a second. A half-second frame yields ~6 spectral peaks,
  // which is not enough to identify a key: measured on real early music the estimate flapped
  // C -> F -> D -> A minor frame to frame, travelling 185 fifths a minute while the confirmation rule
  // suppressed every modulation — two numbers from one signal that contradicted each other.
  // The key decision therefore runs on the chroma integrated over a window, while the instantaneous
  // chroma still drives the visual.
  const integFrames = Math.max(1, Math.round(integrateSec / hopSec));
  const recent = [];
  for (let start = 0; start + FFT_SIZE <= samples.length; start += hop) {
    const db = spectrumDb(samples, start);
    const peaks = E.extractPeaks(db, rate, FFT_SIZE);
    if (!peaks || peaks.length < 3) continue;
    const raw = E.chromaFromPeaks(peaks);
    if (!smooth || alpha <= 0) smooth = raw.slice();
    else for (let i = 0; i < 12; i++) smooth[i] = smooth[i] * (1 - alpha) + raw[i] * alpha;
    const chroma = smooth;
    recent.push(raw.slice());
    while (recent.length > integFrames) recent.shift();
    const integrated = new Array(12).fill(0);
    for (const c of recent) for (let i = 0; i < 12; i++) integrated[i] += c[i];
    const k = E.detectKeyMode(integrated);
    const g = H.project(chroma);
    const t = (start / rate) * 1000;
    const tonic = k.key ? H.NOTE_NAMES.indexOf(String(k.key).replace('♯', '#')) : -1;
    const fifths = tonic >= 0 ? H.fifthsIndex(tonic) : (g ? g.fifths : null);
    if (dump > 0 && out.length < dump) {
      console.log(`    t=${(start / rate).toFixed(1)}s key=${k.key} ${k.mode} conf=${(k.confidence ?? 0).toFixed(2)}`
        + ` radius=${g.radius.toFixed(2)} peaks=${peaks.length} top=${peaks.slice(0, 3).map(p => p.frequencyHz.toFixed(0)).join('/')}Hz`);
    }
    out.push({
      t, keyName: k.key ? String(k.key).replace('♯', '#') : null, mode: k.mode,
      fifths, sigFifths: (tonic >= 0 && k.mode) ? H.signatureFifths(tonic, k.mode) : fifths,
      radius: g ? g.radius : 0,
      confidence: typeof k.confidence === 'number' ? k.confidence : 0,
      entropy: E.harmonicEntropy(peaks),
      peaks: peaks.length
    });
  }
  return { seconds, rate, samples: out };
}

function summarise(samples) {
  const s = H.summarise(samples);
  return {
    seconds: Math.round(s.seconds), samples: s.samples,
    modulations: s.modulations, rate: s.modulationRatePerMin,
    fifthsTravelled: s.fifthsTravelled, maxAway: s.maxAwayFromHome,
    clarity: s.clarityMean == null ? null : +s.clarityMean.toFixed(2),
    entropy: s.entropyRange,
    events: s.events.reduce((a, e) => (a[e.kind] = (a[e.kind] || 0) + 1, a), {})
  };
}

function main() {
  const file = process.argv[2];
  if (!file) { console.error('usage: harmonic-session.mjs <file.wav> [--hop 0.5] [--window 300]'); process.exit(2); }
  const arg = (name, dflt) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? parseFloat(process.argv[i + 1]) : dflt;
  };
  const hopSec = arg('--hop', 0.5), winSec = arg('--window', 300);
  const alpha = arg('--alpha', 0.4), dump = arg('--dump', 0);
  const integrateSec = arg('--integrate', 8);

  const { seconds, rate, samples } = analyse(file, hopSec, alpha, dump, integrateSec);
  console.log(`  ${path.basename(file)}: ${seconds.toFixed(1)}s at ${rate} Hz, ${samples.length} analysed frames (chroma EMA ${arg('--alpha',0.4)}, key integrated over ${arg('--integrate',8)}s)`);
  const whole = summarise(samples);
  console.log(`  whole session  ${JSON.stringify(whole)}`);

  console.log(`  per ${winSec}s window:`);
  const rows = [];
  for (let w = 0; w * winSec < seconds; w++) {
    const lo = w * winSec * 1000, hi = (w + 1) * winSec * 1000;
    const sub = samples.filter(s => s.t >= lo && s.t < hi);
    if (sub.length < 10) continue;
    const r = summarise(sub);
    rows.push(r);
    console.log(`    ${String(w).padStart(2)}  ${String(Math.round(lo / 1000)).padStart(4)}s  mods ${String(r.modulations).padStart(2)}`
      + `  ${String(r.rate).padStart(5)}/min  fifths ${String(r.fifthsTravelled).padStart(3)}  clarity ${r.clarity}`);
  }
  const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  console.log(`  window mean rate ${mean(rows.map(r => r.rate)).toFixed(2)}/min · mean fifths ${mean(rows.map(r => r.fifthsTravelled)).toFixed(1)}`);

  const dest = file.replace(/\.wav$/i, '.session.json');
  fs.writeFileSync(dest, JSON.stringify({ file: path.basename(file), seconds, whole, windows: rows }, null, 2));
  console.log(`  wrote ${dest}`);
}

main();
