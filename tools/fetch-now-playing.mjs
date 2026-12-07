#!/usr/bin/env node
/**
 * Fetch ICY now-playing metadata for every station in the catalogue and write
 * docs/now-playing.json, which the Pages site reads SAME-ORIGIN.
 *
 * Why this exists: the browser cannot read ICY metadata from a station stream.
 * `Icy-MetaData` is not a CORS-safelisted header, so every request needs a preflight
 * that almost no radio server answers; measured success in-browser is roughly 1 in 10
 * and inconsistent between runs. Server-side none of that applies - this is just a
 * socket read - so the same stations that fail in the browser work here.
 *
 * Intended to run on a schedule in GitHub Actions (see .github/workflows/now-playing.yml)
 * and commit the result. The page then needs no API key, no proxy and no server.
 *
 *   node tools/fetch-now-playing.mjs            # full run
 *   node tools/fetch-now-playing.mjs --limit 40 # smoke test
 */

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import { linkOutForRecord } from './link-out.mjs';
import { fileURLToPath } from 'node:url';
import { loadMath, analyseStream } from './analysis.mjs';
import { buildNativeCard } from './native-card.mjs';
import { uaFor, isSomaFm, somafmTrack } from './station-source.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const CATALOG = process.argv.includes('--catalog')
  ? process.argv[process.argv.indexOf('--catalog') + 1]
  : path.join(ROOT, 'catalog.json');
const OUT = process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1]
  : path.join(ROOT, 'docs', 'now-playing.json');
const LIMIT = process.argv.includes('--limit')
  ? parseInt(process.argv[process.argv.indexOf('--limit') + 1], 10)
  : 0;
const CONCURRENCY = 24;
const ANALYSE = process.argv.includes('--analyse');
// Rotation: analyse only N stations per run, choosing the ones analysed longest ago.
// A full pass over 977 stations is ~61 minutes, which cannot fit a 20-minute cron.
// With N=110 at a 20-minute cadence the whole catalogue refreshes every ~3 hours.
const ANALYSE_ROTATE = process.argv.includes('--analyse-rotate')
  ? parseInt(process.argv[process.argv.indexOf('--analyse-rotate') + 1], 10) : 0;
const ANALYSE_SECONDS = 30;   // 40 frames x 8192 samples needs >= 327680 samples
const ANALYSE_LIMIT = process.argv.includes('--analyse-limit')
  ? parseInt(process.argv[process.argv.indexOf('--analyse-limit') + 1], 10) : 0;
const TIMEOUT_MS = 9000;

/** Read just enough of an ICY stream to extract one StreamTitle. */
function fetchIcy(streamUrl) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };

    let u;
    try { u = new URL(streamUrl); } catch { return done({ error: 'bad url' }); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return done({ error: 'scheme' });

    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
    const socket = u.protocol === 'https:'
      ? tls.connect({ host: u.hostname, port, servername: u.hostname, rejectUnauthorized: false })
      : net.connect({ host: u.hostname, port });

    const timer = setTimeout(() => { try { socket.destroy(); } catch {} done({ error: 'timeout' }); }, TIMEOUT_MS);

    let metaint = 0;
    let bodyStart = -1;
    let buf = Buffer.alloc(0);
    let headersDone = false;

    socket.on('connect', () => {
      const p = (u.pathname || '/') + (u.search || '');
      socket.write(
        `GET ${p} HTTP/1.1\r\n` +
        `Host: ${u.hostname}${u.port ? ':' + u.port : ''}\r\n` +
        `User-Agent: ${uaFor(streamUrl, 'AgentRadioMetadata/1.0 (+https://agenticocho.github.io/agent-radio-v11/)')}\r\n` +
        `Accept: */*\r\n` +
        `Icy-MetaData: 1\r\n` +
        `Connection: close\r\n\r\n`
      );
    });

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);

      if (!headersDone) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) { if (buf.length > 65536) { socket.destroy(); done({ error: 'headers too large' }); } return; }
        const head = buf.subarray(0, idx).toString('latin1');
        const m = /icy-metaint:\s*(\d+)/i.exec(head);
        metaint = m ? parseInt(m[1], 10) : 0;
        bodyStart = idx + 4;
        headersDone = true;
        if (!metaint) { socket.destroy(); done({ error: 'no icy-metaint' }); return; }
      }

      const bodyLen = buf.length - bodyStart;
      if (bodyLen < metaint + 1) return;               // need the length byte
      const lenByte = buf[bodyStart + metaint];
      const metaLen = lenByte * 16;
      if (metaLen === 0) { socket.destroy(); done({ error: 'empty block' }); return; }
      if (bodyLen < metaint + 1 + metaLen) return;      // need the whole block

      const raw = buf.subarray(bodyStart + metaint + 1, bodyStart + metaint + 1 + metaLen)
                     .toString('utf8').replace(/\0+$/, '');
      socket.destroy();
      const st = /StreamTitle\s*=\s*'([^']*)'/.exec(raw) || /StreamTitle\s*=\s*"([^"]*)"/.exec(raw);
      if (!st) return done({ error: 'no StreamTitle' });
      const val = st[1].trim();
      if (!val) return done({ error: 'empty StreamTitle' });

      // Many stations put promotions, their own name, or a bare URL in StreamTitle
      // instead of a track. Those are not now-playing data and showing them is worse
      // than showing nothing, so reject them here rather than on the page.
      const junk = (
        /^(https?:)?\/\//i.test(val) ||
        /\b(www\.|\.com|\.net|\.org|\.fm|\.ru|\.de)\b/i.test(val) ||
        /\b(listen|stream|radio|online|live)\b/i.test(val) && val.length < 24 ||
        /^[\s\-_.]+$/.test(val) ||
        val.length < 3
      );
      if (junk) return done({ error: 'not a track' });

      // "Artist - Title" is the convention; anything else is treated as a bare title
      // unless it also carries an "on <station>" suffix, which is a station tag not a track.
      const cleaned = val.replace(/\s+on\s+\S+\s*$/i, '').trim();
      const parts = cleaned.split(' - ');
      if (parts.length >= 2) {
        const artist = parts.shift().trim();
        const title = parts.join(' - ').trim();
        if (artist && title && artist.length < 80 && title.length < 120) {
          return done({ artist, title });
        }
      }
      if (cleaned.length >= 3 && cleaned.length < 120) return done({ title: cleaned });
      return done({ error: 'not a track' });
    });

    socket.on('error', (e) => { clearTimeout(timer); done({ error: e.code || 'socket' }); });
    socket.on('close', () => { clearTimeout(timer); done({ error: 'closed' }); });
  });
}

async function main() {
  const raw = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  let records = Array.isArray(raw) ? raw : (raw.stations || []);
  // Apply published https recoveries BEFORE choosing targets. probe-streams.mjs finds
  // stations whose http URL has a working https twin; without this, those 463 stations
  // would gain playability but never metadata, because the catalogue still says http and
  // this filter would skip them forever.
  let recoveredApplied = 0;
  const streamsPath = path.join(ROOT, 'docs', 'streams.json');
  if (fs.existsSync(streamsPath)) {
    try {
      const overrides = JSON.parse(fs.readFileSync(streamsPath, 'utf8')).stations || {};
      for (const r of records) {
        const o = overrides[r.id || r.station_uuid];
        if (o && o.status === 'recovered' && o.url && o.url.startsWith('https://')) {
          r.stream_url = o.url;
          recoveredApplied++;
        }
      }
      console.log(`  https recoveries applied: ${recoveredApplied}`);
    } catch (e) {
      console.log('  could not read streams.json:', String(e.message || e).slice(0, 60));
    }
  }

  // only https stations can be played by the page, so only they need metadata
  records = records.filter(r => (r.stream_url || r.streamUrl || '').startsWith('https://'));

  // A link-out station's stream is not ours to fetch: the relay refuses it, and probing it
  // here would reach their server on every run and record the refusal as an absent track.
  // The exclusion is a policy of ours, so it is applied here rather than left to the
  // counterparty's gate to enforce by refusing us.
  const linkedOut = records.filter(r => linkOutForRecord(r));
  if (linkedOut.length) {
    records = records.filter(r => !linkOutForRecord(r));
    const byService = {};
    for (const r of linkedOut) {
      const svc = (linkOutForRecord(r) || {}).service || 'link-out';
      byService[svc] = (byService[svc] || 0) + 1;
    }
    console.log(`  skipped ${linkedOut.length} link-out station(s), not ours to fetch: ${JSON.stringify(byService)}`);
  }

  if (LIMIT) records = records.slice(0, LIMIT);
  console.log(`  probing ${records.length} https stations, concurrency ${CONCURRENCY}`);

  const out = {};
  let done = 0, hits = 0, errors = {};

  for (let i = 0; i < records.length; i += CONCURRENCY) {
    const batch = records.slice(i, i + CONCURRENCY);
    const results = await Promise.all(batch.map(async (r) => {
      const url = r.stream_url || r.streamUrl;
      // SomaFM 403s any UA it does not permit, and publishes its own song API - use it
      // rather than asking their Icecast for ICY it would refuse anyway.
      let np = null;
      if (isSomaFm(url)) np = await somafmTrack(url);
      if (!np || (!np.artist && !np.title)) np = await fetchIcy(url);
      return { id: r.id || r.station_uuid, np };
    }));
    for (const { id, np } of results) {
      if (np && (np.artist || np.title)) {
        out[id] = { artist: np.artist || null, title: np.title || null, at: Date.now() };
        hits++;
      } else if (np && np.error) {
        errors[np.error] = (errors[np.error] || 0) + 1;
      }
    }
    done += batch.length;
    process.stdout.write(`\r  ${done}/${records.length}  hits=${hits}`);
  }

  // ── optional second pass: musical analysis ────────────────────────────────
  // Computed here because a hosted page cannot obtain audio samples at all:
  // captureStream needs CORS, and CORS breaks playback even for stations that send it.
  // These numbers measure ANALYSE_SECONDS at fetch time. They are NOT live, and "generated" says
  // exactly when they were true.
  let analysed = 0;
  let carried = 0;

  // Carry forward analysis from the previous run BEFORE analysing. A rotating slice only
  // touches N stations, so without this the other ~870 would lose their numbers and cards
  // every 20 minutes - the exact opposite of what rotation is for.
  if (ANALYSE || ANALYSE_ROTATE) {
    try {
      const prevPath = OUT;                       // we are about to overwrite it
      if (fs.existsSync(prevPath)) {
        const prev = JSON.parse(fs.readFileSync(prevPath, 'utf8'));
        for (const [id, rec] of Object.entries(prev.track || {})) {
          if (!out[id]) continue;                 // station vanished from the catalogue
          if (rec.analysis) { out[id].analysis = rec.analysis; carried++; }
          if (rec.card) out[id].card = rec.card;
        }
        console.log(`  carried forward: ${carried} analyses from the previous run`);
      }
    } catch (e) {
      console.log('  could not read previous now-playing.json:', String(e.message || e).slice(0, 60));
    }
  }

  if (ANALYSE || ANALYSE_ROTATE) {
    const mods = loadMath(path.join(ROOT, 'docs'));
    let targets = Object.keys(out);

    if (ANALYSE_LIMIT) targets = targets.slice(0, ANALYSE_LIMIT);

    // Rotation: least-recently-analysed first. Age comes from measuredAt, so a station
    // that failed last time (and therefore has an old or missing timestamp) is retried
    // ahead of one that succeeded.
    if (ANALYSE_ROTATE) {
      const age = id => {
        const a = out[id] && out[id].analysis;
        const t0 = a && a.measuredAt ? Date.parse(a.measuredAt) : 0;
        return Number.isFinite(t0) ? t0 : 0;
      };
      targets.sort((a, b) => age(a) - age(b));
      targets = targets.slice(0, ANALYSE_ROTATE);
      console.log(`  rotation: ${targets.length} of ${Object.keys(out).length} stations, oldest analysis first`);
    } else {
      console.log(`  full pass: ${targets.length} stations`);
    }
    const CONC = Math.max(4, Math.floor(CONCURRENCY / 3));
    console.log(`\n  analysing ${targets.length} stations (${ANALYSE_SECONDS}s each, concurrency ${CONC})`);
    console.log(`  maths: pureMath=${!!mods.pureMath} engine=${!!mods.engine} vocab=${!!mods.vocab}`);
    for (let i = 0; i < targets.length; i += CONC) {
      const batch = targets.slice(i, i + CONC);
      const results = await Promise.all(batch.map(async (id) => {
        const rec = records.find(r => (r.id || r.station_uuid) === id);
        if (!rec) return { id, a: null };
        const a = await analyseStream(rec.stream_url || rec.streamUrl, mods, { seconds: ANALYSE_SECONDS });
        return { id, a };
      }));
      for (const { id, a } of results) {
        if (!a) continue;
        out[id].analysis = a; analysed++;
        // the card is derived from the same measurements, so it cannot claim more than
        // the numbers support. Rule-based, not generated.
        try {
          const rec = records.find(r => (r.id || r.station_uuid) === id) || {};
          const card = buildNativeCard(out[id], a);
          if (card) out[id].card = card;
        } catch (e) { /* a card failure must never lose the analysis */ }
      }
      process.stdout.write(`\r  analysed ${Math.min(i + CONC, targets.length)}/${targets.length}  ok=${analysed}`);
    }
    console.log();
  }

  const payload = {
    generated: new Date().toISOString(),
    stations: records.length,
    withTrack: hits,
    analysed,
    carriedForward: carried,
    rotation: ANALYSE_ROTATE || null,
    // The note must describe the file it is written into. The rotation path analyses a slice of
    // stations every run without setting ANALYSE, so keying this on ANALYSE alone made the file
    // claim "No analysis in this build" while carrying 282 measured analyses.
    analysisNote: ANALYSE
      ? `Computed server-side from ${ANALYSE_SECONDS}s of audio at generated-time. A snapshot, not a live read.`
      : (analysed > 0
          ? `${analysed} station(s) analysed server-side from ${ANALYSE_SECONDS}s of audio during this rotation. A snapshot, not a live read.`
          : 'No analysis in this build.'),
    track: out,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(payload));
  console.log(`\n\n  wrote ${OUT}`);
  // A catalogue that is entirely link-out stations leaves nothing to probe, and "0/0 (NaN%)"
  // is a division by zero wearing a percentage. Say what happened instead.
  console.log(
    records.length
      ? `  ${hits}/${records.length} stations reported a track (${(100 * hits / records.length).toFixed(1)}%)`
      : `  nothing to probe: all ${linkedOut.length} station(s) are link-out`,
  );
  console.log(`  errors:`, errors);
}

main().catch(e => { console.error(e); process.exit(1); });
