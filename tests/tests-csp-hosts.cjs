'use strict';
// CSP host guard: every station the catalogue carries over HLS must be fetchable by the page that
// plays it.
//
// Why this exists. The generated-app test checks that every absolute URL the page LITERALLY fetches
// is permitted by its own connect-src. It cannot see station URLs, because those arrive at runtime
// from /catalog.json — so a station added with an HLS host the policy does not admit fails silently:
// hls.js attaches a blob source, the element reports readyState 0, the UI shows the station as
// selected and playing, and every test stays green. That is exactly how five HLS stations (BBC
// Scotland, Radio Canada, JRRadio, two SBC) came to play nothing in the app while working on the
// hosted page, which admits a bare https:.
//
// Offline: reads the two files the page ships with.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

function cspOf(file) {
  const html = fs.readFileSync(path.join(root, file), 'utf8');
  const m = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
  assert.ok(m, `${file}: no Content-Security-Policy meta tag`);
  const directives = {};
  for (const part of m[1].split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) directives[name] = values;
  }
  return directives;
}

function stationsOf(file) {
  const html = fs.readFileSync(path.join(root, file), 'utf8');
  const m = html.match(/let STATIONS = (\[.*?\]);\n/s);
  return m ? JSON.parse(m[1]) : [];
}

function permitted(host, connectSrc) {
  for (const entry of connectSrc) {
    if (entry === 'https:' || entry === 'http:') return true;
    let u;
    try {
      u = new URL(entry);
    } catch {
      continue;
    }
    if (u.hostname === host) return true;
    if (u.hostname.startsWith('*.')) {
      // CSP wildcards match one or more labels, so *.example.com covers a.example.com
      const suffix = u.hostname.slice(1);
      if (host.endsWith(suffix) && host.length > suffix.length) return true;
    }
  }
  return false;
}

const app = cspOf('app/agent-radio-v11.2.html');
const connectSrc = app['connect-src'] || [];
assert.ok(connectSrc.length, 'app page has no connect-src');

// The app page ships an EMPTY STATIONS (the relay serves the catalogue at /catalog.json), so the
// payload to check lives in the source page that still carries it.
const stations = stationsOf('docs/index.html');

// HLS is the case that breaks: the playlist and its segments are fetched by hls.js over XHR, so
// connect-src governs them. A plain <audio src> is governed by media-src instead.
const hlsHosts = new Set();
for (const s of stations) {
  const url = s.streamUrl || '';
  if (!/\.m3u8/i.test(url)) continue;
  try {
    hlsHosts.add(new URL(url).hostname);
  } catch {
    /* not a URL; the catalogue check covers malformed rows */
  }
}

const blocked = [...hlsHosts].filter((h) => !permitted(h, connectSrc));
assert.deepEqual(
  blocked,
  [],
  'HLS hosts the page cannot fetch under its own CSP (hls.js will fail silently):\n' +
    blocked.map((h) => `  ${h}`).join('\n') +
    '\nAdd them to APP_CSP_LINE in tools/gen-app-from-docs.mjs, then regenerate.',
);

console.log(`PASS ${hlsHosts.size} HLS host(s) permitted by the app's connect-src${hlsHosts.size ? ': ' + [...hlsHosts].join(', ') : ''}`);
