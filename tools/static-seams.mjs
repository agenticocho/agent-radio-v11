// tools/static-seams.mjs — the page seams the static build rewrites.
//
// Kept as data in its own module so the builder and the contract test read the same list:
// the build refuses to run if a seam no longer matches exactly once, and
// tests/tests-static-build.cjs fails first if the shipped page has changed underneath it.
//
// Order matters only for readability; every entry is applied independently.

export const SEAMS = [
  ['boot: stop treating file:// as an error',
    "const isFile = location.protocol === 'file:';",
    "const isFile = false; /* static build: opening from file:// is the intended launch */"],
  ['boot: no relay to probe',
    "  let relayUp = false;\n  if (!isFile){\n    try{ const h = await fetch(`${RELAY}/health`, {cache:'no-store'}); relayUp = h.ok; }catch(e){ relayUp=false; }\n  }",
    "  let relayUp = true; /* static build: there is no relay to probe */"],
  ['catalog: serve the inlined payload',
    "    const r = await fetch(`${RELAY}/catalog.json`);\n    const j = await r.json();",
    "    const j = window.__AGENT_RADIO_CATALOG__; /* static build: catalog is inlined */"],
  ['stream: play the origin directly',
    'audio.src=`${RELAY}/stream/${current.id}?timeshift=1`;',
    "audio.src=current.streamUrl || ''; /* static build: no stream proxy */"],
  // Re-derived 2026-12-01, when the shipped page became the generated one. docs/ no longer
  // has a one-line relay favUrl: it has one function with a STATIC_FAVICONS branch, and the
  // generator (R3-artwork) pins that branch off, so the relay page still ends in
  // `return `${RELAY}/favicon/:id`` on every station — but the block around it is 20 lines,
  // so the seam has to be the whole block. The replacement is unchanged: the static copy
  // resolves artwork from the injected __AGENT_RADIO_ART__ map, which build-static.mjs writes.
  ['favicon: bundled art or the origin URL',
    "function favUrl(id){ /* STATIC BUILD: no relay to proxy through, so use the */\n  /* station's own favicon URL. <img> is not CORS-constrained, so the host's */\n  /* cooperation is not required; onerror still falls back to the monogram. */\n  if (typeof STATIC_FAVICONS !== 'undefined' && STATIC_FAVICONS){\n    const s = STATIONS.find(x => x.id === id);\n    if (!s || !s.favicon) return null;\n    // art/... entries are files bundled alongside the page; anything else is remote.\n    // Local paths need no scheme and are same-origin, so they always load.\n    if (s.favicon.indexOf('art/') === 0){\n      // The bundled copies were withheld from this repo under the album-art ruling, so\n      // art/... returns 404. art-origins.json carries the broadcaster's own URL for each\n      // of those stations: a URL is metadata, and the image is fetched from their host.\n      if (_artOrigins && _artOrigins[s.id]) return _artOrigins[s.id];\n      return null;   // no origin known: monogram directly, rather than requesting a 404\n    }\n    if (s.favicon.indexOf('https://') === 0) return s.favicon;\n    if (s.favicon.indexOf('http://') === 0) return null;  // mixed content: cannot load\n    return null;\n  }\n  return `${RELAY}/favicon/${encodeURIComponent(id)}`; }",
    "function favUrl(id){ return (window.__AGENT_RADIO_ART__||{})[id] || ''; } /* static build: no favicon proxy */"],
  ['metadata: first now-playing poll',
    'const r = await fetch(`${RELAY}/radio/now-playing?stationId=${encodeURIComponent(s.id)}&force=1`);',
    "const r = await Promise.reject(new Error('static build: no live metadata'));"],
  // The two CSP seams below are the only deliberate widening in this table, and they are
  // widened because the static build has no relay: every stream and every remote artwork URL
  // IS a third-party origin, so 'self'-only does not narrow the policy, it blocks all playback
  // and reports it as MEDIA_ERR_SRC_NOT_SUPPORTED — which is what a dead station looks like.
  // `http:` is load-bearing, not sloppy: 806 of the 1320 records in the shipped catalogue carry
  // a plaintext stream_url (jq, stream_url scheme count, 2026-11-28), so an https-only policy
  // would silently break the majority. The named trade is mixed-content exposure on the static
  // copy, which the relay would otherwise have normalised for the served page. Every widened
  // source must be there because a real record needs it; nothing wider than that.
  // tests/tests-static-build.cjs asserts both directions: the static copy widened, the served
  // page still 'self'-only.
  ['CSP: media may come from station origins, not just self',
    "media-src 'self' blob:;",
    "media-src 'self' blob: http: https:;"],
  ['CSP: artwork may come from station origins, not just self',
    "img-src 'self' data: https://server.arcgisonline.com",
    "img-src 'self' data: http: https: https://server.arcgisonline.com"],
  // Two entries removed 2026-12-01, with the reason written down rather than left as a
  // silent gap. Both described rewrites that docs/ has since made unconditional, so the
  // generated page arrives already in the static-safe form and there is nothing to replace:
  //
  //   'audio: drop the CORS-only attribute' — the <audio> element no longer carries
  //     crossorigin="anonymous" at all (docs/index.html:1904; the removal is explained in
  //     the markup comment above it). That attribute is what made station origins refuse the
  //     request, so its absence is the behaviour the seam used to produce.
  //   'analysis: skip Web Audio' — startEQ() no longer calls createMediaElementSource();
  //     it taps audio.captureStream() and falls back to the synthetic bars when the stream is
  //     cross-origin (docs/index.html:2919-2960). The rewrite existed to avoid silencing
  //     playback; the source now avoids it by construction.
  //
  // Re-adding either seam would have to put the defect back, not remove it, so
  // tests/tests-static-build.cjs now asserts both absences directly.
  ['metadata: repeated now-playing poll',
    'const r=await fetch(`${RELAY}/radio/now-playing?stationId=${encodeURIComponent(s.id)}`);',
    "const r=await Promise.reject(new Error('static build: no live metadata'));"],
];
