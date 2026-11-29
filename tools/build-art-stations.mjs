#!/usr/bin/env node
// tools/build-art-stations.mjs — rebuild app/art/stations/ from each station's own site.
//
// The catalog references station artwork as art/stations/<slug>-<uuid8>.<ext>. Those images
// are third-party and are not admitted (see SOURCE-ADMISSION.md), so a fresh clone renders a
// generated monogram tile for every one of those stations and the artwork step cannot be
// reproduced from the repository alone — nor from the Mac, which is where they first came from.
//
// This tool makes the step reproducible from public sources only, for anyone who downloads the
// repository: it fetches each station's own homepage and takes the best icon the page declares
// (<link rel="icon">, apple-touch-icon, og:image, then /favicon.ico), then writes the bytes at
// the exact filename the catalog expects. Output is git-ignored alongside the catalog and the
// Exclusive artwork.
//
// Source order per station, first usable wins:
//   1. <link rel="icon|shortcut icon|apple-touch-icon"> whose type/extension matches the target
//   2. og:image, if it decodes to an image
//   3. any declared icon, transcoded to the target extension when ffmpeg can (png/jpg/webp)
//   4. <origin>/favicon.ico as a last resort
//
// Usage:
//   node tools/build-art-stations.mjs                  # all art/stations records
//   node tools/build-art-stations.mjs --dry-run        # resolve and report, write nothing
//   node tools/build-art-stations.mjs --limit 20       # first N records, for a smoke test
//   node tools/build-art-stations.mjs --catalog PATH --art DIR --report PATH
//
// No dependencies. Node 18+. Needs network; uses ffmpeg only when a conversion is required.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i];
  if (a === '--help' || a === '-h') {
    console.log('usage: node tools/build-art-stations.mjs [--dry-run] [--limit N] [--catalog PATH] [--art DIR] [--report PATH]');
    process.exit(0);
  }
  if (!a.startsWith('--')) continue;
  const v = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : 'true';
  args.set(a.slice(2), v);
}

const DRY = args.has('dry-run');
const LIMIT = Number(args.get('limit')) || 0;
const CONCURRENCY = Number(args.get('concurrency')) || 6;
const TIMEOUT_MS = Number(args.get('timeout')) || 12000;
// Same resolution as the relay: the projected catalog wins, the plain build is the fallback,
// so `build-catalog.mjs` output works here without the user passing --catalog.
function resolveCatalog(explicit) {
  if (explicit) return path.resolve(ROOT, explicit);
  const names = ['app/agent-radio-stations-v11.2-projected.json', 'app/agent-radio-stations.json'];
  const hit = names.map((n) => path.resolve(ROOT, n)).find((p) => fs.existsSync(p));
  return hit || path.resolve(ROOT, names[0]);
}
const CATALOG = resolveCatalog(args.get('catalog'));
const ART_DIR = path.resolve(ROOT, args.get('art') || 'app/art/stations');
const REPORT = path.resolve(ROOT, args.get('report') || 'art-stations-report.json');

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.ico', '.svg']);
const MAX_BYTES = 800 * 1024;        // prefer icons at or below this
const HARD_CAP  = 4 * 1024 * 1024;    // download ceiling; larger than MAX_BYTES so we can downscale

if (!fs.existsSync(CATALOG)) {
  console.error(`catalog not found: ${CATALOG}\nBuild or install one first (see README).`);
  process.exit(1);
}

const catalog = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
let targets = catalog.filter((r) => typeof r.favicon === 'string' && r.favicon.startsWith('art/stations/'));
if (LIMIT) targets = targets.slice(0, LIMIT);
if (!targets.length) { console.log('no art/stations records in this catalog — nothing to do'); process.exit(0); }

const originOf = (url) => { try { return new URL(url).origin; } catch { return null; } };
const abs = (u, base) => { try { return new URL(u, base).toString(); } catch { return null; } };
const extOf = (u) => { try { const p = new URL(u).pathname.toLowerCase(); const e = path.extname(p); return IMAGE_EXT.has(e) ? e : ''; } catch { return ''; } };

function candidatesFromHtml(html, base) {
  const out = [];
  const linkRe = /<link\b[^>]*>/gi;
  for (const tag of html.match(linkRe) || []) {
    const rel = (tag.match(/\brel\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
    if (!/\b(icon|apple-touch-icon|apple-touch-icon-precomposed|mask-icon)\b/i.test(rel)) continue;
    const href = (tag.match(/\bhref\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!href || /^data:/i.test(href)) continue;
    const u = abs(href, base); if (u) out.push({ url: u, kind: 'link-icon' });
  }
  const og = (html.match(/<meta[^>]+property\s*=\s*["']og:image["'][^>]*>/i) || [])[0]
    || (html.match(/<meta[^>]+name\s*=\s*["']twitter:image["'][^>]*>/i) || [])[0];
  if (og) {
    const content = (og.match(/content\s*=\s*["']([^"']+)["']/i) || [])[1];
    const u = content && abs(content, base); if (u) out.push({ url: u, kind: 'og-image' });
  }
  return out;
}

async function fetchWithTimeout(url, opts = {}) {
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': UA, Accept: 'text/html,image/*,*/*' },
    signal: AbortSignal.timeout(opts.timeout || TIMEOUT_MS),
  });
  return res;
}

function decodeOk(buf, wantExt = '', ct = '') {
  // Cheap signature check: refuse HTML/JSON served with an image-ish URL. SVG is a real
  // icon format the relay serves, so markup is only rejected when the target is not SVG.
  if (buf.length < 16 || buf.length > HARD_CAP) return false;
  const head = buf.subarray(0, 24).toString('latin1');
  const looksMarkup = /^\s*<(\?xml|svg|!doctype|html)/i.test(head);
  if (looksMarkup) return wantExt === '.svg' || /svg/i.test(ct);
  if (/^\s*[{[]/.test(head)) return false;
  return true;
}

async function download(url, wantExt = '') {
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const ct = res.headers.get('content-type') || '';
  const buf = Buffer.from(await res.arrayBuffer());
  if (/text\/html|application\/json/i.test(ct)) throw new Error(`not an image (${ct})`);
  if (!decodeOk(buf, wantExt, ct)) throw new Error(`unusable bytes (${ct || 'no type'}, ${buf.length}B)`);
  return { buf, ct };
}

// Minimal ICO container: 6-byte header, one 16-byte directory entry, PNG payload.
// ICO has allowed an embedded PNG since Vista, so a PNG can become a real .ico without
// an encoder — which ffmpeg does not provide for this format.
function pngToIco(png, size = 0) {
  const dim = size || 0;                       // 0 means 256 in the ICO directory
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4);
  const dir = Buffer.alloc(16);
  dir.writeUInt8(dim >= 256 ? 0 : dim, 0);
  dir.writeUInt8(dim >= 256 ? 0 : dim, 1);
  dir.writeUInt8(0, 2); dir.writeUInt8(0, 3);
  dir.writeUInt16LE(1, 4); dir.writeUInt16LE(32, 6);
  dir.writeUInt32LE(png.length, 8); dir.writeUInt32LE(22, 12);
  return Buffer.concat([head, dir, png]);
}

// What the bytes are, not what the URL said. Servers serve PNG at a .ico path and WebP at a
// .jpg one; the relay sets Content-Type from the filename, so a lie here becomes a mislabelled
// response rather than a broken one. Caught by running the builder from a fresh clone: one
// .ico held raw PNG and one .jpg held WebP.
function sniffExt(buf) {
  if (!buf || buf.length < 8) return '';
  if (buf[0] === 0xff && buf[1] === 0xd8) return '.jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return '.webp';
  if (buf.subarray(0, 3).toString('latin1') === 'GIF') return '.gif';
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) return '.ico';
  if (/^\s*</.test(buf.subarray(0, 8).toString('latin1'))) return '.svg';
  return '';
}

function writeAt(buf, dest, srcExt, wantExt) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const oversized = buf.length > MAX_BYTES;
  const realExt = sniffExt(buf) || srcExt;
  const same = (a, b) => a === b || (a === '.jpeg' && b === '.jpg') || (a === '.jpg' && b === '.jpeg');
  if (same(realExt, wantExt) && !oversized) { fs.writeFileSync(dest, buf); return { converted: false }; }
  if (oversized && !wantExt) throw new Error(`oversized (${buf.length}B) with no target extension`);
  const tmp = dest + '.src' + (realExt || '.bin');
  fs.writeFileSync(tmp, buf);
  if (wantExt === '.ico') {
    // Re-encode to PNG first, then wrap, so the .ico is a valid container whatever the source.
    const pngTmp = dest + '.png';
    try {
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmp, '-frames:v', '1',
        ...(oversized ? ['-vf', 'scale=128:128:force_original_aspect_ratio=decrease'] : []), pngTmp]);
      const png = fs.readFileSync(pngTmp);
      fs.writeFileSync(dest, pngToIco(png, 0));
      return { converted: true, scaled: oversized, wrapped: 'ico' };
    } finally { fs.rmSync(tmp, { force: true }); fs.rmSync(pngTmp, { force: true }); }
  }
  try {
    // One frame out, scaled down if oversized, so the relay never proxies a poster-sized icon.
    const scale = oversized ? ['-vf', 'scale=256:256:force_original_aspect_ratio=decrease'] : [];
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmp, '-frames:v', '1', ...scale, dest]);
    return { converted: true, scaled: oversized };
  } finally { fs.rmSync(tmp, { force: true }); }
}

async function resolveOne(rec) {
  const wantFile = path.basename(rec.favicon);
  const wantExt = path.extname(wantFile).toLowerCase();
  const dest = path.join(ART_DIR, wantFile);
  const row = { id: rec.id, name: rec.name, file: wantFile, homepage: rec.homepage || null, via: null, written: false };

  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) { row.via = 'already-present'; row.written = 'skipped'; return row; }
  if (!rec.homepage) { row.error = 'no-homepage'; return row; }

  let html = '';
  try {
    const res = await fetchWithTimeout(rec.homepage);
    if (res.ok) html = (await res.text()).slice(0, 400000);
    row.homepage_status = res.status;
  } catch (e) { row.homepage_error = e.message; }

  const origin = originOf(rec.homepage);
  let cands = html ? candidatesFromHtml(html, rec.homepage) : [];
  if (origin) cands.push({ url: origin + '/favicon.ico', kind: 'root-favicon' });
  // Last resort: a public favicon lookup by host. The reference deployment used the same
  // service for the records its catalog labels "google-fallback", so this is not a new
  // dependency introduced here — and it still needs nothing from any particular machine.
  const host = originOf(rec.homepage) ? new URL(rec.homepage).hostname : null;
  if (host) cands.push({ url: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`, kind: 'google-s2' });
  // Prefer a candidate whose extension already matches the target.
  cands = cands.sort((a, b) => (extOf(b.url) === wantExt) - (extOf(a.url) === wantExt));

  const errors = [];
  for (const c of cands) {
    try {
      const { buf } = await download(c.url, wantExt);
      const srcExt = extOf(c.url) || (c.url.endsWith('.ico') ? '.ico' : '');
      if (DRY) { row.via = c.kind; row.src = c.url; row.written = 'dry'; return row; }
      const r = writeAt(buf, dest, srcExt, wantExt);
      row.via = c.kind; row.src = c.url; row.written = true; row.converted = r.converted; row.bytes = fs.statSync(dest).size;
      return row;
    } catch (e) { errors.push(`${c.kind}:${e.message}`); }
  }
  row.error = errors.length ? errors.slice(0, 3).join(' | ') : 'no-icon-declared';
  row.written = false;
  return row;
}

const results = [];
let cursor = 0;
async function worker() {
  while (cursor < targets.length) {
    const rec = targets[cursor++];
    results.push(await resolveOne(rec));
  }
}
await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker));

const by = (k) => results.filter((r) => r.written === k).length;
const errs = {};
for (const r of results.filter((x) => x.error)) errs[r.error.split(' |')[0]] = (errs[r.error.split(' |')[0]] || 0) + 1;
const viaCount = {};
for (const r of results.filter((x) => x.via)) viaCount[r.via] = (viaCount[r.via] || 0) + 1;

console.log(`targets=${results.length}  written=${by(true)}  skipped=${by('skipped')}  dry=${by('dry')}  failed=${results.filter((r) => r.written === false).length}`);
console.log(`via: ${JSON.stringify(viaCount)}`);
if (Object.keys(errs).length) console.log(`failure causes: ${JSON.stringify(errs)}`);
fs.writeFileSync(REPORT, JSON.stringify({ generated: new Date().toISOString(), catalog: CATALOG, art_dir: ART_DIR, results }, null, 1) + '\n');
console.log(`report: ${REPORT}`);
if (by(true)) console.log('Restart the relay to clear cached favicon misses before checking /favicon/:id.');
