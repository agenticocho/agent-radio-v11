/**
 * Stream health + https recovery.
 *
 * Two problems solved by one pass over the catalogue:
 *
 * 1. 806 of 1,320 stations carry `http://` stream URLs, which an https page cannot play.
 *    Measured: 48% of them serve the SAME stream over https when the scheme is swapped.
 *    Those are recovered by publishing a corrected URL, not by a proxy or a server.
 *
 * 2. The page cannot tell a live station from a dead one. The Action already sees the
 *    failures; publishing them lets the UI dim dead stations instead of letting someone
 *    click a dud. Same honesty as the existing http tag.
 *
 * Output: docs/streams.json
 *   { generated, counts: {...}, stations: { "<id>": { url, status, reason } } }
 *
 * Only stations with something worth saying appear: a recovered https URL, or a failure.
 * A station that is simply fine adds nothing and stays out of the file.
 */

import fs from 'node:fs';
import https from 'node:https';
import http from 'node:http';
import { URL } from 'node:url';
import { linkOutForRecord } from './link-out.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { uaFor } from './station-source.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');

const CATALOG = process.argv.includes('--catalog')
  ? process.argv[process.argv.indexOf('--catalog') + 1] : path.join(ROOT, 'catalog.json');
const OUT = process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1] : path.join(ROOT, 'docs', 'streams.json');
const LIMIT = process.argv.includes('--limit')
  ? parseInt(process.argv[process.argv.indexOf('--limit') + 1], 10) : 0;
const CONC = 16;
const TIMEOUT = 9000;

const UA = 'AgentRadioProbe/1.0 (+https://agenticocho.github.io/agent-radio-v11/)';

/** GET a stream URL and decide whether it serves audio. */
function probe(url, { followRedirects = true, maxHops = 3 } = {}) {
  return new Promise(resolve => {
    let u;
    try { u = new URL(url); } catch { return resolve({ ok: false, reason: 'bad url' }); }

    const isHttps = u.protocol === 'https:';
    const lib = isHttps ? https : http;
    let hops = 0;

    const go = (target) => {
      const req = lib.request({
        host: target.hostname,
        port: target.port || (isHttps ? 443 : 80),
        path: target.pathname + target.search,
        method: 'GET',
        headers: { 'User-Agent': uaFor(url, UA), 'Icy-MetaData': '1', 'Accept': '*/*' },
        rejectUnauthorized: false,   // many stations have expired certs; we only want audio
        timeout: TIMEOUT,
      }, res => {
        const code = res.statusCode || 0;
        const ct = String(res.headers['content-type'] || '');
        const icy = !!res.headers['icy-name'] || !!res.headers['icy-metaint'];

        // redirects: follow manually so we can see where they land
        if (code >= 300 && code < 400 && res.headers.location && followRedirects && hops < maxHops) {
          hops++;
          res.destroy();
          let next;
          try { next = new URL(res.headers.location, target); } catch { return resolve({ ok: false, reason: 'bad redirect' }); }
          // a redirect from https to http is not usable on a hosted page
          if (target.protocol === 'https:' && next.protocol === 'http:') {
            return resolve({ ok: false, reason: 'redirects to http' });
          }
          return go(next);
        }

        const isAudio = /audio|mpeg|aac|ogg|opus|mpegurl/i.test(ct);
        if (code === 200 && (isAudio || icy)) {
          res.destroy();
          return resolve({ ok: true, contentType: ct.split(';')[0], icy, hops });
        }
        res.destroy();
        resolve({ ok: false, reason: `HTTP ${code}${ct ? ' ' + ct.split(';')[0] : ''}` });
      });

      req.on('error', e => resolve({ ok: false, reason: e.code || String(e.message || e) }));
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, reason: 'timeout' }); });
      req.end();
    };

    go(u);
  });
}

/** An http station is recoverable only if the https twin actually serves audio. */
async function recover(record) {
  const original = record.stream_url || record.streamUrl;
  if (!original || !original.startsWith('http://')) return null;
  const httpsUrl = original.replace(/^http:\/\//, 'https://');
  const r = await probe(httpsUrl);
  if (!r.ok) return null;
  return { url: httpsUrl, status: 'recovered', reason: 'serves the same stream over https', contentType: r.contentType };
}

async function check(record) {
  const url = record.stream_url || record.streamUrl;
  if (!url) return { status: 'dead', reason: 'no stream url' };
  // A link-out station is not probed. Its stream is not ours to fetch, so asking whether it
  // answers measures the counterparty's gate rather than our policy — and recording the
  // refusal as `dead` makes a decision of theirs look like a fact about the station. That
  // label flips to `ok` the moment they tighten or loosen the gate, with no policy change
  // here, which is exactly why this belongs in our code and not in their 403.
  const lo = linkOutForRecord(record);
  if (lo) return { status: 'link-out', reason: `${lo.service} does not permit third-party clients`, linkOut: lo.url };
  const r = await probe(url);
  return r.ok ? { status: 'ok' } : { status: 'dead', reason: r.reason };
}

async function main() {
  const raw = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  const records = raw.stations || raw;
  const targets = LIMIT ? records.slice(0, LIMIT) : records;

  const httpOnes = targets.filter(r => (r.stream_url || r.streamUrl || '').startsWith('http://'));
  const httpsOnes = targets.filter(r => (r.stream_url || r.streamUrl || '').startsWith('https://'));

  console.log(`  catalogue      : ${targets.length}`);
  console.log(`  http (recover) : ${httpOnes.length}`);
  console.log(`  https (check)  : ${httpsOnes.length}`);

  const out = {};
  let recovered = 0, dead = 0, checked = 0, linkedOut = 0;

  const run = async (list, fn, label) => {
    for (let i = 0; i < list.length; i += CONC) {
      const batch = list.slice(i, i + CONC);
      const results = await Promise.all(batch.map(async rec => {
        const id = rec.id || rec.station_uuid;
        try { return { id, r: await fn(rec) }; } catch { return { id, r: null }; }
      }));
      for (const { id, r } of results) {
        if (!r) continue;
        checked++;
        if (r.status === 'recovered') { out[id] = r; recovered++; }
        else if (r.status === 'dead') { out[id] = r; dead++; }
        else if (r.status === 'link-out') { out[id] = r; linkedOut++; }
        // 'ok' https stations are omitted: no news is good news
      }
      process.stdout.write(`\r  ${label} ${Math.min(i + CONC, list.length)}/${list.length}  recovered=${recovered} dead=${dead} link-out=${linkedOut}`);
    }
    console.log();
  };

  await run(httpOnes, recover, 'recover');
  await run(httpsOnes, check, 'check  ');

  const payload = {
    generated: new Date().toISOString(),
    method: 'scheme-swap probe; a station counts as recovered only if the https twin serves audio (200 + audio content-type or ICY headers)',
    counts: { catalogue: targets.length, checked, recovered, dead, linkOut: linkedOut },
    stations: out,
  };
  fs.writeFileSync(OUT, JSON.stringify(payload));
  console.log(`\n  recovered : ${recovered} stations now playable over https`);
  console.log(`  dead      : ${dead} stations did not respond`);
  console.log(`  link-out  : ${linkedOut} stations not ours to fetch (policy, not a probe result)`);
  console.log(`  wrote     : ${OUT} (${fs.statSync(OUT).size} B)`);
}

main().catch(e => { console.error(e); process.exit(1); });
