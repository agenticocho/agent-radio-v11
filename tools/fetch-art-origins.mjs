/**
 * Publish SOURCE URLs for station artwork, not the artwork itself.
 *
 * Why: SOURCE-ADMISSION.md's album-art ruling refuses to publish third-party images in
 * this repo - the 364 files under docs/art were removed on that basis, which is why every
 * Exclusive station shows a monogram on the hosted page (the one exception carries a
 * remote https favicon already).
 *
 * The ruling is about the IMAGES. A URL is metadata. This script maps each station to the
 * broadcaster's own image URL and publishes that map, so the page can load artwork from
 * the station's own host at view time. Nothing third-party enters the repository, and the
 * images still appear.
 *
 * The join is exact rather than fuzzy: both the catalogue stream URL and the broadcaster
 * record carry the same /er/<slug>/ path segment, so no name matching heuristics are needed.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');

const CATALOG = process.argv.includes('--catalog')
  ? process.argv[process.argv.indexOf('--catalog') + 1] : path.join(ROOT, 'catalog.json');
const OUT = process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1] : path.join(ROOT, 'docs', 'art-origins.json');

const API = 'https://manager.uber.radio/api/public/station';
const IMG_BASE = 'https://manager.uber.radio/static/uploads/station/';

/** Pull the /er/<slug>/ segment out of a stream URL. */
function erSlug(url) {
  if (!url) return null;
  const m = String(url).match(/\/er\/([^/]+)\//i);
  return m ? m[1].toLowerCase() : null;
}

async function main() {
  const cat = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  const records = cat.stations || cat;

  // only stations whose favicon points at a bundled file need an origin URL
  const needing = records.filter(r => String(r.favicon || '').startsWith('art/'));
  console.log(`  stations with bundled art/ favicons: ${needing.length}`);

  const res = await fetch(API, { headers: { 'User-Agent': 'AgentRadioArtOrigins/1.0' } });
  if (!res.ok) throw new Error(`API ${res.status}`);
  const payload = await res.json();
  const items = Array.isArray(payload) ? payload : (payload.data || payload.stations || []);
  console.log(`  broadcaster records: ${items.length}`);

  // slug -> image url
  const bySlug = new Map();
  for (const it of items) {
    const slug = erSlug(it.stream_url || it.stream_url_app);
    if (!slug || !it.logo) continue;
    bySlug.set(slug, IMG_BASE + it.logo);
  }
  console.log(`  broadcaster records with a logo: ${bySlug.size}`);

  const out = {};
  let matched = 0, unmatched = [];
  for (const r of needing) {
    const id = r.id || r.station_uuid;
    const slug = erSlug(r.stream_url || r.streamUrl);
    if (slug && bySlug.has(slug)) {
      out[id] = bySlug.get(slug);
      matched++;
    } else {
      unmatched.push({ id, name: r.name, slug, favicon: r.favicon });
    }
  }

  const doc = {
    generated: new Date().toISOString(),
    note: 'Source URLs only - no third-party image is stored in this repo. The page loads '
        + 'these from the broadcaster at view time, consistent with the album-art ruling.',
    counts: { needed: needing.length, matched, unmatched: unmatched.length },
    origins: out,
    unmatched: unmatched.slice(0, 40),
  };
  fs.writeFileSync(OUT, JSON.stringify(doc, null, 1));
  console.log(`\n  matched  : ${matched}/${needing.length}`);
  console.log(`  unmatched: ${unmatched.length}`);
  for (const u of unmatched.slice(0, 6)) console.log(`    ${String(u.name).slice(0,34)} slug=${u.slug}`);
  console.log(`  wrote    : ${OUT} (${fs.statSync(OUT).size} B)`);
}

main().catch(e => { console.error(e); process.exit(1); });
