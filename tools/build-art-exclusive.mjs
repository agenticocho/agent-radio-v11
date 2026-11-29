#!/usr/bin/env node
// tools/build-art-exclusive.mjs — rebuild app/art/exclusive/ from the broadcaster.
//
// The catalog references Exclusive Radio artist artwork as art/exclusive/<artist>.jpg.
// Those images are third-party and are not admitted to this baseline (see
// SOURCE-ADMISSION.md), so a fresh clone renders a generated monogram tile for every
// Exclusive station and the artwork step cannot be reproduced from the repository alone.
//
// This tool closes that gap for the Exclusive family without admitting the images: it
// reads the public station directory the broadcaster publishes (you.radio is the site;
// manager.uber.radio serves the API and the uploads), matches each catalog record to a
// directory station by the stream path `/er/<artist>/`, and writes the logo at the exact
// filename the catalog expects. Output is git-ignored alongside the catalog.
//
// Usage:
//   node tools/build-art-exclusive.mjs                        # all Exclusive records
//   node tools/build-art-exclusive.mjs --dry-run              # match only, write nothing
//   node tools/build-art-exclusive.mjs --catalog PATH --art DIR
//
// No dependencies. Node 18+. Needs network and ffmpeg when a logo is not already JPEG.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i];
  if (a === '--help' || a === '-h') {
    console.log('usage: node tools/build-art-exclusive.mjs [--dry-run] [--catalog PATH] [--art DIR]');
    process.exit(0);
  }
  if (!a.startsWith('--')) continue;
  const v = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : 'true';
  args.set(a.slice(2), v);
}

const DRY = args.has('dry-run');
// Same resolution as the relay: the projected catalog wins, the plain build is the fallback,
// so `build-catalog.mjs` output works here without the user passing --catalog.
function resolveCatalog(explicit) {
  if (explicit) return path.resolve(ROOT, explicit);
  const names = ['app/agent-radio-stations-v11.2-projected.json', 'app/agent-radio-stations.json'];
  const hit = names.map((n) => path.resolve(ROOT, n)).find((p) => fs.existsSync(p));
  return hit || path.resolve(ROOT, names[0]);
}
const CATALOG = resolveCatalog(args.get('catalog'));
const ART_DIR = path.resolve(ROOT, args.get('art') || 'app/art/exclusive');
const DIRECTORY = 'https://manager.uber.radio/api/public/station?limit=50';
const UPLOADS = 'https://manager.uber.radio/static/uploads/station/';
const UA = 'AgentRadio/11.2 (art backfill; local)';

const streamKey = (u) => {
  const m = String(u || '').match(/\/er\/([a-z0-9_-]+)\//i);
  return m ? m[1].toLowerCase() : null;
};
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

if (!fs.existsSync(CATALOG)) {
  console.error(`catalog not found: ${CATALOG}\nBuild one first: node tools/build-catalog.mjs, or install the live catalog at the projected filename.`);
  process.exit(1);
}

const catalog = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
const targets = catalog.filter((r) => r.taxonomy?.genreParent === 'Exclusive'
  && typeof r.favicon === 'string' && r.favicon.startsWith('art/exclusive/'));
if (!targets.length) {
  console.log('no Exclusive records with local artwork in this catalog — nothing to do');
  process.exit(0);
}

let stations;
try {
  const res = await fetch(DIRECTORY, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  stations = await res.json();
  if (!Array.isArray(stations)) throw new Error('unexpected directory response');
} catch (e) {
  console.error(`station directory unreachable: ${e.message}`);
  process.exit(1);
}

const byKey = new Map();
const bySlug = new Map();
const byName = new Map();
for (const s of stations) {
  const k = streamKey(s.stream_url);
  if (k && !byKey.has(k)) byKey.set(k, s);
  if (s.slug) bySlug.set(String(s.slug).toLowerCase(), s);
  const n = norm(s.name);
  if (n && !byName.has(n)) byName.set(n, s);
}

const results = [];
for (const r of targets) {
  const key = streamKey(r.stream_url);
  const wantFile = path.basename(r.favicon);
  const dest = path.join(ART_DIR, wantFile);
  const artist = String(r.name).replace(/^\s*(exclusively|exclusive radio\s*[–-])\s*/i, '').trim();
  const st = (key && byKey.get(key))
    || bySlug.get('exclusiveradio-' + norm(artist).replace(/\s+/g, '-'))
    || byName.get(norm(artist));
  const row = { id: r.id, name: r.name, file: wantFile, artist, match: st ? (key && byKey.get(key) ? 'stream-key' : 'name') : 'no-match', logo: st?.logo || null };
  if (!st?.logo) { results.push(row); continue; }
  if (DRY) { row.written = 'dry'; results.push(row); continue; }
  try {
    const res = await fetch(UPLOADS + st.logo, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(ART_DIR, { recursive: true });
    // What the bytes are, not what the URL said: one .jpg in the fresh-clone run held WebP.
    const sniff = (b) => {
      if (!b || b.length < 8) return '';
      if (b[0] === 0xff && b[1] === 0xd8) return '.jpg';
      if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
      if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return '.webp';
      if (b.subarray(0, 3).toString('latin1') === 'GIF') return '.gif';
      return '';
    };
    const srcExt = sniff(body) || path.extname(st.logo).toLowerCase();
    const wantExt = path.extname(wantFile).toLowerCase();
    if (srcExt === wantExt) {
      fs.writeFileSync(dest, body);
    } else if (wantExt === '.jpg' || wantExt === '.jpeg') {
      // The relay sets Content-Type from the filename extension, so the bytes must match it.
      const tmp = dest + '.src' + srcExt;
      fs.writeFileSync(tmp, body);
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmp, '-q:v', '3', dest]);
      fs.unlinkSync(tmp);
    } else {
      throw new Error(`cannot convert ${srcExt} -> ${wantExt}`);
    }
    row.written = true;
    row.bytes = fs.statSync(dest).size;
    row.converted = srcExt !== wantExt;
  } catch (e) {
    row.error = e.message;
  }
  results.push(row);
}

const written = results.filter((r) => r.written === true).length;
const dry = results.filter((r) => r.written === 'dry').length;
const nomatch = results.filter((r) => r.match === 'no-match').length;
const failed = results.filter((r) => r.error).length;
const byHow = {};
for (const r of results) byHow[r.match] = (byHow[r.match] || 0) + 1;

console.log(`targets=${results.length}  written=${written}  dry=${dry}  no-match=${nomatch}  failed=${failed}`);
console.log(`matched by: ${JSON.stringify(byHow)}  ·  art dir: ${ART_DIR}`);
for (const r of results.filter((x) => x.match === 'no-match')) console.log(`  NO-MATCH  ${r.id}  ${r.name}  artist="${r.artist}"`);
for (const r of results.filter((x) => x.error)) console.log(`  FAILED    ${r.id}  ${r.name}  ${r.error}`);

// The relay caches a negative favicon result for the life of the process, so artwork
// written while it runs is not picked up until a restart. Say so rather than imply live.
if (written) console.log('Restart the relay to clear cached favicon misses before checking /favicon/:id.');
