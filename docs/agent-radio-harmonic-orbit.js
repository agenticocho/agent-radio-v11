/**
 * Harmonic orbit — the Motion view, drawn as movement through the circle of fifths.
 *
 * The old Motion panel plotted four affect scalars against time and nothing musical, which made its
 * "narrative beats" unverifiable and the whole card decorative. This replaces the body of that panel
 * with the one thing the audio actually provides: a position on the circle of fifths, moving.
 *
 * Three things are drawn, and each answers a question the old view could not:
 *   ribbon   time across, key up the side  -> where the harmony went, and whether it came back
 *   wheel    the live position, radius = commitment -> how decided the key is right now
 *   strip    measured events and totals -> modulations, rate, distance travelled, clarity
 *
 * It samples the analysis state the page already publishes ('agent-radio-analysis'), so it inherits
 * every measurement — no second audio graph, no extra work per frame.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AgentRadioHarmonicOrbit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const VERSION = 'agent-radio-harmonic-orbit-v1';
  const SAMPLE_MS = 500;          // 2 Hz: fast enough to catch a modulation, small enough to keep 4 min
  const MAX_SAMPLES = 480;        // 4 minutes of history
  const H = root.AgentRadioHarmonicPosition;

  let mounted = false, els = null, samples = [], lastSampleAt = 0, dirty = true, raf = null;
  let lastKeyName = null;
  // One orbit per track. A station plays one piece after another, and a single continuous line across
  // a track boundary draws a jump that never happened — which is exactly what it looked like before.
  let lastTrackKey = null, lastStationId = null, trackIndex = 0, lastBoundaryAt = null;
  // Key is a property of seconds, not of half a second. A half-second frame of real music yields about
  // six spectral peaks, which cannot determine a key: measured on 20 minutes of classical radio the
  // per-frame estimate flapped through C, F, D and A minor, travelling 1,042 fifths while the
  // confirmation rule suppressed most of it — one signal, two contradicting numbers.
  //
  // The key decision therefore runs on chroma integrated over INTEGRATE_MS, while the instantaneous
  // chroma still drives the visual weight. Validated against a control: two minutes of I-V-vi-IV in C
  // reports 0 modulations and 2 fifths travelled, so the rule is not simply deaf.
  const INTEGRATE_MS = 8000;
  let chromaHistory = [];

  // ── data ─────────────────────────────────────────────────────────────────────────────────────
  function record(state) {
    if (!state || !Array.isArray(state.chroma)) return;
    const now = Date.now();
    if (now - lastSampleAt < SAMPLE_MS) return;
    lastSampleAt = now;

    // A new station is unambiguously a new segment. A new trackKey within a station is too, when the
    // state carries one — but measured: switching stations left trackKey unchanged or null, so relying
    // on it alone meant two different pieces shared one orbit and one metrics line.
    const tk = state.trackKey || null;
    const sid = state.stationId || null;
    const newStation = sid && lastStationId && sid !== lastStationId;
    const newTrack = tk && lastTrackKey && tk !== lastTrackKey;
    if (newStation || newTrack) {
      samples = [];
      chromaHistory = [];
      trackIndex++;
      lastBoundaryAt = now;
      if (newStation) lastTrackKey = tk;      // a station change invalidates the track key too
    }
    if (tk) lastTrackKey = tk;
    if (sid) lastStationId = sid;

    const raw = state.chroma.map(v => (Number.isFinite(v) ? Math.max(0, v) : 0));
    chromaHistory.push({ t: now, chroma: raw });
    while (chromaHistory.length && now - chromaHistory[0].t > INTEGRATE_MS) chromaHistory.shift();
    const integrated = new Array(12).fill(0);
    for (const entry of chromaHistory) for (let i = 0; i < 12; i++) integrated[i] += entry.chroma[i];

    const key = H && H.keyFromChroma ? H.keyFromChroma(integrated) : null;
    const gravity = H && H.project ? H.project(raw) : null;   // instantaneous, for the visual weight
    if (!key) return;

    // Deliberately NOT the engine's per-frame key: it is computed from a single frame and carries the
    // same instability. The orbit's job is a stable position, so it uses its own integrated estimate.
    const fifths = key.fifths;
    const keyName = key.keyName;

    samples.push({
      t: now,
      fifths,
      // signature from the integrated key's own tonic and mode — mixing in the per-frame engine mode
      // produced positions that jumped without the key having changed
      sigFifths: (H && H.signatureFifths && key.tonic != null) ? H.signatureFifths(key.tonic, key.mode) : fifths,
      keyName,
      mode: key.mode,
      angle: (Math.PI * 2) * fifths / 12,
      radius: gravity ? gravity.radius : key.confidence,
      // What the modulation test should trust: the engine's own key confidence when it spoke, else the
      // profile margin. The chroma resultant is a good visual weight but a poor certainty signal —
      // ambient music sits near 0.5 and would otherwise register a key change whenever it drifted.
      confidence: key.confidence,
      entropy: state.harmonicEntropy,
      centroid: state.spectralCentroidHz,
      density: state.complexity,
      consonance: state.consonance
    });
    if (samples.length > MAX_SAMPLES) samples.shift();
    lastKeyName = keyName;
    dirty = true;
  }

  function summary() {
    return H && H.summarise ? H.summarise(samples) : null;
  }

  function toCSV() {
    const rows = ['t,key,mode,fifths,angleDeg,clarity,entropy,centroidHz,density,consonance'];
    for (const s of samples) {
      rows.push([s.t, s.keyName, s.mode || '', s.fifths,
        (s.angle * 180 / Math.PI).toFixed(1),
        (s.radius == null ? '' : s.radius.toFixed(3)),
        (s.entropy == null ? '' : Number(s.entropy).toFixed(3)),
        (s.centroid == null ? '' : Math.round(s.centroid)),
        (s.density == null ? '' : Number(s.density).toFixed(3)),
        (s.consonance == null ? '' : Number(s.consonance).toFixed(3))].join(','));
    }
    return rows.join('\n');
  }

  // ── drawing ──────────────────────────────────────────────────────────────────────────────────
  function keyHue(fifths) { return (fifths * 30) % 360; }

  function fit(canvas) {
    const dpr = root.devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.round(r.width)), h = Math.max(220, Math.round(r.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr; canvas.height = h * dpr;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function draw() {
    if (!els) return;
    const { ctx, w, h } = fit(els.canvas);
    ctx.clearRect(0, 0, w, h);

    const insetW = Math.min(190, Math.round(w * 0.24));
    const plotW = w - insetW - 18;
    const plotH = h - 46;
    const padTop = 14;
    const OX = 62;                     // room for the key labels down the left edge

    // ── the ribbon plot: time across, key up ──────────────────────────────────────────────────
    ctx.save();
    ctx.translate(OX, padTop);
    const innerW = plotW - OX, innerH = plotH - padTop;

    // twelve key rails, labelled. The old view had no y axis at all.
    ctx.font = '10px ui-monospace, monospace';
    for (let f = 0; f < 12; f++) {
      const y = innerH - (f / 12) * innerH;
      ctx.strokeStyle = f % 3 === 0 ? 'rgba(255,255,255,.09)' : 'rgba(255,255,255,.04)';
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(innerW, y); ctx.stroke();
      if (f % 1 === 0) {
        ctx.fillStyle = 'rgba(200,212,224,.66)';
        ctx.fillText(H.NOTE_NAMES[H.pitchClassOfFifths(f)], -18, y + 3);
      }
    }

    if (samples.length > 1) {
      const t0 = samples[0].t, t1 = Math.max(samples[samples.length - 1].t, t0 + 1000);
      const xAt = t => ((t - t0) / (t1 - t0)) * innerW;
      const yAt = f => innerH - (f / 12) * innerH;

      // segments, so a jump between keys is drawn as a jump rather than a diagonal smear
      for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1], b = samples[i];
        const jump = Math.abs(a.fifths - b.fifths) > 0 && Math.abs(a.fifths - b.fifths) < 11;
        ctx.strokeStyle = `hsla(${keyHue(b.fifths)}, 62%, 62%, ${0.35 + 0.55 * Math.min(1, (b.radius || 0.5))})`;
        ctx.lineWidth = 1 + 3.2 * Math.min(1, Math.max(0, (b.radius || 0.4)));
        ctx.beginPath();
        ctx.moveTo(xAt(a.t), yAt(a.fifths) + innerH / 24);
        if (jump) {
          ctx.lineTo(xAt(b.t), yAt(a.fifths) + innerH / 24);
          ctx.lineTo(xAt(b.t), yAt(b.fifths) + innerH / 24);
        } else {
          ctx.lineTo(xAt(b.t), yAt(b.fifths) + innerH / 24);
        }
        ctx.stroke();
      }

      // the live position, and the time origin
      const last = samples[samples.length - 1];
      ctx.fillStyle = `hsl(${keyHue(last.fifths)}, 70%, 64%)`;
      ctx.beginPath(); ctx.arc(xAt(last.t), yAt(last.fifths) + innerH / 24, 3.6, 0, Math.PI * 2); ctx.fill();

      ctx.fillStyle = 'rgba(200,212,224,.72)';
      ctx.font = '10px ui-monospace, monospace';
      ctx.fillText('now', innerW - 22, innerH + 14);
      ctx.fillText(`${Math.round((t1 - t0) / 1000)}s ago`, 2, innerH + 14);

      // event markers, labelled by cause rather than by feeling
      const sum = summary();
      if (sum && sum.events) {
        let textureDrawn = 0;
        for (const ev of sum.events) {
          const x = xAt(ev.t);
          if (x < 0 || x > innerW) continue;
          const colours = { modulation: 'rgba(212,168,74,.75)', 'tension-peak': 'rgba(180,90,140,.6)',
                            'density-surge': 'rgba(90,150,180,.5)', 'return-home': 'rgba(77,214,184,.8)' };
          const priority = ev.kind === 'modulation' || ev.kind === 'return-home';
          // A full-height rule is for a key change, which the eye should catch. Texture events get a
          // tick at the edge: drawing them across the plot turned the ribbon into a fence and made the
          // picture harder to read than the numbers it was drawn from.
          if (priority) {
            ctx.strokeStyle = colours[ev.kind] || 'rgba(255,255,255,.25)';
            ctx.setLineDash([2, 5]);
            ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, innerH); ctx.stroke();
            ctx.setLineDash([]);
          } else {
            if (textureDrawn >= 24) continue;
            textureDrawn++;
            ctx.strokeStyle = colours[ev.kind] || 'rgba(255,255,255,.2)';
            ctx.beginPath(); ctx.moveTo(x, innerH - 5); ctx.lineTo(x, innerH); ctx.stroke();
            continue;
          }
          if (ev.kind === 'modulation') {
            ctx.fillStyle = 'rgba(212,168,74,.95)';
            ctx.font = '10px ui-monospace, monospace';
            ctx.fillText(`${ev.from}→${ev.to}`, Math.min(x + 4, innerW - 46), 11);
          }
        }
      }
    } else {
      ctx.fillStyle = 'rgba(200,210,220,.4)';
      ctx.font = '11px ui-monospace, monospace';
      ctx.fillText('listening — the orbit fills as the track plays', 4, innerH / 2);
    }
    ctx.restore();

    // ── the wheel: live position, radius = how decided the key is ────────────────────────────
    const cx = w - insetW / 2 - 6, cy = padTop + insetW / 2;
    const R = Math.min(insetW, plotH) / 2 - 16;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,.10)';
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.5, 0, Math.PI * 2); ctx.stroke();
    for (let f = 0; f < 12; f++) {
      const a = (Math.PI * 2) * f / 12 - Math.PI / 2;   // 0 at the top, clockwise, like the sphere
      const x = cx + Math.cos(a) * (R + 7), y = cy + Math.sin(a) * (R + 7);
      ctx.fillStyle = 'rgba(200,212,224,.7)';
      ctx.font = '9px ui-monospace, monospace';
      ctx.fillText(H.NOTE_NAMES[H.pitchClassOfFifths(f)], x - 3, y + 3);
    }
    if (samples.length) {
      const last = samples[samples.length - 1];
      const a = (Math.PI * 2) * last.fifths / 12 - Math.PI / 2;
      const rr = R * Math.max(0.08, Math.min(1, last.radius || 0.3));
      // trail
      ctx.strokeStyle = 'rgba(77,214,184,.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = Math.max(0, samples.length - 40); i < samples.length; i++) {
        const s = samples[i];
        const sa = (Math.PI * 2) * s.fifths / 12 - Math.PI / 2;
        const sr = R * Math.max(0.08, Math.min(1, s.radius || 0.3));
        const x = cx + Math.cos(sa) * sr, y = cy + Math.sin(sa) * sr;
        if (i === Math.max(0, samples.length - 40)) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      // the needle
      ctx.strokeStyle = `hsl(${keyHue(last.fifths)}, 70%, 64%)`;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr); ctx.stroke();
      ctx.fillStyle = `hsl(${keyHue(last.fifths)}, 70%, 64%)`;
      ctx.beginPath(); ctx.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 3, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();

    // ── the strip: measured totals, printed so they can be compared between stations ─────────
    const sum = summary();
    if (sum && els.strip) {
      const clarity = sum.clarityMean == null ? '—' : sum.clarityMean.toFixed(2);
      const ent = sum.entropyRange ? `${sum.entropyRange[0]}–${sum.entropyRange[1]}` : '—';
      els.strip.textContent =
        `track ${trackIndex + 1} · ${sum.modulations} modulations · ${sum.modulationRatePerMin}/min · ${sum.fifthsTravelled} fifths travelled · ` +
        `clarity ${clarity} · entropy ${ent} · ${sum.events.length} measured events in ${Math.round(sum.seconds)}s` +
        '   ·   hue = key · line thickness = commitment · dotted = measured event';
    }

    dirty = false;
    raf = root.requestAnimationFrame(loop);
  }

  function loop() {
    raf = null;
    if (!els) return;
    if (dirty) draw();
    else raf = root.requestAnimationFrame(loop);
  }

  // ── mounting ─────────────────────────────────────────────────────────────────────────────────
  function mount() {
    if (mounted) return true;
    const doc = root.document;
    if (!doc) return false;
    const stage = doc.querySelector('#ar-r11-motion-stage');
    if (!stage) return false;
    mounted = true;

    const style = doc.createElement('style');
    style.id = 'ar-harmonic-orbit-style';
    style.textContent = `
      .arho-wrap{position:absolute;inset:6px 4px 30px;display:grid;grid-template-rows:1fr auto;gap:6px}
      .arho-canvas{width:100%;height:100%;display:block;min-height:220px}
      .arho-strip{font:10px/1.5 ui-monospace,monospace;color:rgba(206,216,228,.72);letter-spacing:.03em;
                  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}`;
    doc.head.appendChild(style);

    els = {};
    const wrap = doc.createElement('div');
    wrap.className = 'arho-wrap';
    const canvas = doc.createElement('canvas');
    canvas.className = 'arho-canvas';
    const strip = doc.createElement('div');
    strip.className = 'arho-strip';
    strip.textContent = 'listening — the orbit fills as the track plays';
    wrap.appendChild(canvas); wrap.appendChild(strip);
    stage.innerHTML = '';
    stage.appendChild(wrap);
    els.canvas = canvas; els.strip = strip;

    root.addEventListener('agent-radio-analysis', e => { record(e.detail); });
    // A station or track change must start a new orbit even when the state carries no track key.
    root.addEventListener('agent-radio-native-card-reset', () => {
      if (!samples.length) return;
      samples = []; chromaHistory = []; trackIndex++; lastBoundaryAt = Date.now(); dirty = true;
    });
    root.addEventListener('resize', () => { dirty = true; });
    // sample at a steady rate too: the event stream is 20 Hz, the recorder wants 2 Hz and must keep
    // working even if a frame is dropped.
    setInterval(() => { if (dirty && !raf) raf = root.requestAnimationFrame(loop); }, 400);
    dirty = true;
    if (!raf) raf = root.requestAnimationFrame(loop);
    return true;
  }

  // the deck is created by another module, so retry until it exists
  const auto = () => { if (!mount()) root.setTimeout(auto, 300); };
  if (root.document) {
    if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', auto, { once: true });
    else auto();
  }

  return {
    VERSION, mount, record, getBuffer: () => samples.slice(),
    get trackIndex() { return trackIndex; },
    get lastTrackKey() { return lastTrackKey; },
    get lastStationId() { return lastStationId; },
    getSummary: summary, toCSV,
    get mounted() { return mounted; }
  };
});
