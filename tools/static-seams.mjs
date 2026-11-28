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
    'audio.src=`${RELAY}/stream/${current.id}`;',
    "audio.src=current.streamUrl || ''; /* static build: no stream proxy */"],
  ['favicon: bundled art or the origin URL',
    'function favUrl(id){ return `${RELAY}/favicon/${encodeURIComponent(id)}`; }',
    "function favUrl(id){ return (window.__AGENT_RADIO_ART__||{})[id] || ''; } /* static build: no favicon proxy */"],
  ['metadata: first now-playing poll',
    'const r = await fetch(`${RELAY}/radio/now-playing?stationId=${encodeURIComponent(s.id)}&force=1`);',
    "const r = await Promise.reject(new Error('static build: no live metadata'));"],
  ['CSP: media may come from station origins, not just self',
    "media-src 'self' blob:;",
    "media-src 'self' blob: http: https:;"],
  ['CSP: artwork may come from station origins, not just self',
    "img-src 'self' data: https://server.arcgisonline.com",
    "img-src 'self' data: http: https: https://server.arcgisonline.com"],
  ['audio: drop the CORS-only attribute (it makes origins refuse the request)',
    '<audio id="audio" preload="none" crossorigin="anonymous"></audio>',
    '<audio id="audio" preload="none"></audio>'],
  ['analysis: skip Web Audio, which would silence a cross-origin stream',
    'sourceNode=audioCtx.createMediaElementSource(audio);',
    "throw new Error('static build: Web Audio cannot analyse cross-origin streams');"],
  ['metadata: repeated now-playing poll',
    'const r=await fetch(`${RELAY}/radio/now-playing?stationId=${encodeURIComponent(s.id)}`);',
    "const r=await Promise.reject(new Error('static build: no live metadata'));"],
];
