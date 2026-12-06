#!/usr/bin/env node
// tools/merge-catalogue-floor.mjs — top up an existing catalogue to a per-country floor.
//
// Why this is separate from tools/build-catalog.mjs: the builder produces a FRESH catalogue from
// radio-browser, and the catalogue this project actually serves is curated (Exclusive stations,
// scanner feeds, hand-checked additions). Replacing it with a fresh build would silently delete that
// work. So the floor is applied as a MERGE: measure the live catalogue per country, take only what is
// missing to reach the floor, and classify each addition with the page's own taxonomy before it goes
// in.
//
// The pool is a build made with `--floor`, so every country short of the floor has its top-voted
// candidates already fetched:
//
//   node tools/build-catalog.mjs --limit 1406 --floor 6 --out /tmp/pool.json
//   node tools/merge-catalogue-floor.mjs --catalogue <live>.json --pool /tmp/pool.json --floor 6
//
// Records already present are matched on stream URL and on id, because the same station can appear
// under two ids when a directory reissues it. Nothing is ever removed by this tool.

import { readFileSync, writeFileSync } from 'node:fs';
import { streamKey } from './stream-key.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectStationTaxonomy } from '../app/agent-radio-taxonomy-v1.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i];
  if (a === '--help' || a === '-h') {
    console.log([
      'usage: node tools/merge-catalogue-floor.mjs --catalogue FILE --pool FILE [--floor N] [--out FILE] [--dry-run]',
      '',
      '  --catalogue  the catalogue to top up (left otherwise untouched)',
      '  --pool       a build made with build-catalog.mjs --floor, used as the candidate supply',
      '  --floor N    stations to guarantee per country (default 6)',
      '  --out        write here instead of in place',
      '  --override   NAME=N,NAME=N — raise the floor for named countries. Matched on the',
      '               catalogue\'s own country string, e.g. "united kingdom=100,canada=40"',
      '  --prefer     a regex whose matches are taken first inside each country, e.g. a region',
      '  --dry-run    report what would be added, write nothing',
    ].join('\n'));
    process.exit(0);
  }
  if (!a.startsWith('--')) continue;
  const value = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : 'true';
  args.set(a.slice(2), value);
}

const cataloguePath = args.get('catalogue');
const poolPath = args.get('pool');
const floor = Math.max(1, Number(args.get('floor')) || 6);
const dryRun = args.get('dry-run') === 'true';

// Per-country overrides let one country be lifted above the global floor without lifting all of
// them: "more Canadian stations" should not mean "40 stations from every country".
const overrides = new Map();
for (const pair of String(args.get('override') || '').split(',').filter(Boolean)) {
  const [cc, n] = pair.split('=');
  if (cc && n) overrides.set(cc.trim().toLowerCase(), Math.max(1, Number(n)));
}
const prefer = args.get('prefer') ? new RegExp(args.get('prefer'), 'i') : null;

if (!cataloguePath || !poolPath) {
  console.error('need --catalogue and --pool; see --help');
  process.exit(2);
}

const load = (p) => {
  const parsed = JSON.parse(readFileSync(p, 'utf8'));
  return Array.isArray(parsed) ? parsed : parsed.stations || [];
};
const norm = (v) => String(v || '').trim().toLowerCase();
// The same identity the builder uses, so the merge cannot re-add a station the build would refuse:
// a raw-string comparison treats a bare cache-buster or an http/https pair as two streams.
const urlKey = (r) => streamKey(r.stream_url || r.streamUrl);
const countryKey = (r) => norm(r.country);

const catalogue = load(path.resolve(ROOT, cataloguePath));
const pool = load(path.resolve(ROOT, poolPath));

const haveUrls = new Set(catalogue.map(urlKey).filter(Boolean));
const haveIds = new Set(catalogue.map((r) => r.id));

// ── The same refusal the builder applies, at the place a merge actually reads ────────────────
// The builder now refuses HLS at fetch time, but this tool's candidate supply is a POOL FILE that
// may predate that rule, so the policy is repeated here rather than assumed. Measured 2026-12-06:
// five .m3u8 records and two .ts SEGMENT records as stream URLs, none of which played; the .ts pair
// returned 404 and, because the page tests only for .m3u8, went to <audio> and died silently.
// stream_type alone is not enough -- it is derived from the same extension test that misses .ts.
const HLS_URL_PATTERNS = [/\.m3u8(\?|#|$)/i, /\.ts(\?|#|$)/i];
function unplayableReason(r) {
  if (String(r.stream_type || '').trim().toLowerCase() === 'hls') return 'stream_type hls';
  if (String(r.playback_mode || '').trim().toLowerCase() === 'hls') return 'playback_mode hls';
  const url = String(r.stream_url || r.streamUrl || '');
  for (const re of HLS_URL_PATTERNS) {
    const m = url.match(re);
    if (m) return `hls url (*${m[0]})`;
  }
  return null;
}
const refused = [];

// How many of the floor each country already satisfies.
const have = new Map();
for (const r of catalogue) {
  const k = countryKey(r);
  if (k) have.set(k, (have.get(k) || 0) + 1);
}

// Candidate pool: everything in the build we do not already carry.
const byCountry = new Map();
for (const r of pool) {
  if (!urlKey(r) || haveUrls.has(urlKey(r)) || haveIds.has(r.id)) continue;
  const why = unplayableReason(r);
  if (why) { refused.push(`${r.name} — ${why}`); continue; }
  const k = countryKey(r);
  if (!k) continue;
  if (!byCountry.has(k)) byCountry.set(k, []);
  byCountry.get(k).push(r);
}

const added = [];
const perCountry = [];
for (const [country, rows] of byCountry) {
  const already = have.get(country) || 0;
  const target = overrides.get(country) ?? floor;
  const need = target - already;
  if (need <= 0) continue;
  // --prefer lets a region inside a country be taken first (Scotland is not a country code, so its
  // stations arrive as GB and would otherwise be whatever the pool happened to list first).
  if (prefer) {
    rows.sort((a, b) => Number(prefer.test(`${b.name} ${(b.tags || []).join(' ')} ${b.region || ''}`))
      - Number(prefer.test(`${a.name} ${(a.tags || []).join(' ')} ${a.region || ''}`)));
  }
  const take = rows.slice(0, need);
  for (const r of take) {
    // The page's own classifier, so an added station lands in the same display genre as everything
    // else and the genre list cannot sprout raw tags like "60s,60s and 70s.".
    const rec = projectStationTaxonomy(r);
    // "Other / Unclassified" was retired as a display genre: it became a dumping ground and was
    // merged into Mixed / Variety. A floor sweep is exactly the kind of bulk intake that would
    // resurrect it — 496 of the first 790 additions landed there — so the same ruling is applied
    // here rather than left to the next cleanup. The raw style is kept in taxonomy.genreRaw.
    if (rec.taxonomy && rec.taxonomy.genreParent === 'Other / Unclassified') {
      rec.taxonomy = { ...rec.taxonomy, genreParent: 'Mixed / Variety', mappingRule: 'floor-sweep:other-folded-into-mixed' };
    }
    if (rec.genre === 'Other / Unclassified') rec.genre = 'Mixed / Variety';
    added.push(rec);
    haveUrls.add(urlKey(r));
    haveIds.add(r.id);
  }
  perCountry.push({ country, had: already, added: take.length });
}

perCountry.sort((a, b) => b.added - a.added || a.country.localeCompare(b.country));

const merged = [...catalogue, ...added].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

console.log(`catalogue ${catalogue.length} + ${added.length} from the floor of ${floor} = ${merged.length}`);
console.log(`countries: ${have.size} had stations, ${perCountry.length} topped up`);
if (refused.length) {
  console.log(`refused as unplayable: ${refused.length}`);
  for (const line of refused) console.log(`  ${line}`);
}
for (const p of perCountry.slice(0, 12)) console.log(`  ${p.country}: ${p.had} -> ${p.had + p.added}`);

if (dryRun) {
  console.log('dry run: nothing written');
  process.exit(0);
}

const outPath = args.get('out') ? path.resolve(ROOT, args.get('out')) : path.resolve(ROOT, cataloguePath);
writeFileSync(outPath, JSON.stringify(merged, null, 1) + '\n');
console.log(`wrote ${path.relative(ROOT, outPath)}: ${merged.length} stations`);
