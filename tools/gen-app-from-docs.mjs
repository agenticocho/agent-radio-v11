#!/usr/bin/env node
// tools/gen-app-from-docs.mjs — generate the relay-served page from the source of truth.
//
// THE CONTRACT
//   docs/index.html  is the source of truth for the page.
//   app/agent-radio-v11.2.html  is an artefact: transform(docs/index.html), and nothing else.
//
//   The generator reads exactly one file and writes exactly one file. It never reads app/,
//   never reads the network, never reads the catalog, and never writes docs/. That is not a
//   style preference: the moment the output can depend on its own previous state, a
//   byte-equality test between the two proves only that they were equal, and the page
//   becomes a merge of two sources wearing a generator's name.
//
// TWO PUBLISHED COPIES, ONE SOURCE
//   docs/index.html is the standalone page: it inlines the catalogue, turns the static
//   switches on, and carries the Pages deployment's install/PWA affordances.
//   app/agent-radio-v11.2.html is served BY the relay at http://127.0.0.1:4211/. It holds no
//   catalogue of its own (the relay serves /catalog.json), and the relay is its own origin —
//   so the same source is emitted with the static switches off and the hosted-only pieces
//   removed. Every difference below is a rule in RULES, applied by exact match and asserted
//   to match exactly once; a page edit that moves a seam fails here instead of shipping.
//
// WHAT THIS FILE DELIBERATELY DOES NOT DO
//   It does not "keep" any line from the old app/ page. app-only behaviour is preserved in
//   this direction only where docs/ already carries the same code path (the relay branches
//   behind STATIC_FAVICONS / STATIC_STREAMS / probeLocalRelay), or where the behaviour was
//   moved into docs/ itself rather than copied from the output. Everything else that existed
//   only in app/ is deleted by this direction; the review that lands the baseline carries the
//   line-by-line ledger, because a keep-list would make the output a function of two inputs.
//
// PORTED INTO THE SOURCE — these used to be deleted by this direction, and no longer are
//   1. Narration subject v1 and station-only narration (v23): the inline
//      `window.AgentRadioNarrationSubject` module, its helpers (narrationSubjectFor /
//      narrationSubjectKey / narrationNowPlayingLine / stationFactsFor), the station-only
//      system prompt, the page-owned "You're listening to <station>." opener, the
//      promo-title/promo-artist gates in applyMetadataInner, the "Narration" row in the
//      inspector, and the auto-narrate gate that decides "track or only a station".
//      Landed in app/ on 2026-11-29 and never reached docs/. Ported into docs/index.html on
//      review, so the behaviour survives by being part of the source of truth and this
//      generator still needs no rule for it. A rule that copied the block across would make
//      app/ a merge of two inputs again and the byte-equality test would prove nothing.
//   2. NOT deleted: the hosted page's four data side-loads (geo.json, art-origins.json,
//      streams.json, now-playing.json) are kept as written, and under the relay they 404
//      into their own catch blocks. The relay's /catalog.json already carries resolvedLat,
//      streamUrl and favicon for every station, so the page degrades to the relay data.
//      Left in place deliberately: the day the relay serves those files, the page uses them.
//
// REVIEW STATE
//   The generated page IS the committed baseline — landed in 31f40f5, so `--check` now compares
//   bytes and fails on any drift rather than reporting a no-op. The pre-landing history is kept
//   below because it explains the rule table: the page replaced the relay-served copy with a
//   ~1,090-line newer revision and the CSP decision below, which was a review with an owner and
//   not a build step.
//
//   The no-op branch is still in the code on purpose. If the provenance line ever leaves the
//   page, --check says "carries no generator provenance line, so it is not a generated baseline"
//   and tests/tests-gen-app-from-docs.cjs asserts that exact sentence before reporting its own
//   NO-OP — so the failure mode is a loud statement of ignorance rather than a green run that
//   reads as protection it is not providing.
//
// CSP — RULE ZERO
//   app/ keeps its own policy. The two policies differ in both directions and neither is a
//   superset: docs/ widens connect-src and media-src with a bare `https:` and an http:18183
//   origin; app/ alone admits https://server.arcgisonline.com in img-src (the Leaflet
//   satellite tiles). Copying docs/'s policy into app/ would widen the shipped page — the
//   negative test in tests/tests-static-build.cjs rejects a bare scheme in the served page's
//   img-src — and would drop the arcgisonline source. So the generated page carries app/'s
//   policy as a literal, and the generator fails if docs/'s policy is not the recorded text:
//   a documentation-side CSP edit must be a decision here, not a silent pass-through.
//   The CSP reconcile is its own reviewed commit; it does not ride in on this generator.
//
// WHAT HAPPENED WHEN THE GENERATED PAGE BECAME THE BASELINE — both former blockers were
// resolved on 2026-12-01 and the suite was rehearsed with the generated page in place: 15/15
// pass. That rehearsal mattered, because on the PRE-baseline tree (app/ still the hand-maintained
// page) the same two suites failed by construction, and that red run was the expected reading,
// not a regression. The baseline landed in 31f40f5, so "pre-baseline" is now history and not a
// state this tree can be in. The two entries, for the record:
//   tests/tests-static-build.cjs       now passes on the generated page. Its seam table
//       (tools/static-seams.mjs) was re-derived: the favicon seam is the whole STATIC_FAVICONS
//       block docs/ now ships (same relay `${RELAY}/favicon/:id` result, 20 lines instead of a
//       one-liner), and the two seams docs/ made unconditional — the `crossorigin` attribute and
//       createMediaElementSource() — were removed from the table with the reason written in
//       place, then asserted as absences. Re-adding either seam would put the defect back.
//   tests/tests-station-triage.cjs     now passes on the generated page. Its sandbox evals the
//       card click handler, which calls prewarmAudio(); the harness now stubs prewarmAudio (and
//       supplies relayAvailable/_nowPlaying for cardEl) and asserts the prewarm happens.
//   The other thirteen suites pass against the generated bytes too, including
//   tests-narration-subject — the subject module is part of docs/, so it is emitted rather than
//   deleted — and tests-hosted-copy, which reads docs/ and only requires docs ≥ app in lines.
//
// USAGE
//   node tools/gen-app-from-docs.mjs                 # write app/agent-radio-v11.2.html
//   node tools/gen-app-from-docs.mjs --out /tmp/x.html
//   node tools/gen-app-from-docs.mjs --out -         # stdout
//   node tools/gen-app-from-docs.mjs --check         # compare against the committed baseline
//   node tools/gen-app-from-docs.mjs --list          # print the rule table
//
// No dependencies. Node 18+.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SOURCE_REL = 'docs/index.html';
const OUT_REL = 'app/agent-radio-v11.2.html';

// ── The two policies, verbatim ───────────────────────────────────────────────────────────
// APP_CSP_LINE is the shipped relay policy, carried as a literal because it is not derivable
// from docs/ (that is the point of rule zero). DOCS_CSP_LINE is what docs/ must still say:
// if docs/ changes it, generation stops and the change gets read as a decision.
//
// APP_CSP_LINE IS A SNAPSHOT WITH AN EXPIRY TEST, NOT A CONSTANT. It expires the moment the page
// gains an absolute fetch the directive does not admit: the fetch fails under CSP, the page's
// `catch(_){ return null; }` swallows it, and the feature degrades silently while every test stays
// green — because a test that asserts a literal only proves the literal is unchanged. The expiry
// test is "every absolute URL the page fetches is permitted by the page's own connect-src", in
// tests/tests-gen-app-from-docs.cjs. Adding a host here is legitimate only as the consequence of
// that check failing: it reverts a permission the page still needs (the SomaFM loss of 2026-12-06
// was this line missing both somafm hosts the page fetches on line 3900).
const APP_CSP_LINE = `<meta http-equiv="Content-Security-Policy" content="default-src 'self' data:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://somafm.com https://*.somafm.com https://as-hls-ww-live.akamaized.net https://rcavliveaudio.akamaized.net https://jrtv-live.ercdn.net https://streaming.fabrik.fm http://127.0.0.1:8081 http://127.0.0.1:8090 http://127.0.0.1:8091 http://127.0.0.1:19081 https://musicbrainz.org https://coverartarchive.org https://www.wikidata.org https://*.wikipedia.org https://archive.org https://*.archive.org; img-src 'self' data: https://server.arcgisonline.com https://upload.wikimedia.org https://coverartarchive.org https://archive.org https://*.archive.org; media-src 'self' blob:; object-src 'none'; frame-src 'none';">`;
const DOCS_CSP_LINE = `<meta http-equiv="Content-Security-Policy" content="default-src 'self' data:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' https: http://127.0.0.1:18183 http://localhost:18183 http://127.0.0.1:8081 http://127.0.0.1:8090 http://127.0.0.1:8091 http://127.0.0.1:19081 https://musicbrainz.org https://coverartarchive.org https://www.wikidata.org https://*.wikipedia.org https://archive.org https://*.archive.org; img-src 'self' data: https: https://upload.wikimedia.org https://coverartarchive.org https://archive.org https://*.archive.org; media-src 'self' blob: https: http://127.0.0.1:18183 http://localhost:18183; object-src 'none'; frame-src 'none';">`;

// ── R1's precondition: the dropped preload must be uniform where the relay is fixed ─────
// The relay catalogue has NO `metadata` object. app/agent-radio-stations-v11.2-projected.json
// carries `metadata_support` and `metadata_endpoint`; the relay derives a strategy from them
// (app/agent-radio-relay-v11.2.js, loadCatalog) and returns it from /radio/now-playing. It never
// attaches metadata to a catalogue record — so the page's own catalogue mapping synthesises
// {strategy:'icy', pollSeconds:20} for every record it builds.
//
// The two reads that consume the preload's copy are the same in both pages:
//     const src  = s._metaSource || (s.metadata && s.metadata.strategy === 'none' ? 'none' : 'catalog');
//     const secs = (s.metadata && s.metadata.pollSeconds) || 20;
// With the mapping's constants, `src` is always 'catalog' and `secs` always 20. So dropping the
// preload is behaviour-preserving ONLY while every record agrees with those constants.
// Measured on this source (2026-12-01): 1320 records · strategy icy ×1320 · pollSeconds 20 ×1320.
//
// If a record ever says 'none' — or carries a poll cadence other than 20 — the preload encodes a
// per-station fact the relay catalogue cannot express, and this refuses BY NAMING THE STATION
// rather than emitting a page that treats it differently from the page it was generated from.
export function precheckCatalogue(payloadJson) {
  let records;
  try {
    records = JSON.parse(payloadJson);
  } catch (e) {
    throw new Error(`CATALOGUE PRELOAD UNREADABLE — the STATIONS payload is not JSON: ${e.message}`);
  }
  if (!Array.isArray(records) || !records.length) {
    throw new Error('CATALOGUE PRELOAD EMPTY — expected the inline STATIONS array to hold records');
  }

  const strategies = new Map();
  const cadences = new Map();
  const divergent = [];
  for (const record of records) {
    const meta = record && record.metadata;
    const strategy = meta && typeof meta.strategy === 'string' ? meta.strategy : '(absent)';
    const cadence = meta && meta.pollSeconds ? meta.pollSeconds : 20;
    strategies.set(strategy, (strategies.get(strategy) || 0) + 1);
    cadences.set(cadence, (cadences.get(cadence) || 0) + 1);

    // The same two expressions the page evaluates, against the two constants the relay mapping
    // synthesises. Any difference is a fact the generated page would lose.
    const preloadSrc = meta && meta.strategy === 'none' ? 'none' : 'catalog';
    const relaySrc = 'catalog';           // metadata.strategy === 'icy' in the mapping, never 'none'
    const preloadSecs = (meta && meta.pollSeconds) || 20;
    const relaySecs = 20;
    if (preloadSrc !== relaySrc || preloadSecs !== relaySecs) {
      divergent.push(`${record && record.id ? record.id : '(no id)'} [strategy ${strategy}, pollSeconds ${preloadSecs}]`);
    }
  }

  if (divergent.length) {
    throw new Error(
      `CATALOGUE PRECHECK REFUSED — ${divergent.length} record(s) carry metadata the relay catalogue cannot express.\n` +
      '  The generated page synthesises {strategy:\'icy\', pollSeconds:20}; these records would silently\n' +
      '  play and poll differently from the page this was generated from:\n  ' +
      divergent.slice(0, 12).join('\n  ') +
      (divergent.length > 12 ? `\n  … and ${divergent.length - 12} more` : '') + '\n' +
      '  Either carry `metadata` through the relay catalogue (a relay change, not a transform) or\n' +
      '  stop generating app/ from this source until it is decided.',
    );
  }

  return {
    records: records.length,
    strategies: Object.fromEntries([...strategies.entries()].sort()),
    pollSeconds: Object.fromEntries([...cadences.entries()].sort()),
  };
}

// ── Rule table ───────────────────────────────────────────────────────────────────────────
// from → to, exact string match, applied in order, each expected to match exactly once.
const RULES = [
  {
    id: 'R0-csp',
    what: 'the shipped page keeps its own Content-Security-Policy',
    why: "the two policies differ in both directions and neither is a superset: docs/ widens connect-src and media-src with a bare https: and an http:18183 origin, while app/ alone admits https://server.arcgisonline.com for the Leaflet tiles. Rule zero: the CSP reconcile is its own reviewed commit.",
    from: DOCS_CSP_LINE,
    to: APP_CSP_LINE,
  },
  {
    id: 'R1-catalogue',
    what: 'the inlined catalogue becomes the relay bootstrap',
    why: "docs/ carries a 1,462,828-character STATIONS payload (97% of its byte count); the relay serves the same 1,320 ids from /catalog.json. A second copy baked into the relay page would be a stale duplicate of the payload tools/build-static.mjs already writes into dist/. The closing brace of probeLocalRelay above it carries two comments appended by an earlier mechanical transform; they describe the static build that the next line belonged to, so they go with it. Guarded: the payload is only droppable while its per-record metadata reads agree with what the relay mapping synthesises — see precheckCatalogue.",
    to: [
      '}   // end probeLocalRelay',
      '// Generated: the relay serves the catalogue at /catalog.json — no payload ships here.',
      'let STATIONS = [];',
    ].join('\n'),
    // The payload is one enormous line; match it structurally rather than by its full text.
    pattern: /^\}   \/\/ static build: play the station's own URL, no relay proxy  \/\/ static build: fetch station art directly, not via relay\nlet STATIONS = \[\{.*\}\];$/m,
    guard: (matched) => precheckCatalogue(matched.slice(matched.indexOf('['), matched.lastIndexOf(']') + 1)),
  },
  {
    id: 'R2-preloaded-open',
    what: 'remove the build-time payload branch',
    why: "the generated page has no build-time payload, so `_preloaded` can never be true; a dead branch that reports source:'static' would be a lie about where the stations came from. The relay path becomes the only path, so the comment that describes the removed branch goes with it.",
    from: [
      '  // STATIC BUILD (Agent Radio Pages, 2026-11-29):',
      '  // When a catalog is injected at build time, skip the relay FETCH but still FALL',
      '  // THROUGH to the render path below - an early return here loads the stations and',
      '  // then draws nothing, which is exactly the bug this comment replaces.',
      '  // The relay is still required for narration, analysis and live track metadata.',
      '  const _preloaded = Array.isArray(STATIONS) && STATIONS.length > 0;',
      '  if (_preloaded) {',
      "    document.dispatchEvent(new CustomEvent('agent-radio:catalog-ready',",
      "      {detail:{count:STATIONS.length, source:'static'}}));",
      '  } else {',
    ].join('\n'),
    to: [
      '  // Generated: this page carries no build-time payload, so the relay is the only source',
      '  // of stations. docs/ keeps the static branch because the Pages copy inlines a catalogue;',
      '  // here the relay path below is the only path.',
    ].join('\n'),
  },
  {
    id: 'R2-preloaded-close',
    what: 'close the removed branch',
    why: 'the wrapper R2-preloaded-open opened must go with it, or the page has a stray brace.',
    from: '  }  // end !_preloaded relay path',
    to: '  // end relay catalogue load',
  },
  {
    id: 'R3-artwork',
    what: 'artwork comes from the relay’s /favicon/:id proxy',
    why: "the hosted page must fetch broadcaster icons directly (no relay to proxy through); the relay page must not. docs/ already implements both paths behind this constant — the relay build turns the static path off rather than adding a second implementation.",
    from: 'const STATIC_FAVICONS = true;',
    to: 'const STATIC_FAVICONS = false;   // generated: the relay proxies artwork at /favicon/:id',
  },
  {
    id: 'R4-playback',
    what: 'playback goes through the relay’s /stream/:id proxy',
    why: "the same switch: a relay page can play any scheme through the proxy, so the https-only static path (which refuses 806 plaintext stations by design) must not be selected.",
    from: 'const STATIC_STREAMS = true;',
    to: 'const STATIC_STREAMS = false;    // generated: the relay proxies playback at /stream/:id',
  },
  {
    id: 'R5-relay-origin',
    what: 'the relay this page talks to is the origin that served it',
    why: "docs/ pins 18183, the port the hosted page expects a reference relay to hold. This page is served by the relay itself, at whatever port it was started on (4211 by default), so a pinned port would be a guess that is wrong half the time.",
    from: "const LOCAL_RELAY = 'http://127.0.0.1:18183';",
    to: 'const LOCAL_RELAY = RELAY;   // generated: the relay that served this page is the relay',
  },
  {
    id: 'R6-relay-optin',
    what: 'no opt-in gate in front of the relay health check',
    why: "the gate exists because a cross-origin http://127.0.0.1 request from an https page triggers the browser's local-network permission prompt. A same-origin health check to the server that just served this document prompts nothing and needs no consent.",
    from: '  if(!relayOptIn()){ relayAvailable = false; return false; }   // never prompt uninvited',
    to: '  // Generated: this page was served by the relay, so the relay is our own origin — there is\n  // no cross-origin prompt to respect and nothing to opt into.',
  },
  {
    id: 'R7-pwa-head',
    what: 'drop the hosted deployment’s install/PWA head block',
    why: "these six tags point at /agent-radio-v11/…, the GitHub Pages project prefix. The relay serves no manifest, no icons/ and no service worker (routes: /, /catalog.json, /stream/:id, /favicon/:id, /health, /radio/*, and a fixed JS/CSS map), so on this page they are references to 404s and an install affordance that cannot complete.",
    from: [
      '  <!-- installable: on iOS this becomes a home-screen app, and the OS media card is',
      '       already wired via the Media Session API -->',
      '  <link rel="manifest" href="/agent-radio-v11/manifest.webmanifest">',
      '  <meta name="theme-color" content="#0b0f14">',
      '  <meta name="apple-mobile-web-app-capable" content="yes">',
      '  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
      '  <meta name="apple-mobile-web-app-title" content="Agent Radio">',
      '  <link rel="apple-touch-icon" href="/agent-radio-v11/icons/icon-192.png">',
    ].join('\n'),
    to: '',
  },
  {
    id: 'R8-service-worker',
    what: 'drop the hosted deployment’s service-worker registration',
    why: "it registers /agent-radio-v11/sw.js under scope /agent-radio-v11/, which the relay does not serve. On the relay page the registration would 404 on every load, and a service worker caching a local page is a stale-page trap the relay (Cache-Control: no-store) deliberately avoids.",
    from: [
      '// Service worker: offline shell + cached artwork. Deliberately network-first for HTML so',
      '// it can never serve a half-updated page - that trap cost an evening once already.',
      "if('serviceWorker' in navigator){",
      "  window.addEventListener('load', () => {",
      "    navigator.serviceWorker.register('/agent-radio-v11/sw.js', {scope:'/agent-radio-v11/'})",
      '      .catch(() => { /* offline shell is a bonus, never a requirement */ });',
      '  });',
      '}',
    ].join('\n'),
    to: '',
  },
];

const MARKER_PREFIX = '<!-- generated by tools/gen-app-from-docs.mjs from docs/index.html';

// ── Transform ────────────────────────────────────────────────────────────────────────────
export function transform(source) {
  const digest = createHash('sha256').update(source).digest('hex');
  let html = source;
  const applied = [];
  let catalogue = null;

  for (const rule of RULES) {
    const matched = rule.pattern ? (html.match(rule.pattern) || [])[0] : null;
    const hits = rule.pattern
      ? (html.match(new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : rule.pattern.flags + 'g')) || []).length
      : html.split(rule.from).length - 1;
    if (hits !== 1) {
      const shown = rule.pattern ? String(rule.pattern) : rule.from;
      throw new Error(
        `RULE FAILED — ${rule.id} (${rule.what}): expected exactly 1 match, found ${hits}\n` +
        `  pattern: ${JSON.stringify(shown).slice(0, 300)}\n` +
        '  docs/index.html changed under the generator; read the seam and decide, do not patch the output.',
      );
    }
    // A guard runs on the matched text before anything is replaced: dropping a thing is only
    // safe while the thing still holds what the rest of the page assumes it holds.
    if (rule.guard) catalogue = rule.guard(matched);
    html = rule.pattern ? html.replace(rule.pattern, rule.to) : html.replace(rule.from, rule.to);
    applied.push(rule.id);
  }

  // Provenance line, after the doctype (a comment before <!doctype html> is legal but this
  // keeps the document's first token what every parser expects).
  const marker = `${MARKER_PREFIX} — sha256 ${digest}; regenerate, do not edit -->`;
  const doctype = '<!doctype html>\n';
  if (!html.startsWith(doctype)) throw new Error('SOURCE CHANGED — docs/index.html no longer starts with the doctype line');
  html = doctype + marker + '\n' + html.slice(doctype.length);

  return { html, applied, sourceDigest: digest, catalogue };
}

// ── Invariants: what the emitted page must and must not contain ─────────────────────────
// Kept as a pure function of the html so a test can point it at a fixture and watch it fail.
export function violations(html) {
  const found = [];
  const note = (why) => found.push(why);

  // Rule zero: exactly one CSP, and it is the shipped policy.
  const cspTags = html.match(/<meta http-equiv="Content-Security-Policy"[^>]*>/g) || [];
  if (cspTags.length !== 1) note(`expected exactly one CSP meta, found ${cspTags.length}`);
  else if (cspTags[0] !== APP_CSP_LINE) note('the CSP is not the shipped policy (rule zero)');
  const policy = (cspTags[0] || '').replace(/^.*content="/, '').replace(/"$/, '');
  for (const directive of ['connect-src', 'img-src', 'media-src']) {
    const value = (policy.match(new RegExp(`${directive}([^;]*);`)) || [, ''])[1];
    if (/(?:^|\s)https?:(?=\s|$)/.test(value)) note(`${directive} admits a bare scheme (${value.trim()}) — widening belongs in docs/, not here`);
  }
  if (!/img-src[^;]*https:\/\/server\.arcgisonline\.com/.test(policy)) note('img-src lost https://server.arcgisonline.com (Leaflet satellite tiles)');

  // The catalogue: no payload, and the relay bootstrap present.
  if (!/^let STATIONS = \[\];$/m.test(html)) note('STATIONS is not the empty relay bootstrap');
  if (html.includes('MANGORADIO')) note('the inlined catalogue payload is still in the page');
  if (Buffer.byteLength(html) > 700_000) note(`page is ${Buffer.byteLength(html)} bytes — larger than any relay page should be`);
  if (!/fetch\(`\$\{RELAY\}\/catalog\.json`\)/.test(html)) note('the relay catalogue bootstrap is missing');

  // The removed hosted-only machinery.
  if (html.includes('_preloaded')) note('the build-time payload branch survived');
  if (html.includes('/agent-radio-v11/')) note('a GitHub Pages deployment path survived');
  if (html.includes('serviceWorker.register')) note('the hosted service-worker registration survived');

  // The switches the relay build needs.
  if (!/^const STATIC_FAVICONS = false;/m.test(html)) note('STATIC_FAVICONS is not off (artwork would bypass the relay)');
  if (!/^const STATIC_STREAMS = false;/m.test(html)) note('STATIC_STREAMS is not off (playback would bypass the relay)');
  if (!/^const LOCAL_RELAY = RELAY;/m.test(html)) note('LOCAL_RELAY is not this origin');

  // The CORS attribute that makes origins refuse the request.
  if (/<audio[^>]*crossorigin=/.test(html)) note('the audio element still requests CORS');

  return found;
}

export { RULES, APP_CSP_LINE, DOCS_CSP_LINE, MARKER_PREFIX, SOURCE_REL, OUT_REL };

// ── CLI ──────────────────────────────────────────────────────────────────────────────────
// Compare REAL paths, not strings. On macOS /tmp and /var are symlinks, so a caller that invokes
// the generator by the path it was handed sees '/tmp/x.mjs' against '/private/tmp/x.mjs' here, the
// guard says "not the main module", and the whole CLI body is skipped — exiting 0 having written
// nothing. That is why `tests-gen-app-from-docs.cjs` died on a missing file instead of an error:
// its bare fixture lives under mktemp, which on macOS resolves through those symlinks.
const realOrSelf = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const isMain = process.argv[1]
  && realOrSelf(process.argv[1]) === realOrSelf(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const out = { out: null, check: false, list: false, quiet: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h' || a === '--help') out.help = true;
    else if (a === '--check') out.check = true;
    else if (a === '--list') out.list = true;
    else if (a === '--quiet') out.quiet = true;
    else if (a === '--out') out.out = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

function firstDifference(a, b) {
  const al = a.split('\n'); const bl = b.split('\n');
  for (let i = 0; i < Math.max(al.length, bl.length); i += 1) {
    if (al[i] !== bl[i]) {
      return `line ${i + 1}:\n  baseline:  ${JSON.stringify((al[i] ?? '<absent>').slice(0, 160))}\n  generated: ${JSON.stringify((bl[i] ?? '<absent>').slice(0, 160))}`;
    }
  }
  return '(no differing line found — lengths differ)';
}

if (isMain) {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }

  if (args.help) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 12).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(0);
  }

  if (args.list) {
    for (const rule of RULES) {
      console.log(`${rule.id}\n  what: ${rule.what}\n  why:  ${rule.why}\n`);
    }
    process.exit(0);
  }

  const source = fs.readFileSync(path.join(ROOT, SOURCE_REL), 'utf8');
  let result;
  try { result = transform(source); } catch (e) { console.error(e.message); process.exit(1); }

  const problems = violations(result.html);
  if (problems.length) {
    console.error('INVARIANTS FAILED:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }

  const target = args.out ? path.resolve(args.out) : path.join(ROOT, OUT_REL);
  const summary = result.catalogue
    ? `${result.catalogue.records} records · strategy ${Object.entries(result.catalogue.strategies).map(([k, v]) => `${k} ×${v}`).join(', ')} · pollSeconds ${Object.entries(result.catalogue.pollSeconds).map(([k, v]) => `${k} ×${v}`).join(', ')} — uniform, so the relay mapping's fixed icy/20 agrees with every record`
    : 'no catalogue guard ran';

  if (args.check) {
    const baselinePath = target === '-' ? path.join(ROOT, OUT_REL) : target;
    const rel = path.relative(ROOT, baselinePath) || baselinePath;
    console.log(`catalogue precheck: ${summary}`);
    if (!fs.existsSync(baselinePath)) {
      console.log(`${rel}: NO BASELINE — nothing to compare against yet; this check is a no-op.`);
      process.exit(0);
    }
    const baseline = fs.readFileSync(baselinePath, 'utf8');
    if (!baseline.includes(MARKER_PREFIX)) {
      console.log(`${rel}: the committed page carries no generator provenance line, so it is not a generated baseline.`);
      console.log('   Equality cannot be checked against it — this run is a NO-OP by design, and says so rather than passing quietly.');
      console.log(`   Generated now: ${Buffer.byteLength(result.html)} bytes from ${SOURCE_REL} sha256 ${result.sourceDigest.slice(0, 16)}…`);
      console.log(`   Committed now: ${Buffer.byteLength(baseline)} bytes.`);
      process.exit(0);
    }
    if (baseline === result.html) {
      console.log(`${rel}: OK — byte-identical to transform(${SOURCE_REL}) [${result.applied.length} rules, sha256 ${result.sourceDigest.slice(0, 16)}…]`);
      process.exit(0);
    }
    console.error(`${rel}: DRIFT — the committed page is not transform(${SOURCE_REL}).`);
    console.error('  ' + firstDifference(baseline, result.html));
    console.error('  Regenerate with: node tools/gen-app-from-docs.mjs');
    process.exit(1);
  }

  if (args.out === '-') {
    process.stdout.write(result.html);
    process.exit(0);
  }

  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, result.html);
  if (!args.quiet) {
    console.log(`wrote ${path.relative(ROOT, target) || target}: ${Buffer.byteLength(result.html)} bytes`);
    console.log(`  source ${SOURCE_REL} sha256 ${result.sourceDigest}`);
    console.log(`  catalogue: ${summary}`);
    console.log(`  rules applied: ${result.applied.length} (${result.applied.join(', ')})`);
  }
}
