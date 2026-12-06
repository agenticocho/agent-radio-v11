#!/usr/bin/env node
// tools/build-catalog.mjs — build app/agent-radio-stations.json locally.
//
// The production catalog is deliberately NOT part of this baseline (see
// SOURCE-ADMISSION.md: "Deliberately excluded: catalogs ..."). Without it the
// relay starts with an empty catalog, so /catalog.json is empty and every
// /stream/:id answers 400. This tool closes that packaging gap without
// committing third-party station data: it fetches public-domain metadata from
// radio-browser.info ("Data license: public domain", https://www.radio-browser.info/)
// and writes the subset of fields the relay reads.
//
// The output file is git-ignored, so a generated catalog never drifts into an
// admission record or a manifest check. Hosts with an explicit link-out policy
// (SomaFM) are loaded too: the relay refuses them at /stream time and annotates
// /catalog.json with the alternative. That rule lives in the relay and only
// there, so a second copy cannot desync.
//
// Usage:
//   node tools/build-catalog.mjs                      # 120 most-clicked stations
//   node tools/build-catalog.mjs --limit 300 --country US
//   node tools/build-catalog.mjs --out /tmp/stations.json
//
// No dependencies. Node 18+.

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i];
  if (a === '--help' || a === '-h') {
    console.log(usage());
    process.exit(0);
  }
  if (!a.startsWith('--')) continue;
  const value = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : 'true';
  args.set(a.slice(2), value);
}
function usage() {
  return [
    'usage: node tools/build-catalog.mjs [--limit N] [--country CC] [--order clickcount|votes]',
    '                                     [--floor N] [--out PATH] [--api https://host]',
    '',
    'Writes the relay catalog (app/agent-radio-stations.json by default).',
    'Source: radio-browser.info — public-domain station metadata.',
    '',
    '--floor N  after the popularity pass, top up every country below N stations. Off by default.',
    '           Without it a country\'s share of the catalogue is a function of GLOBAL popularity,',
    '           not of that country: measured here, Canada had 9 stations against 1,672 non-broken',
    '           Canadian stations in the source. The floor is a measurement, not a taste — N is',
    '           chosen against page weight on this side, not copied from another deployment.',
  ].join('\n');
}

const limit = Math.max(1, Math.min(2000, Number(args.get('limit')) || 120));
const country = args.get('country') || null;
const order = args.get('order') || 'clickcount';
const outPath = path.resolve(ROOT, args.get('out') || 'app/agent-radio-stations.json');

const FALLBACK_APIS = [
  'https://de1.api.radio-browser.info',
  'https://de2.api.radio-browser.info',
  'https://fi1.api.radio-browser.info',
];

async function apiBases() {
  if (args.get('api')) return [args.get('api').replace(/\/+$/, '')];
  try {
    const res = await fetch('https://all.api.radio-browser.info/json/servers', {
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      const servers = await res.json();
      const bases = servers.map((s) => `https://${s.name}`);
      if (bases.length) return bases;
    }
  } catch { /* fall through to the fixed list */ }
  return FALLBACK_APIS;
}

function slug(text) {
  return String(text)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'station';
}

// One radio-browser record -> the record shape the relay's loadCatalog() reads.
// See app/agent-radio-relay-v11.2.js: loadCatalog() + deriveMetadata().
function toRecord(s) {
  const tags = String(s.tags || '').split(',').map((t) => t.trim()).filter(Boolean);
  const languages = String(s.languagecodes || s.language || '')
    .split(',').map((t) => t.trim()).filter(Boolean);
  const hls = Number(s.hls) === 1 || /\.m3u8(\?|$)/i.test(s.url_resolved || '');
  return {
    id: `${slug(s.name)}-${String(s.stationuuid).slice(0, 8)}`,
    station_uuid: s.stationuuid,
    name: String(s.name || '').trim(),
    stream_url: s.url_resolved || s.url,
    homepage: s.homepage || null,
    favicon: s.favicon || null,
    genre: tags[0] || null,
    tags,
    country: s.country || null,
    country_code: s.countrycode || null,
    region: s.state || null,
    city: null,
    language: s.language || null,
    languages,
    codec: s.codec || null,
    bitrate_kbps: Number(s.bitrate) || null,
    stream_type: hls ? 'hls' : 'icecast',
    latitude: s.geo_lat ?? null,
    longitude: s.geo_long ?? null,
    verification_status: 'accepted',
    checked_at: s.lastchecktime_iso8601 || null,
  };
}

function isUsable(s) {
  const url = s.url_resolved || s.url;
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (Number(s.lastcheckok) !== 1) return false;
  if (!s.name || !s.stationuuid) return false;
  return true;
}

// ── The catalogue's exclusion rule ──────────────────────────────────────────────────────────
// Mike's instruction, relayed 2026-12-06: Israel and all Israeli stations do not go in the
// catalogue. It lives here rather than in a hand edit because a hand edit expires: the next
// build restores every record a human deleted. The rule is the only durable form of the removal.
//
// The blind spot it has to cover, measured on the served catalogue: all four records that ever
// carried the exclusion were tagged `country: Israel` and TWO had no country code at all, so a
// filter reading only `countrycode` would have missed half of them. Hence three signals —
// country code, country name, and city/region place names for records whose country is missing.
//
// It fails CLOSED on ambiguity: a record is excluded only on a positive match. A name that merely
// looks foreign stays, because dropping a station on a guess is worse than keeping one too many.
const EXCLUDED_COUNTRY_CODES = new Set(['IL']);
const EXCLUDED_COUNTRY_NAMES = [/^israel$/i, /^state of israel$/i, /^ישראל$/];
// Place names that are unambiguous in a city/region field. Matched on city and state only —
// never on the station's own name, which can legitimately contain any word.
const EXCLUDED_PLACES = [
  /^tel[- ]?aviv/i, /^jerusalem$/i, /^haifa$/i, /^beersheba$/i, /^be'er sheva$/i,
  /^eilat$/i, /^netanya$/i, /^ashdod$/i, /^herzliya/i, /^ra'anana$/i, /^petah tikva$/i,
  /^holon$/i, /^rishon le/i, /^rehovot$/i, /^kfar saba$/i, /^hadera$/i, /^modi'in/i,
];

function exclusionReason(s) {
  const code = String(s.countrycode || '').trim().toUpperCase();
  if (EXCLUDED_COUNTRY_CODES.has(code)) return `country code ${code}`;
  const name = String(s.country || '').trim();
  if (EXCLUDED_COUNTRY_NAMES.some((re) => re.test(name))) return `country "${name}"`;
  const place = [s.state, s.city].map((v) => String(v || '').trim()).filter(Boolean);
  for (const p of place) {
    if (EXCLUDED_PLACES.some((re) => re.test(p))) return `place "${p}" with country "${name || 'missing'}"`;
  }
  return null;
}

async function fetchStations(extra = {}) {
  const params = new URLSearchParams({
    limit: String(limit),
    hidebroken: 'true',
    order,
    reverse: 'true',
    ...extra,
  });
  if (country && !extra.countrycode) params.set('countrycode', country.toUpperCase());

  const errors = [];
  for (const base of await apiBases()) {
    const url = `${base}/json/stations/search?${params}`;
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'AgentRadio/11.2 (catalog builder; local)' },
        signal: AbortSignal.timeout(25000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = await res.json();
      if (!Array.isArray(list)) throw new Error('unexpected response (not a JSON array)');
      return list;
    } catch (e) {
      errors.push(`${base}: ${e.message}`);
    }
  }
  throw new Error(`every radio-browser mirror failed:\n  ${errors.join('\n  ')}`);
}

async function fetchCountryIndex() {
  const errors = [];
  for (const base of await apiBases()) {
    try {
      const res = await fetch(`${base}/json/countries`, {
        headers: { 'User-Agent': 'AgentRadio/11.2 (catalog builder; local)' },
        signal: AbortSignal.timeout(25000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = await res.json();
      if (!Array.isArray(list)) throw new Error('unexpected response (not a JSON array)');
      return list;
    } catch (e) {
      errors.push(`${base}: ${e.message}`);
    }
  }
  throw new Error(`every radio-browser mirror failed:\n  ${errors.join('\n  ')}`);
}

const raw = await fetchStations();
const seenIds = new Set();
const seenUrls = new Set();
const records = [];
const excluded = [];

function admit(s, into) {
  if (!isUsable(s)) return false;
  const why = exclusionReason(s);
  if (why) { excluded.push(`${s.name} — ${why}`); return false; }
  const url = s.url_resolved || s.url;
  const rec = toRecord(s);
  if (!/^[a-z0-9][a-z0-9-]{2,79}$/i.test(rec.id) || seenIds.has(rec.id) || seenUrls.has(url)) return false;
  seenIds.add(rec.id);
  seenUrls.add(url);
  into.push(rec);
  return true;
}

for (const s of raw) admit(s, records);

// ── The floor ──────────────────────────────────────────────────────────────────────────────
// The popularity pass above sorts the whole world by clickcount, so a country's share of the
// catalogue is a function of global popularity rather than of that country. Measured before this
// existed: Canada 9 stations, Ireland 4, against 1,672 non-broken Canadian stations in the source.
// The top-up fetches per country, so what it adds is bounded by the floor and not by the world.
//
// The floor is OFF by default. A build without it must keep behaving exactly as it did, because
// run.sh calls this tool and a default change would silently move every box's catalogue.
const floor = Math.max(0, Math.min(100, Number(args.get('floor')) || 0));
let floorReport = null;
if (floor > 0) {
  const counts = new Map();
  for (const r of records) {
    const c = String(r.country_code || '').trim().toUpperCase();
    if (c) counts.set(c, (counts.get(c) || 0) + 1);
  }
  const added = [];
  const failures = [];
  // The target list comes from the SOURCE's country index, not from the countries the popularity
  // pass happened to reach. Deriving it from `counts` alone was the first version of this and it
  // under-reports badly: a country with ZERO records never enters the map, so the countries the
  // catalogue is emptiest in are exactly the ones it would never top up. Measured on floor 6:
  // +166 across 47 countries from `counts` alone, against a +1,0xx once absent countries counted.
  let index = [];
  try {
    index = await fetchCountryIndex();
  } catch (e) {
    failures.push(`country index: ${e.message.split('\n')[0]}`);
  }
  for (const c of index) {
    const code = String(c.iso_3166_1 || '').trim().toUpperCase();
    if (!code || code === 'ZZ') continue;
    if (!Number(c.stationcount)) continue;
    if (!counts.has(code)) counts.set(code, 0);
  }
  const short = [...counts.entries()].filter(([, n]) => n < floor).sort((a, b) => a[0].localeCompare(b[0]));
  for (const [code, have] of short) {
    const want = floor - have;
    let list;
    try {
      list = await fetchStations({ countrycode: code, limit: String(Math.max(want + 5, 10)) });
    } catch (e) {
      failures.push(`${code}: ${e.message.split('\n')[0]}`);
      continue;
    }
    let got = 0;
    for (const s of list) {
      if (got >= want) break;
      if (admit(s, added)) got += 1;
    }
    if (got < want) failures.push(`${code}: wanted ${want}, found ${got}`);
  }
  records.push(...added);
  floorReport = { floor, countriesBelow: short.length, added: added.length, failures };
}

records.sort((a, b) => a.name.localeCompare(b.name));

writeFileSync(outPath, JSON.stringify(records, null, 2) + '\n');
const linkOut = records.filter((r) => /(^|\.)somafm\.com$/i.test(new URL(r.stream_url).hostname)).length;
console.log(`wrote ${path.relative(ROOT, outPath)}: ${records.length} stations (${linkOut} link-out-only)`);
if (floorReport) {
  console.log(
    `floor ${floorReport.floor}: +${floorReport.added} across ${floorReport.countriesBelow} countries below the floor` +
      (floorReport.failures.length ? ` · ${floorReport.failures.length} country request(s) short` : ''),
  );
  for (const f of floorReport.failures.slice(0, 12)) console.log(`  ${f}`);
}
if (excluded.length) {
  console.log(`excluded by policy: ${excluded.length}`);
  for (const line of excluded) console.log(`  ${line}`);
}
if (!records.length) {
  console.error('no usable records: check the mirror, the filters, or the limit');
  process.exit(1);
}
