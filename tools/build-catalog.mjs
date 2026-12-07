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
import { canonicalCountry, subdivisionCountry, normalizeCountryCode } from './country-rules.mjs';
import { streamKey } from './stream-key.mjs';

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
    '  --floor N  guarantee at least N stations per country, regardless of how popular',
    '             that country is globally. Without it the catalog is a worldwide',
    '             popularity sample and small countries are starved: measured on the',
    '             1,406-station build, Canada had 10 of its 1,672 available stations,',
    '             Australia 7 of 1,720, Japan 2 of 136, and CBC was absent entirely.',
    '',
    'Writes the relay catalog (app/agent-radio-stations.json by default).',
    'Source: radio-browser.info — public-domain station metadata.',
  ].join('\n');
}

const limit = Math.max(1, Math.min(2000, Number(args.get('limit')) || 120));
const country = args.get('country') || null;
const order = args.get('order') || 'clickcount';
const outPath = path.resolve(ROOT, args.get('out') || 'app/agent-radio-stations.json');
const floor = Math.max(0, Math.min(100, Number(args.get('floor')) || 0));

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
// Country rules live in tools/country-rules.mjs so they can be tested offline: a name overruling a
// region field is invisible to a builder test that needs the network to run.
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
    country: subdivisionCountry(canonicalCountry(s.country), s) || null,
    country_code: normalizeCountryCode(s.countrycode),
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

// ── Religious broadcasting is refused by policy ──────────────────────────────────────────────
// Policy (owner, December): no religious stations in the catalogue, in any country, in any
// language. The list below is narrow and explicit on purpose — it names religious identity, not
// vocabulary that merely looks like it. Arabic script alone is NOT a religious signal (Sana'a Radio,
// Radio Liberty and Radio Arts Tripoli are not religious), and meditation/relaxation music is not
// worship (Ambient Sleeping Pill, Yoga Chill, RMC Buddha-Bar). Equally excluded from the patterns,
// because each collides with an ordinary station name: god (Godsmack), cross (crossover), angel
// (Los Angeles), grace, faith (Faithless), spirit, temple, mission, saint, light.
const RELIGIOUS_RULES = [
  [/\bqur['’]?an\b|\bquraan\b|\bkoran\b|\bqoran\b/i, 'quran'],
  [/\bislam(ic)?\b|\bmuslim(ah)?\b|\bmoslem\b|\bsunnah\b|\bumma?h\b|\btawhid\b/i, 'islam'],
  [/\btafsir\b|\bhadith\b|\bnasheed\b|\bnasjid\b|\bmakka?h\b|\bmadinah?\b|\bramadan\b/i, 'islam'],
  [/\bchrist(ian|ians|ianity)?\b|\bjesus\b|\bmessiah\b|\bgospel\b|\bsermon\b/i, 'christian'],
  [/\bbible\b|\bscripture\b|\bchurch\b|\bcathedral\b|\bcatholic\b|\borthodox\b|\bevangelical\b/i, 'christian'],
  [/\bworship\b|\bprayer\b|\bpraising\b|\bhymns?\b|\bcongregation\b|\bdiocese\b|\bparish\b/i, 'christian'],
  [/\bradio ?maria\b|\bradio ?vaticana\b|\bewtn\b|\bvcatholic\b/i, 'christian'],
  [/\bhindu\b|\bsanatan\b|\bbhajan\b|\bkirtan\b|\bmantra\b|\bvedic\b|\bganesh\b|\bshiva\b|\bkrishna\b/i, 'hindu'],
  [/\bbuddhis[mt]s?\b|\bmonastery\b|\bdalai lama\b/i, 'buddhist'],
  [/\bjewish\b|\bjudaism\b|\bjudaic\b|\bsynagogue\b|\btorah\b|\bkabbalah?\b/i, 'jewish'],
  [/\bsikh\b|\bgurdwara\b|\bgurbani\b/i, 'sikh'],
  [/\breligio(n|us)\b|\bspiritual\b|\bdevotional\b|\bfaith[\s-]?based\b/i, 'religious'],
  [/\bchristmas\b|\bxmas\b|\bcarols?\b|\bchanukah\b|\bhanukkah\b/i, 'religious holiday'],
  [/القرآن|قرآن|قران|إسلام|اسلام|السنة|تفسير|حديث|دعاء|تراتيل|تكبيرات|تراويح|مسجد|الصحابة|السلف/u, 'arabic religious'],
  [/المعيقلي|الحصري|العفاسي|الدوسري|إسماعيل/u, 'arabic reciter'],
];

function religiousReason(s) {
  const tags = Array.isArray(s.tags) ? s.tags.join(' ') : String(s.tags || '');
  const blob = [s.name, s.genre_raw, s.genre, tags, s.homepage].map((v) => String(v || '')).join(' ');
  for (const [re, label] of RELIGIOUS_RULES) {
    if (re.test(blob)) return `religious (${label})`;
  }
  return null;
}

function exclusionReason(s) {
  const code = String(s.countrycode || '').trim().toUpperCase();
  if (EXCLUDED_COUNTRY_CODES.has(code)) return `country code ${code}`;
  const name = String(s.country || '').trim();
  if (EXCLUDED_COUNTRY_NAMES.some((re) => re.test(name))) return `country "${name}"`;
  const place = [s.state, s.city].map((v) => String(v || '').trim()).filter(Boolean);
  for (const p of place) {
    if (EXCLUDED_PLACES.some((re) => re.test(p))) return `place "${p}" with country "${name || 'missing'}"`;
  }
  const religious = religiousReason(s);
  if (religious) return religious;
  return null;
}

// ── HLS is refused at the source, not filtered out of the artifact ──────────────────────────
// Measured 2026-12-06 on the served page: five records carried an .m3u8 manifest and two carried a
// single .ts SEGMENT path where a stream belongs. None played, and the second kind dies silently:
// the page's isHlsUrl() tests for .m3u8, so a .ts record never takes the HLS path -- it is handed
// to <audio>, which cannot decode a transport stream. Both .ts URLs were re-measured that day and
// answered 404 (Radio 4 text/xml, BBC News HD application/json), because a live segment number is
// already stale by the time it is published.
//
// The first removal keyed on the extension of the URL and left the two .ts records behind, so it
// was under-counting by exactly the case that cannot be seen by eye. The key is therefore every
// signal that makes the URL unplayable here -- the source's hls flag, and either extension -- and
// NOT stream_type, which is derived from the same extension test and so is blind to .ts.
//
// When the page can actually buffer a manifest (hls.js reached, CSP admitting the hosts, audio
// buffered), delete this rule and rebuild; the catalogue will repopulate itself.
const HLS_URL_PATTERNS = [/\.m3u8(\?|#|$)/i, /\.ts(\?|#|$)/i];

function hlsReason(s) {
  const url = String(s.url_resolved || s.url || '');
  if (Number(s.hls) === 1) return 'source declares hls';
  for (const re of HLS_URL_PATTERNS) {
    const m = url.match(re);
    if (m) return `hls url (*${m[0]})`;
  }
  return null;
}

// Every refusal, in one place, so both fetch paths apply the same policy.
function policyReason(s) {
  return exclusionReason(s) || hlsReason(s);
}

async function fetchStations({ limit: reqLimit = limit, countryCode = country, reqOrder = order } = {}) {
  const params = new URLSearchParams({
    limit: String(reqLimit),
    hidebroken: 'true',
    order: reqOrder,
    reverse: 'true',
  });
  if (countryCode) params.set('countrycode', countryCode.toUpperCase());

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

const raw = await fetchStations();
const seenIds = new Set();
// One station, one record. The id is derived from the name and the station uuid, so the same stream
// listed twice with a different name or url passes an id-only check: measured on the shipped
// catalogue, eleven pairs pointed at the same audio, four differing only by a bare epoch
// cache-buster and seven only by http vs https. See tools/stream-key.mjs.
const seenStreams = new Set();
const records = [];
const excluded = [];
for (const s of raw) {
  if (!isUsable(s)) continue;
  const why = policyReason(s);
  if (why) { excluded.push(`${s.name} — ${why}`); continue; }
  const rec = toRecord(s);
  if (!/^[a-z0-9][a-z0-9-]{2,79}$/i.test(rec.id) || seenIds.has(rec.id)) continue;
  const key = streamKey(rec.stream_url);
  if (key && seenStreams.has(key)) continue;
  seenIds.add(rec.id);
  if (key) seenStreams.add(key);
  records.push(rec);
}

// ---------------------------------------------------------------------------------------------
// Per-country floor.
//
// The base fetch asks for the most-clicked stations IN THE WORLD, so a country's share is a function
// of global popularity rather than of how much radio it has. Measured on the 1,406-station build:
// Canada 10 of 1,672 available, Australia 7 of 1,720, Brazil 18 of 2,471, Japan 2 of 136, and not one
// CBC station. A floor makes coverage a rule instead of a batch of hand-added stations.
//
// Countries come from the index in ONE request; only countries below the floor are queried, so the
// cost is one extra request per under-represented country, not per country.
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
  throw new Error(`every radio-browser mirror failed for /json/countries:\n  ${errors.join('\n  ')}`);
}

const countByCountry = (list) => {
  const m = new Map();
  for (const r of list) {
    const k = String(r.country || '').trim().toLowerCase();
    if (k) m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
};

let flooredCountries = 0;
let flooredAdded = 0;

if (floor > 0 && !country) {
  const have = countByCountry(records);
  const index = await fetchCountryIndex();
  const short = index
    .filter((c) => Number(c.stationcount) > 0)
    .map((c) => ({
      name: String(c.name || '').trim(),
      code: c.iso_3166_1 || '',
      have: have.get(String(c.name || '').trim().toLowerCase()) || 0,
    }))
    .filter((c) => c.have < floor && !EXCLUDED_COUNTRY_CODES.has(String(c.code).toUpperCase()))
    .sort((a, b) => a.have - b.have);

  process.stderr.write(`floor ${floor}: ${short.length} countries below the floor; topping up\n`);

  for (const c of short) {
    if (!c.code) continue;
    let list;
    try {
      // votes, not clickcount: inside a small country the vote count is the better signal that
      // anybody has ever listened, and clickcount is dominated by one or two big rows.
      list = await fetchStations({
        limit: Math.min(200, Math.max(30, floor * 4)),
        countryCode: c.code,
        reqOrder: 'votes',
      });
    } catch (e) {
      process.stderr.write(`  ${c.name}: skipped (${e.message.split('\n')[0]})\n`);
      continue;
    }
    let seen = c.have;
    let added = 0;
    for (const s of list) {
      if (seen >= floor) break;
      if (!isUsable(s)) continue;
      const why = policyReason(s);
      if (why) { excluded.push(`${s.name} — ${why}`); continue; }
      const rec = toRecord(s);
      if (!/^[a-z0-9][a-z0-9-]{2,79}$/i.test(rec.id) || seenIds.has(rec.id)) continue;
      const key = streamKey(rec.stream_url);
      if (key && seenStreams.has(key)) continue;
      seenIds.add(rec.id);
      if (key) seenStreams.add(key);
      records.push(rec);
      seen += 1;
      added += 1;
    }
    if (added) {
      flooredCountries += 1;
      flooredAdded += added;
      process.stderr.write(`  ${c.name}: ${c.have} -> ${seen} (+${added})\n`);
    }
  }
  process.stderr.write(`floor ${floor}: +${flooredAdded} stations across ${flooredCountries} countries\n`);
}

records.sort((a, b) => a.name.localeCompare(b.name));

writeFileSync(outPath, JSON.stringify(records, null, 2) + '\n');
const linkOut = records.filter((r) => /(^|\.)somafm\.com$/i.test(new URL(r.stream_url).hostname)).length;
console.log(`wrote ${path.relative(ROOT, outPath)}: ${records.length} stations (${linkOut} link-out-only${flooredAdded ? `, +${flooredAdded} from the per-country floor of ${floor}` : ''})`);
if (excluded.length) {
  console.log(`excluded by policy: ${excluded.length}`);
  for (const line of excluded) console.log(`  ${line}`);
}
if (!records.length) {
  console.error('no usable records: check the mirror, the filters, or the limit');
  process.exit(1);
}
