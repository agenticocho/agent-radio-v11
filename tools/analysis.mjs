/**
 * Server-side musical analysis, reusing the page's own maths modules.
 *
 * Why: the full-screen analysis deck needs frequency and time-domain frames, which the
 * browser can only get from the audio it is playing. On a hosted page it cannot get them
 * at all - captureStream() requires CORS and CORS breaks playback even for stations that
 * send it. So the analysis is computed here, where the bytes are already flowing, and
 * published as numbers the deck can render.
 *
 * The maths is the SAME code the page uses (agent-radio-analysis-pure-math-v1.js and
 * agent-radio-analysis-engine-v1.1.js). Reusing it matters: a second implementation would
 * drift and the published numbers would stop matching what the local app shows.
 *
 * Everything here is a measurement of ~12 seconds of audio at fetch time. It is NOT live,
 * and the page must say so.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { uaFor } from './station-source.mjs';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

const here = path.dirname(fileURLToPath(import.meta.url));

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Load the browser maths modules into this process. */
export function loadMath(moduleDir) {
  const prev = global.window;
  global.window = global;
  try {
    for (const f of ['agent-radio-analysis-pure-math-v1.js',
                     'agent-radio-analysis-musical-vocab-v1.js',
                     'agent-radio-analysis-engine-v1.1.js']) {
      const p = path.join(moduleDir, f);
      if (fs.existsSync(p)) require(p);
    }
    return {
      pureMath: global.AgentRadioPureMath || null,
      engine: global.AgentRadioAnalysis || null,
      vocab: global.AgentRadioMusicalVocabulary || null,
    };
  } finally {
    // leave window in place; other callers may need it
    if (prev === undefined) { /* noop */ }
  }
}

/**
 * Pull N seconds of audio from a live stream and decode to mono float PCM.
 * ffmpeg handles every codec these stations use, and -t bounds it so a live
 * (infinite) stream cannot hang the run.
 */
export async function samplePcm(streamUrl, seconds = 12, sampleRate = 22050) {
  const out = path.join(os.tmpdir(), `ar-${process.pid}-${Math.random().toString(36).slice(2)}.raw`);
  try {
    await execFileAsync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-user_agent', uaFor(streamUrl, 'AgentRadioAnalysis/1.0 (+https://agenticocho.github.io/agent-radio-v11/)'),
      '-icy', '1',
      '-i', streamUrl,
      '-t', String(seconds),
      '-vn', '-ac', '1', '-ar', String(sampleRate),
      '-f', 's16le', '-y', out,
    ], { timeout: (seconds + 12) * 1000, maxBuffer: 1024 * 1024 });

    const buf = fs.readFileSync(out);
    if (buf.length < sampleRate * 2) return null;      // less than a second: unusable
    const n = Math.floor(buf.length / 2);
    const pcm = new Float32Array(n);
    for (let i = 0; i < n; i++) pcm[i] = buf.readInt16LE(i * 2) / 32768;
    return { pcm, sampleRate };
  } catch (e) {
    return null;
  } finally {
    try { fs.unlinkSync(out); } catch {}
  }
}

/** Radix-2 FFT magnitude in dB, matching AnalyserNode.getFloatFrequencyData(). */
function fftMagDb(frame, fftSize) {
  const re = new Float64Array(fftSize), im = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    // Hann window, as the browser applies for analysis
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (fftSize - 1));
    re[i] = (frame[i] || 0) * w;
  }
  // bit-reversal permutation
  for (let i = 1, j = 0; i < fftSize; i++) {
    let bit = fftSize >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= fftSize; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < fftSize; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
  const half = fftSize / 2;
  const out = new Float32Array(half);
  for (let i = 0; i < half; i++) {
    const mag = Math.hypot(re[i], im[i]) / half;
    out[i] = 20 * Math.log10(mag + 1e-12);   // dB, like the AnalyserNode
  }
  return out;
}

const FFT_SIZE = 8192;

/**
 * Build one analysis frame from PCM, in the shape AnalysisEngine.analyzeFrame expects.
 * Averages a few windows across the sample so a quiet intro does not decide the verdict.
 */
export function buildFrame({ pcm, sampleRate }) {
  const hop = Math.floor(pcm.length / 6);
  if (hop < FFT_SIZE) return null;
  const freqs = [], times = [];
  for (let k = 0; k < 6; k++) {
    const start = Math.min(pcm.length - FFT_SIZE, k * hop);
    const frame = pcm.subarray(start, start + FFT_SIZE);
    let rms = 0;
    for (let i = 0; i < frame.length; i++) rms += frame[i] * frame[i];
    if (Math.sqrt(rms / frame.length) < 0.004) continue;   // digital silence
    freqs.push(fftMagDb(frame, FFT_SIZE));
    times.push(Float32Array.from(frame));
  }
  if (!freqs.length) return null;
  const avg = new Float32Array(freqs[0].length);
  for (const f of freqs) for (let i = 0; i < f.length; i++) avg[i] += f[i] / freqs.length;
  return { frequencyDb: avg, timeDomain: times[Math.floor(times.length / 2)], sampleRate, frames: { freqs, times } };
}

/**
 * A sequence of frames at a fixed frame rate. Tempo, arc, motion and fermata are derived
 * from change over time; a single averaged frame cannot carry them, which is why bpm came
 * back null on every station when only one frame was fed.
 */
const SEQ_FFT = 8192;   // the engine validates 4096 bins

export function buildFrameSequence({ pcm, sampleRate }, count = 220) {
  // FRAMES MAY OVERLAP. They are not disjoint blocks of audio - that assumption was the
  // mistake: 30s at 40 disjoint frames is a 750ms cadence, far too coarse for onset
  // detection, and it yields only 40 points when the engine's autocorrelation path needs
  // 160. Overlapping Hann windows (the standard STFT arrangement) give ~180ms resolution
  // and 165 points from the same 30 seconds.
  const maxStart = pcm.length - SEQ_FFT;
  if (maxStart <= 0) return null;
  const span = Math.max(1, Math.floor(maxStart / Math.max(1, count - 1)));
  const out = [];
  const hopMs = (span / sampleRate) * 1000;
  for (let k = 0; k < count; k++) {
    const start = Math.min(maxStart, k * span);
    const frame = pcm.subarray(start, start + SEQ_FFT);
    let rms = 0;
    for (let i = 0; i < frame.length; i++) rms += frame[i] * frame[i];
    if (Math.sqrt(rms / frame.length) < 0.003) continue;
    out.push({
      frequencyDb: fftMagDb(frame, SEQ_FFT),
      timeDomain: Float32Array.from(frame),
      sampleRate,
      timestampMs: Math.round(k * hopMs),
    });
  }
  return out.length >= 6 ? out : null;
}

/** Nearest pitch class from the strongest spectral peak in the musical range. */
function detectTonic(frequencyDb, sampleRate) {
  const binHz = sampleRate / FFT_SIZE;
  let bestBin = -1, bestDb = -Infinity;
  const lo = Math.floor(60 / binHz), hi = Math.min(frequencyDb.length - 1, Math.floor(2000 / binHz));
  for (let i = lo; i <= hi; i++) {
    if (frequencyDb[i] > bestDb) { bestDb = frequencyDb[i]; bestBin = i; }
  }
  if (bestBin < 0 || !isFinite(bestDb)) return null;
  const hz = bestBin * binHz;
  if (hz < 40) return null;
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  return { note: NOTE_NAMES[((midi % 12) + 12) % 12], hz: Math.round(hz * 10) / 10, midi };
}

/** Spectral centroid in Hz - the "brightness" number the deck shows. */
function centroidHz(frequencyDb, sampleRate) {
  const binHz = sampleRate / FFT_SIZE;
  let num = 0, den = 0;
  for (let i = 1; i < frequencyDb.length; i++) {
    const lin = Math.pow(10, frequencyDb[i] / 20);
    num += i * binHz * lin; den += lin;
  }
  return den > 0 ? Math.round(num / den) : null;
}

/**
 * Analyse a stream: sample it, build a frame, run the page's own engine, and attach the
 * fields the deck renders plus provenance saying when it was measured.
 */
export async function analyseStream(streamUrl, modules, opts = {}) {
  const seconds = opts.seconds || 30;
  const sampled = await samplePcm(streamUrl, seconds);
  if (!sampled) return null;
  const frame = buildFrame(sampled);
  if (!frame) return null;

  const { engine, pureMath } = modules;
  const result = { measuredAt: new Date().toISOString(), seconds, sampleRate: sampled.sampleRate };

  // 1. the page's engine, when present - this is what keeps hosted numbers equal to
  //    the ones the local app produces
  if (engine && engine.AnalysisEngine) {
    try {
      const seq = buildFrameSequence(sampled, 220);
      const ae = new engine.AnalysisEngine({ meta: {} });
      let state = null, fed = 0;
      if (seq) {
        const t0 = Date.now();
        for (const f of seq) {
          const s = ae.analyzeFrame({ ...f, timestampMs: t0 + f.timestampMs });
          if (s) { state = s; fed++; }
        }
      }
      // fall back to a single frame if the sequence was too short
      if (!state) state = ae.analyzeFrame({ ...frame, timestampMs: Date.now() });
      if (state) {
        result.state = state;
        result.framesFed = fed;
      }
    } catch (e) {
      result.engineError = String(e && e.message || e).slice(0, 120);
    }
  }

  // 2. direct measurements that are stable regardless of the engine's internals
  const tonic = detectTonic(frame.frequencyDb, frame.sampleRate);
  if (tonic) result.tonic = tonic;
  const c = centroidHz(frame.frequencyDb, frame.sampleRate);
  if (c != null) result.centroidHz = c;

  // 3. peak/RMS loudness - honest, cheap, and useful for an "energy" label
  let peak = 0, sumSq = 0;
  const td = frame.timeDomain;
  for (let i = 0; i < td.length; i++) { const a = Math.abs(td[i]); if (a > peak) peak = a; sumSq += td[i] * td[i]; }
  result.peakDb = Math.round(20 * Math.log10(peak + 1e-9) * 10) / 10;
  result.rmsDb = Math.round(20 * Math.log10(Math.sqrt(sumSq / td.length) + 1e-9) * 10) / 10;

  return result;
}
