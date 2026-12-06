/**
 * Resolve station locations to coordinates, offline, once.
 *
 * The page already ships Leaflet and Esri satellite tiles, so the "Broadcast origin" map
 * needs no API key and no server. What it lacks on a static host is the coordinate step:
 * the relay resolves a station's location at runtime, so the served catalogue has
 * resolvedLat/resolvedLon on none of its 1,320 stations and the map plots nothing.
 *
 * The precision available in the catalogue is:
 *   exact    154 stations already carry latitude/longitude
 *   region   545 stations have a region (212 distinct region+country pairs)
 *   country  621 stations have only a country (115 distinct)
 *
 * So 327 lookups cover the whole catalogue. Results are cached in docs/geo.json so
 * re-running costs nothing, and the page resolves stations client-side from that table -
 * no rebuild of the injected catalogue is needed.
 *
 * Nominatim's usage policy requires <= 1 request/second and an identifying User-Agent.
 * Both are honoured here.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');

const CATALOG = process.argv.includes('--catalog')
  ? process.argv[process.argv.indexOf('--catalog') + 1] : path.join(ROOT, 'catalog.json');
const OUT = process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1] : path.join(ROOT, 'docs', 'geo.json');
const LIMIT = process.argv.includes('--limit')
  ? parseInt(process.argv[process.argv.indexOf('--limit') + 1], 10) : 0;

const UA = 'AgentRadioGeo/1.0 (https://agenticocho.github.io/agent-radio-v11/)';
const ENDPOINT = 'https://nominatim.openstreetmap.org/search';

const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

// The catalogue uses official country names. "The United States Of America" is enough to
// send Nominatim to a village called California in Maine instead of the state - measured,
// 47.07/-68.10. Seven names need mapping; the rest only need the leading article removed.
const COUNTRY_FIX = {
  'islamic republic of iran': 'Iran',
  'taiwan, republic of china': 'Taiwan',
  'the democratic republic of the congo': 'Democratic Republic of the Congo',
  'the united arab emirates': 'United Arab Emirates',
  'the united kingdom of great britain and northern ireland': 'United Kingdom',
  'the united states of america': 'United States',
  'united republic of tanzania': 'Tanzania',
};
function countryQuery(c) {
  const k = norm(c);
  if (COUNTRY_FIX[k]) return COUNTRY_FIX[k];
  return String(c || '').replace(/^the\s+/i, '').trim();
}

// Accept a hit only when it is an administrative area. This is the check that rejects
// "California, Maine" (type=locality) in favour of the state (type=administrative).
const REGION_TYPES = new Set(['state','administrative','region','province','county',
                              'municipality','district','territory','state_district',
                              'city','town','borough','suburb']);
// never geocode these: 'unknown' resolved to a point in India once, which would have put
// a station on the map in a country it is not in
const BAD_COUNTRY = new Set(['', 'unknown', 'none', 'n/a', 'null']);
const COUNTRY_TYPES = new Set(['administrative','country','state']);

const sleep = ms => new Promise(r => setTimeout(r, ms));

// A COUNTRY lookup is the one place the administrative-area preference is not enough.
// Measured 2026-12-06: Nominatim's first hit for "Georgia" is the US state of the same
// name — type `administrative`, display_name "Georgia, United States" — so it passes
// every check the region path uses, and two Georgian stations were plotted in Macon, GA.
// A country is the place whose own display name's FIRST component is its country: the
// state's is "Georgia" against a country of "United States", the country's is its own
// local name (საქართველო). Fail closed — a hit that cannot be confirmed is recorded in
// `failed` and listed for a person to look at, never guessed at.
function isOwnCountry(hit) {
  const name = norm(String(hit && hit.display_name || '').split(',')[0]);
  const country = norm(hit && hit.address && hit.address.country);
  return !!name && name === country;
}

let lastCall = 0;
async function geocode(q, allowedTypes, featuretype, ownCountry) {
  // hard 1.1s spacing, measured from the end of the previous call
  const wait = 1100 - (Date.now() - lastCall);
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();

  let url = `${ENDPOINT}?q=${encodeURIComponent(q)}&format=jsonv2&limit=5&addressdetails=1`;
  if (featuretype) url += `&featuretype=${featuretype}`;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } });
    if (!res.ok) return { err: `HTTP ${res.status}` };
    const arr = await res.json();
    if (!Array.isArray(arr) || !arr.length) return { err: 'no match' };
    // pick the first hit that is the right KIND of thing, not merely the first hit
    const candidates = arr.filter(r => allowedTypes.has(String(r.type || '').toLowerCase()));
    const good = ownCountry ? candidates.find(isOwnCountry) : candidates[0];
    if (!good) {
      const first = arr[0] || {};
      return { err: ownCountry && candidates.length
        ? `not the country itself (${String(first.display_name || first.type).slice(0, 40)})`
        : `wrong type (${first.type})` };
    }
    const lat = parseFloat(good.lat), lon = parseFloat(good.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { err: 'bad coords' };
    return { lat: +lat.toFixed(4), lon: +lon.toFixed(4), type: good.type };
  } catch (e) {
    return { err: String(e && e.message || e).slice(0, 60) };
  }
}

async function main() {
  const cat = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  const records = cat.stations || cat;

  // load cache
  let cache = { regions: {}, countries: {}, failed: {} };
  if (fs.existsSync(OUT)) {
    try { cache = Object.assign(cache, JSON.parse(fs.readFileSync(OUT, 'utf8'))); } catch {}
  }

  // collect what is actually needed
  const wantRegions = new Set(), wantCountries = new Set();
  for (const r of records) {
    if (r.latitude != null && r.longitude != null) continue;   // exact: no lookup needed
    const region = norm(r.region), country = norm(r.country);
    if (BAD_COUNTRY.has(country)) continue;
    // "spain|spain" is not a place: querying it returned a library. A region equal to its
    // own country is country-level information, so it belongs in the country table.
    if (region && country && region !== country) wantRegions.add(`${region}|${country}`);
    if (country && (!region || region === country)) wantCountries.add(country);
    else if (country) wantCountries.add(country);
  }

  const todoRegions = [...wantRegions].filter(k => !cache.regions[k] && !cache.failed[k]);
  const todoCountries = [...wantCountries].filter(k => !cache.countries[k] && !cache.failed[k]);

  console.log(`  regions needed  : ${wantRegions.size}  (to fetch ${todoRegions.length})`);
  console.log(`  countries needed: ${wantCountries.size}  (to fetch ${todoCountries.length})`);
  console.log(`  cache hits      : ${wantRegions.size - todoRegions.length + (wantCountries.size - todoCountries.length)}`);

  let n = 0;
  const budget = LIMIT || Infinity;

  for (const key of todoRegions) {
    if (n >= budget) break;
    const [region, country] = key.split('|');
    // state first: it is the common case and stops a same-named village winning
    let r = await geocode(`${region}, ${countryQuery(country)}`, REGION_TYPES, 'state');
    if (r.lat == null) r = await geocode(`${region}, ${countryQuery(country)}`, REGION_TYPES);
    n++;
    if (r.lat != null) cache.regions[key] = [r.lat, r.lon];
    else {
      // a region that will not resolve is not a failure of the run: fall back to country
      cache.failed[key] = r.err || 'no match';
    }
    if (n % 20 === 0) process.stdout.write(`\r  geocoded ${n}  regions=${Object.keys(cache.regions).length} failed=${Object.keys(cache.failed).length}`);
  }

  for (const country of todoCountries) {
    if (n >= budget) break;
    const r = await geocode(countryQuery(country), COUNTRY_TYPES, null, true);
    n++;
    if (r.lat != null) cache.countries[country] = [r.lat, r.lon];
    else cache.failed[country] = r.err || 'no match';
    if (n % 20 === 0) process.stdout.write(`\r  geocoded ${n}  countries=${Object.keys(cache.countries).length} failed=${Object.keys(cache.failed).length}`);
  }

  cache.generated = new Date().toISOString();
  cache.note = 'Offline geocoding of distinct region+country and country keys via Nominatim. '
             + 'Coordinates only - no third-party bulk data is redistributed.';
  fs.writeFileSync(OUT, JSON.stringify(cache, null, 1));

  // report coverage against the catalogue
  let exact = 0, region = 0, country = 0, unmapped = 0;
  for (const r of records) {
    if (r.latitude != null && r.longitude != null) { exact++; continue; }
    const reg = norm(r.region), cou = norm(r.country);
    if (reg && cou && cache.regions[`${reg}|${cou}`]) region++;
    else if (cou && cache.countries[cou]) country++;
    else unmapped++;
  }
  console.log(`\n\n  geocoded requests : ${n}`);
  console.log(`  region hits       : ${Object.keys(cache.regions).length}/${wantRegions.size}`);
  console.log(`  country hits      : ${Object.keys(cache.countries).length}/${wantCountries.size}`);
  console.log(`  failed keys       : ${Object.keys(cache.failed).length}`);
  console.log(`\n  coverage of ${records.length} stations:`);
  console.log(`    exact   ${exact}`);
  console.log(`    region  ${region}`);
  console.log(`    country ${country}`);
  console.log(`    unmapped ${unmapped}`);
  console.log(`\n  wrote ${OUT} (${fs.statSync(OUT).size} B)`);
}

main().catch(e => { console.error(e); process.exit(1); });
