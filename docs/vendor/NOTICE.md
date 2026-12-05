# vendor/hls.min.js

hls.js 1.7.4 — https://github.com/video-dev/hls.js — Apache-2.0.

Vendored, not linked: the page's CSP allows scripts only from `'self'`, and a CDN would add a
second trust boundary to a file every listener loads.

One purpose: an `.m3u8` playlist cannot be handed to an `<audio>` element in Chromium — the
element asks for a media file and receives text, so it stalls with no error. Safari plays HLS
natively and is tried first; hls.js is the fallback for everyone else. Stations that publish
only HLS are otherwise dead entries.
