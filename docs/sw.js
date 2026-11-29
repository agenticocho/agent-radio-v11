/**
 * Agent Radio service worker.
 *
 * Goal: make the page installable and give it an offline shell, WITHOUT reintroducing
 * the stale-page trap. That trap cost an entire evening earlier: GitHub Pages sends
 * cache-control: max-age=600, a normal reload served HTML from one deploy and JSON from
 * another, and the page ran half-old code that produced none of its effects.
 *
 * So the strategy is deliberately asymmetric:
 *
 *   HTML / navigations   NETWORK FIRST, cache only as an offline fallback
 *   data (json)          NETWORK ONLY - never cached, always live
 *   art / icons          CACHE FIRST - immutable, and the bulk of the bytes
 *
 * The result: fresh code whenever there is a network, an offline shell when there is
 * not, and station artwork that does not re-download on every visit.
 */

const VERSION = 'agent-radio-v1';
const ART_CACHE = `${VERSION}-art`;
const SHELL_CACHE = `${VERSION}-shell`;

const SHELL = [
  '/agent-radio-v11/',
  '/agent-radio-v11/manifest.webmanifest',
  '/agent-radio-v11/icons/icon-192.png',
  '/agent-radio-v11/icons/icon-512.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      // addAll rejects the whole install if one URL fails; add individually instead
      .then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => null))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      const keep = new Set([ART_CACHE, SHELL_CACHE]);
      for (const key of await caches.keys()) {
        if (!keep.has(key)) await caches.delete(key);
      }
      await self.clients.claim();
    })()
  );
});

/** Artwork and icons never change, so serve them from cache and fill it in the background. */
async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const res = await fetch(request);
    if (res && (res.ok || res.type === 'opaque')) {
      const c = await caches.open(ART_CACHE);
      c.put(request, res.clone()).catch(() => null);
    }
    return res;
  } catch (e) {
    return cached || Response.error();
  }
}

/**
 * HTML goes to the network first, always. Only when the network fails does the cached
 * shell appear. This is the specific rule that prevents serving a half-updated page.
 */
async function networkFirst(request) {
  try {
    const res = await fetch(request, { cache: 'no-store' });
    if (res && res.ok) {
      const c = await caches.open(SHELL_CACHE);
      c.put(request, res.clone()).catch(() => null);
    }
    return res;
  } catch (e) {
    const cached = await caches.match(request);
    if (cached) return cached;
    throw e;
  }
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch { return; }

  // never touch other origins - audio streams must go straight to the station
  if (url.origin !== self.location.origin) return;

  const path = url.pathname;

  // data is never cached: a stale track or a stale station list is worse than no data
  if (path.endsWith('.json') || path.endsWith('.webmanifest')) return;

  // navigations and the HTML document: network first
  if (req.mode === 'navigate' || path.endsWith('/') || path.endsWith('.html')) {
    event.respondWith(networkFirst(req));
    return;
  }

  // artwork and icons
  if (/\.(png|jpe?g|webp|svg|gif|ico)$/i.test(path)) {
    event.respondWith(cacheFirst(req));
    return;
  }

  // the analysis and UI modules: network first so a deploy is picked up immediately,
  // with the cached copy only as an offline fallback
  if (path.endsWith('.js')) {
    event.respondWith(networkFirst(req));
    return;
  }
});
