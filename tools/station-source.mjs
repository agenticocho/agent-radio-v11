/**
 * Per-station source quirks.
 *
 * SomaFM permit-lists User-Agents by EXACT match and answers 403 to anything it does not
 * recognise as a media client. Measured here: our own informative UA gets 403, while
 * `VLC/3.0.20 LibVLC/3.0.20` gets 206. The relay has carried this since v11.2 (see the
 * STREAM_UA note in agent-radio-relay-v11.2.js); the hosted tooling did not, which cost
 * all 13 SomaFM stations their metadata AND got them wrongly marked "offline" by the
 * stream probe.
 *
 * SomaFM also publishes a per-channel song API, which is a better source than ICY for
 * them: it returns artist, title and album directly.
 */

export const SOMAFM_UA = 'VLC/3.0.20 LibVLC/3.0.20';

export function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

export function isSomaFm(url) {
  return /(^|\.)somafm\.com$/.test(hostOf(url));
}

/** https://ice5.somafm.com/groovesalad-128-mp3 -> groovesalad */
export function somafmChannel(url) {
  let path;
  try { path = new URL(url).pathname; } catch { return null; }
  const m = /^\/([a-z0-9]+?)-\d+-(?:mp3|aac|aacp|ogg|mp4)/i.exec(path)
         || /^\/([a-z0-9]+?)-/i.exec(path);
  return m ? m[1].toLowerCase() : null;
}

/** The UA to send for a given stream URL. */
export function uaFor(url, fallback) {
  return isSomaFm(url) ? SOMAFM_UA : fallback;
}

/**
 * Current track from SomaFM's own API. Returns { artist, title, album, source } on
 * success or { error } - never throws, so a station that cannot answer just stays as it
 * was rather than failing the run.
 */
export async function somafmTrack(url) {
  const ch = somafmChannel(url);
  if (!ch) return { error: 'no somafm channel' };
  try {
    const res = await fetch(`https://somafm.com/songs/${ch}.json`, {
      headers: { 'User-Agent': SOMAFM_UA, 'Accept': 'application/json' },
    });
    if (!res.ok) return { error: `somafm api ${res.status}` };
    const j = await res.json();
    const s = j && Array.isArray(j.songs) ? j.songs[0] : null;
    if (!s) return { error: 'somafm no song' };
    return {
      artist: s.artist || null,
      title: s.title || null,
      album: s.album || null,
      source: 'somafm-api',
    };
  } catch (e) {
    return { error: String((e && e.message) || e).slice(0, 50) };
  }
}
