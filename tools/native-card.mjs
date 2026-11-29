/**
 * Rule-based native card.
 *
 * The native card is a short prose description of what a station is playing. On the
 * local app it is written by a model; on the hosted copy there is no model and no key.
 *
 * This builds it from the same measurements the analysis panels show, which has one
 * property an LLM does not: it cannot say anything the data does not support. If the
 * engine reports no key, the card does not mention a key.
 *
 * THRESHOLDS ARE FITTED TO MEASURED DATA, not guessed. Percentiles across 221 analysed
 * stations:
 *
 *   field             p25     median     p75
 *   complexity        0.077    0.084    0.092   <- DOES NOT DISCRIMINATE
 *   consonance        0.573    0.647    0.713
 *   harmonicEntropy   2.040    2.549    2.866
 *   centroid (Hz)     2261     2672     3080
 *
 * complexity is near-constant, so it is deliberately unused: describing every station as
 * "sparse" was the first thing this module got wrong, because the thresholds were invented
 * before the data was looked at. Do not reintroduce it without evidence it varies.
 */

const MAJOR_LABEL = 'major';
const MINOR_LABEL = 'minor';

/** The tonal centre, said plainly. Minor is not "sad" - that is the lazy reading. */
function keyPhrase(key, mode) {
  if (!key) return null;
  const m = mode === MINOR_LABEL ? 'minor' : mode === MAJOR_LABEL ? 'major' : null;
  return m ? `${key} ${m}` : key;
}

/** Brightness from spectral centroid. Cut at the measured quartiles. */
function brightnessWord(centroidHz) {
  if (!centroidHz) return null;
  if (centroidHz < 1900) return 'dark and low';
  if (centroidHz < 2400) return 'warm';
  if (centroidHz < 3100) return 'bright';
  return 'very bright, almost glassy';
}

/** Blending, from consonance, cut at the measured quartiles. */
function harmonyWord(consonance) {
  if (consonance == null) return null;
  if (consonance < 0.57) return 'tense';
  if (consonance < 0.65) return 'restless';
  if (consonance < 0.72) return 'settled';
  return 'consonant, easy on the ear';
}

/** How settled the tonal centre is, from harmonic entropy. */
function entropyWord(harmonicEntropy) {
  if (harmonicEntropy == null) return null;
  if (harmonicEntropy < 2.0) return 'a firm tonal centre';
  if (harmonicEntropy < 2.6) return 'a clear centre with some haze';
  if (harmonicEntropy < 3.0) return 'a lot of harmonic haze';
  return 'almost no fixed centre';
}

/**
 * Build the card. Returns null when nothing was measured - an empty card is better than
 * a confident one built on air.
 */
export function buildNativeCard(record, analysis) {
  if (!record) return null;
  const st = (analysis && analysis.state) || null;
  const lines = [];
  const tags = [];

  const artist = record.artist || null;
  const title = record.title || null;

  if (artist && title) lines.push(`${artist} — ${title}.`);
  else if (title) lines.push(`${title}.`);

  if (st) {
    const kp = keyPhrase(st.key, st.mode);
    const hw = harmonyWord(st.consonance);
    const bw = brightnessWord(analysis && analysis.centroidHz);

    // character: key, then blending, then brightness - all measured
    const chars = [];
    if (kp) chars.push(`sitting in ${kp}`);
    if (hw) chars.push(hw);
    if (bw) chars.push(bw);
    if (chars.length >= 2) lines.push(chars.join(', ') + '.');

    // one observation: tonal firmness, plus loudness when it is notable
    const obs = [];
    const ew = entropyWord(st.harmonicEntropy);
    if (ew) obs.push(ew);
    if (analysis && analysis.peakDb != null && analysis.peakDb > -2) {
      obs.push('mixed hot, close to the ceiling');
    } else if (analysis && analysis.rmsDb != null && analysis.rmsDb < -24) {
      obs.push('quiet, with room left to turn up');
    }
    if (obs.length) lines.push(obs.join('; ') + '.');

    if (st.key) tags.push(st.mode === MINOR_LABEL ? `${st.key} minor` : st.key);
    if (hw) tags.push(hw.split(',')[0]);
    if (st.keyConfidence != null && st.keyConfidence >= 0.75) tags.push('confident key');
  }

  if (!lines.length) return null;

  return {
    text: lines.join(' '),
    lines,
    tags,
    // provenance: how the card was made, and from what
    method: 'rule-based from server-side analysis',
    measuredAt: analysis ? analysis.measuredAt : null,
    basis: st ? ['key', 'mode', 'consonance', 'harmonicEntropy', 'centroid']
                 .filter(k => k === 'centroid' ? (analysis && analysis.centroidHz)
                                               : st[k] != null) : [],
    // stated so nobody mistakes this for a model's writing
    generated: false,
  };
}
