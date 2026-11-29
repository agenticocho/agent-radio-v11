#!/usr/bin/env node
// tools/build-static.mjs — emit a self-contained Agent Radio that needs no runtime.
//
// The relay exists to proxy streams, favicons and metadata. It turns out only the last of
// those needs a process: measured against the authentic catalog, 30 of 32 sampled stations
// served audio to a plain GET with no custom headers, and a `file://` page in a real browser
// played https and plaintext http streams alike. So the rest can be baked in at build time.
//
// This writes a folder you unzip and double-click: index.html + art/ + a README. No Node, no
// terminal, no server, no install, no permissions. The catalog and the artwork map are inlined
// into the page; local artwork ships beside it; remote favicons load from their own origins.
//
// What it gives up, by design: live track metadata (ICY needs a process), relay-side stream
// retries and playlist resolution, and a station list that stays fresh — rebuild to refresh.
//
// The page is transformed by fixed substitutions and every one is asserted, so a future change
// to agent-radio-v11.2.html fails the build loudly instead of shipping a broken bundle.
//
// Usage:
//   node tools/build-static.mjs                 # → dist/
//   node tools/build-static.mjs --out /tmp/bundle
//   node tools/build-static.mjs --no-art        # skip copying artwork (small, ~1 MB)

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i];
  if (a === '--help' || a === '-h') {
    console.log('usage: node tools/build-static.mjs [--out DIR] [--no-art] [--zip]');
    process.exit(0);
  }
  if (!a.startsWith('--')) continue;
  const v = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : 'true';
  args.set(a.slice(2), v);
}

const OUT = path.resolve(ROOT, args.get('out') || 'dist');
const WITH_ART = !args.has('no-art');
const WITH_ZIP = args.has('zip');
const HTML_SRC = path.join(ROOT, 'app', 'agent-radio-v11.2.html');
const APP_DIR = path.join(ROOT, 'app');

// ── Catalog: ask the relay itself, so the payload is exactly what it would serve ──────────
// Requiring the module runs its loadCatalog() without starting a server (listen is guarded by
// require.main === module), which keeps this honest: no second copy of the derivation logic.
const relay = require(path.join(ROOT, 'app', 'agent-radio-relay-v11.2.js'));
const CATALOG = relay.CATALOG;
if (!Array.isArray(CATALOG) || !CATALOG.length) {
  console.error('no catalog loaded — build or install one first (see README: node tools/build-catalog.mjs --limit 1320)');
  process.exit(1);
}

const stations = CATALOG.map((s) => {
  const lo = relay.linkOutForStream(s && (s.stream_url || s.streamUrl));
  return lo ? { ...s, playback: 'link-out', linkOut: { service: lo.service, url: lo.url } } : s;
});

// ── Artwork: everything ships beside the page ────────────────────────────────────────────
// Remote favicons are downloaded here rather than linked, because a file:// page sends no
// Referer and the host's hotlink protection answers 403 — measured: 8 of 8 remote favicons on
// the first screen failed when left as URLs. Fetching goes through the relay's own
// fetchFaviconUpstream (UA + Referer = favicon origin), so the bytes match what it would proxy.
const EXT_BY_TYPE = { 'image/webp': '.webp', 'image/png': '.png', 'image/jpeg': '.jpg',
  'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico' };

const artMap = {};
const copied = [];          // {rel, src} local files to copy
const remote = [];          // {id, url} to download
const missingLocal = [];
for (const s of stations) {
  const fav = typeof s.favicon === 'string' ? s.favicon : null;
  if (!fav || fav === 'null') { artMap[s.id] = ''; continue; }
  if (/^https?:/i.test(fav)) { artMap[s.id] = ''; if (WITH_ART) remote.push({ id: s.id, url: fav }); continue; }
  const src = path.join(ROOT, 'app', fav);
  if (WITH_ART && fs.existsSync(src)) { artMap[s.id] = fav; copied.push({ rel: fav, src }); }
  else { artMap[s.id] = ''; missingLocal.push(fav); }
}

if (WITH_ART && remote.length) {
  process.stdout.write(`downloading ${remote.length} remote favicons… `);
  let done = 0; let failed = 0;
  const queue = [...remote];
  const worker = async () => {
    while (queue.length) {
      const { id, url } = queue.shift();
      try {
        const { body, ct } = await relay.fetchFaviconUpstream(url);
        if (!body || !body.length) throw new Error('empty');
        const ext = EXT_BY_TYPE[String(ct).split(';')[0].trim().toLowerCase()] || '.png';
        const rel = path.join('art', 'remote', id.replace(/[^a-z0-9._-]/gi, '_') + ext);
        artMap[id] = rel.split(path.sep).join('/');
        copied.push({ rel, buffer: body });
      } catch (e) { failed += 1; }
      done += 1;
      if (done % 50 === 0) process.stdout.write(`${done}… `);
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, remote.length) }, worker));
  console.log(`done (${done - failed} saved, ${failed} unavailable)`);
}

// ── Page transforms: each must match exactly once ────────────────────────────────────────
let html = fs.readFileSync(HTML_SRC, 'utf8');
import { SEAMS } from './static-seams.mjs';
import { ZipWriter } from './zip-writer.mjs';

const transforms = SEAMS.map(([label, from, to]) => [label, from, to]);

const applied = [];
for (const [label, from, to] of transforms) {
  const count = html.split(from).length - 1;
  if (count !== 1) {
    console.error(`BUILD FAILED — page seam moved: ${label}`);
    console.error(`  expected exactly 1 match, found ${count}`);
    console.error(`  pattern: ${from.slice(0, 120)}${from.length > 120 ? '…' : ''}`);
    console.error('  agent-radio-v11.2.html changed; update tools/build-static.mjs to match.');
    process.exit(1);
  }
  html = html.replace(from, to);
  applied.push(label);
}

// ── Inline the payload before anything else runs ──────────────────────────────────────────
const payload = JSON.stringify({ ok: true, stats: relay.CATALOG_STATS, stations });
const inline = `<script>/* static build ${new Date().toISOString()} — no relay, no runtime */\n`
  + `window.__AGENT_RADIO_CATALOG__=${payload.replace(/</g, '\\u003c')};\n`
  + `window.__AGENT_RADIO_ART__=${JSON.stringify(artMap).replace(/</g, '\\u003c')};\n</script>`;
if (!html.includes('<head>')) { console.error('BUILD FAILED — no <head> to inject into'); process.exit(1); }
html = html.replace('<head>', '<head>' + inline);

// ── Companion scripts: ship them, relative, and resolve the relay's aliases ──────────────
// The page asks for thirteen `/name.js` scripts. Under the relay those resolve two ways: most are
// files of the same name in app/, and three are ALIASED — the page asks for an unversioned name and
// the relay serves the versioned file (`app/agent-radio-relay-v11.2.js:1882`, `:1890`, `:1898`).
// A static copy has no relay, so both the absolute paths and the aliases have to be resolved here,
// or a double-clicked index.html 404s on all thirteen and nothing but the inline bootstrap runs.
const SCRIPT_ALIASES = {
  'agent-radio-llm-bridge.js': 'agent-radio-llm-bridge-v11.2.js',
  'agent-radio-narration-telemetry.js': 'agent-radio-narration-telemetry-v1.js',
  'agent-radio-narration-output-guard.js': 'agent-radio-narration-output-guard-v1.js',
};

const scriptsShipped = [];
const missingScripts = [];
html = html.replace(/<script([^>]*?)\ssrc="\/([^"]+\.js)"([^>]*)>/g, (match, before, name, after) => {
  const onDisk = SCRIPT_ALIASES[name] || name;
  const source = path.join(APP_DIR, onDisk);
  if (!fs.existsSync(source)) { missingScripts.push(name); return match; }
  scriptsShipped.push({ from: name, file: onDisk });
  copied.push({ rel: name, src: source });
  // relative, not absolute: from file:// `/x.js` resolves to file:///x.js
  return `<script${before} src="${name}"${after}>`;
});
if (missingScripts.length) {
  console.error(`BUILD FAILED — page asks for scripts that are not in app/: ${missingScripts.join(', ')}`);
  process.exit(1);
}

// ── Emit ─────────────────────────────────────────────────────────────────────────────────
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'index.html'), html);
for (const { rel, src, buffer } of copied) {
  const dest = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (buffer) fs.writeFileSync(dest, buffer);
  else fs.copyFileSync(src, dest);
}
fs.writeFileSync(path.join(OUT, 'README.txt'), [
  'Agent Radio — open index.html',
  '',
  'Double-click index.html. That is the whole installation.',
  '',
  'No runtime, no server, no terminal, no permissions. The station list and the artwork',
  `map are baked into the page (${stations.length} stations, built ${new Date().toISOString().slice(0, 10)}).`,
  '',
  'What works: browsing, search, the map, favourites, and playback of the stations whose',
  'own servers allow direct playback.',
  '',
  'What a static copy cannot do: live track titles (that needs a running helper), and any',
  'station that only works through a proxy. Those show a "could not start" message instead',
  'of playing — try another station.',
  '',
  'To refresh the station list, rebuild this folder on a machine with Node:',
  '  node tools/build-static.mjs',
  '',
].join('\n'));

// ── One-file handover: <out>.zip beside the folder ──────────────────────────────────────
let zipPath = null;
if (WITH_ZIP) {
  const zip = new ZipWriter();
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else zip.add(rel, fs.readFileSync(full));
    }
  };
  walk(OUT, '');
  zipPath = OUT.replace(/[\\/]$/, '') + '.zip';
  fs.writeFileSync(zipPath, zip.finish());
}

const bytes = (p) => (fs.existsSync(p) ? fs.statSync(p).size : 0);
const total = fs.readdirSync(OUT, { recursive: true })
  .map((f) => path.join(OUT, f))
  .filter((f) => fs.statSync(f).isFile())
  .reduce((n, f) => n + fs.statSync(f).size, 0);

console.log(`scripts=${scriptsShipped.length} (aliased: ${scriptsShipped.filter((x) => x.from !== x.file).length})`);
console.log(`stations=${stations.length}  art files=${copied.length}  art unavailable=${missingLocal.length + Object.entries(artMap).filter(([id, v]) => !v).length}`);
console.log(`art resolved for ${Object.values(artMap).filter(Boolean).length} of ${stations.length} stations`);
console.log(`transforms applied: ${applied.length}/${transforms.length}`);
console.log(`wrote ${path.relative(ROOT, OUT) || OUT}: index.html ${(bytes(path.join(OUT, 'index.html')) / 1048576).toFixed(2)} MB, total ${(total / 1048576).toFixed(2)} MB`);
if (zipPath) console.log(`one-file handover: ${path.relative(ROOT, zipPath) || zipPath} (${(bytes(zipPath) / 1048576).toFixed(2)} MB)`);
console.log(`open it with: file://${path.join(OUT, 'index.html')}`);
