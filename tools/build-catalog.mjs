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
    '                                     [--out PATH] [--api https://host]',
    '',
    'Writes the relay catalog (app/agent-radio-stations.json by default).',
    'Source: radio-browser.info — public-domain station metadata.',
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

async function fetchStations() {
  const params = new URLSearchParams({
    limit: String(limit),
    hidebroken: 'true',
    order,
    reverse: 'true',
  });
  if (country) params.set('countrycode', country.toUpperCase());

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
const records = [];
for (const s of raw) {
  if (!isUsable(s)) continue;
  const rec = toRecord(s);
  if (!/^[a-z0-9][a-z0-9-]{2,79}$/i.test(rec.id) || seenIds.has(rec.id)) continue;
  seenIds.add(rec.id);
  records.push(rec);
}

records.sort((a, b) => a.name.localeCompare(b.name));

writeFileSync(outPath, JSON.stringify(records, null, 2) + '\n');
const linkOut = records.filter((r) => /(^|\.)somafm\.com$/i.test(new URL(r.stream_url).hostname)).length;
console.log(`wrote ${path.relative(ROOT, outPath)}: ${records.length} stations (${linkOut} link-out-only)`);
if (!records.length) {
  console.error('no usable records: check the mirror, the filters, or the limit');
  process.exit(1);
}
