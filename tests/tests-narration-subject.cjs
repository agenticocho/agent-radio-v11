'use strict';
// Narration subject contract.
//
// Two obligations, both measured against the live catalogue and the live relay:
//
// 1. A station that announces no track is still narrated — by its name. Half the
//    catalogue (15 of 30 sampled; 1,300 of 1,320 records declare no metadata
//    strategy at all) returns artist:null and title:null. The page used to return
//    early on !isIdentified and say nothing, which is indistinguishable from a
//    broken button.
//
// 2. A promo line or a URL in the ICY slot is not a track. The relay reports
//    {"artist":null,"title":"Tracklist: https://dancewave.online/","isMusic":true}
//    for Dance Wave! — isMusic:true describes the slot, not the content. Anything
//    downstream that trusts that flag will talk about a URL as a track.
//
// The subject module lives inline in the shipped page (the relay serves a fixed
// script whitelist, so a new module file would need a relay route and the relay
// is frozen). This test extracts the block between its markers from the page the
// browser actually loads, so it exercises the shipped bytes rather than a copy
// kept in the test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pagePath = path.join(__dirname, '..', 'app', 'agent-radio-v11.2.html');
const page = fs.readFileSync(pagePath, 'utf8');

const BEGIN = '/* ── narration subject v1 — begin';
const END = '/* ── narration subject v1 — end';
function block() {
  const start = page.indexOf(BEGIN);
  assert.ok(start >= 0, 'narration subject block is missing from the page');
  assert.equal(page.split(BEGIN).length - 1, 1, 'narration subject begin marker appears more than once');
  const stop = page.indexOf(END, start);
  assert.ok(stop > start, 'narration subject end marker is missing');
  assert.equal(page.split(END).length - 1, 1, 'narration subject end marker appears more than once');
  return page.slice(start, stop);
}

const sandbox = {};
new Function('window', block())(sandbox);
const N = sandbox.AgentRadioNarrationSubject;
assert.ok(N, 'window.AgentRadioNarrationSubject is not assigned by the page block');
assert.equal(N.schemaVersion, 1);

console.log('PASS subject module is present in the shipped page and assigns window.AgentRadioNarrationSubject');

// ── 1. The measured promo record is not a track ───────────────────────────────
const danceWave = { strategy: 'icy', artist: null, title: 'Tracklist: https://dancewave.online/', isMusic: true };
assert.equal(N.isPromoTitle('Tracklist: https://dancewave.online/'), true);
assert.equal(N.isIdentified(danceWave), false, 'a URL in the ICY slot classified as music must not be a track');
assert.equal(N.trackKey(danceWave), null, 'a promo title must never become a track key');
const waveSubject = N.subject(danceWave, { id: 'rb-hu-962cc6df-0601-11e8-ae97-52543be04c81', name: 'Dance Wave!' });
assert.equal(waveSubject.kind, 'station');
assert.equal(waveSubject.key, 'ST|rb-hu-962cc6df-0601-11e8-ae97-52543be04c81');
assert.equal(waveSubject.station, 'Dance Wave!');
assert.equal(waveSubject.artist, null);
assert.equal(waveSubject.track, null);
assert.equal(waveSubject.promoTitle, true);
console.log('PASS "Tracklist: https://…" with isMusic:true narrates as the station, never as a track');

// An artist and a URL are still not a track: the flag alone cannot license it.
assert.equal(N.isIdentified({ artist: 'Some Band', title: 'https://dancewave.online/', isMusic: true }), false);
assert.equal(N.trackKey({ artist: 'Some Band', title: 'www.dancewave.online', isMusic: true }), null);

// Other promo shapes the same parser emits, and the bare-host case.
for (const promo of ['Playlist: today', 'Listen live', 'Follow us on Facebook', 'Now playing: https://x.fm/live', 'dancewave.online', 'Advert']) {
  assert.equal(N.isPromoTitle(promo), true, `expected promo: ${promo}`);
}
console.log('PASS promo leads, bare hosts and URL-bearing titles are all classified as non-tracks');

// Placeholders in the artist slot, both measured in the same 30-station sample:
// rb-eg-b8305209 returns artist "ON AIR", title "Arab Mix FM"; rb-de-78012206
// returns artist "humana.com" against a German consumer-news headline — an ad
// block, not a track.
assert.equal(N.isIdentified({ artist: 'ON AIR', title: 'Arab Mix FM', isMusic: true }), false);
assert.equal(N.isIdentified({ artist: 'humana.com', title: 'Ein bisschen Verbraucherinformationen ...', isMusic: true }), false);
assert.equal(N.isPromoArtist('ON AIR'), true);
assert.equal(N.isPromoArtist('on-air'), true);
assert.equal(N.isPromoArtist('Nina Simone'), false);
assert.equal(N.isPromoArtist('The Airborne Toxic Event'), false, 'a real artist name beginning with "Air" must survive');
assert.equal(N.isIdentified({ artist: 'Air', title: 'La Femme d\'Argent', isMusic: true }), true, 'the band Air is still an artist');
console.log('PASS "ON AIR" and hostname artists are placeholders, not tracks');

// ── 2. Real titles survive the classifier ─────────────────────────────────────
for (const real of ['Bohemian Rhapsody', 'Listen', 'Listen to the Music', 'Now Playing Games', 'Symphony No. 5 in C minor, Op. 67', 'Tracklist of My Heart', 'Studio Line Dance', 'Commercial Avenue']) {
  assert.equal(N.isPromoTitle(real), false, `misclassified a real title as a promo: ${real}`);
}
// A bare "Website" (no artist, no title) is the station pointing at its site; a
// promo word only counts when it stands alone or leads a "Label: value" line.
assert.equal(N.isPromoTitle('Website'), true);
assert.equal(N.isPromoTitle('Tracklist of My Heart'), false);
assert.equal(N.isPromoTitle('Tracklist: https://dancewave.online/'), true);

const realTrack = { artist: 'Nina Simone', title: 'Sinnerman', isMusic: true };
assert.equal(N.isIdentified(realTrack), true);
const trackSubject = N.subject(realTrack, { id: 'st-1', name: 'Jazz FM' });
assert.equal(trackSubject.kind, 'track');
assert.equal(trackSubject.key, 'T|nina simone|sinnerman');
assert.equal(trackSubject.artist, 'Nina Simone');
assert.equal(trackSubject.track, 'Sinnerman');
assert.equal(trackSubject.promoTitle, false);
console.log('PASS an identified artist+title stays a track, with the same key shape as before');

// isMusic:false is still an explicit "not music" from the relay and is honoured.
assert.equal(N.isIdentified({ artist: 'A', title: 'B', isMusic: false }), false);
// Classical (composer/work) and program (show/title) identity keep working.
assert.equal(N.isIdentified({ composer: 'Bach', work: 'Goldberg Variations', isMusic: true }), true);
assert.equal(N.isIdentified({ show: 'Morning Edition', title: 'Hour 2', isMusic: true }), true);
console.log('PASS isMusic:false, composer/work and show/title identity are unchanged');

// ── 3. The page narrates the station when it has no track ─────────────────────
// Behaviour above proves the subject; these assert the page actually uses it on
// the narration path rather than keeping a second opinion.
assert.match(page, /const subject = narrationSubjectFor\(npSnapshot, current\);/);
assert.match(page, /const stationOnly = subject\.kind !== 'track';/);
assert.match(page, /Write ONE complete sentence, fifteen to twenty words long, describing the sound of the music this station plays right now/);
assert.match(page, /Never name the station and never name its country/);
// The station-name sentence is composed by the page, not asked of the model.
assert.match(page, /const stationName=String\(st\)\.replace\(/);
assert.match(page, /You're listening to \$\{stationName\}\. \$\{text\}/);
// Station facts come from the catalogue and claim nothing that is not there.
assert.match(page, /function stationFactsFor\(s\)/);
assert.match(page, /Station facts, true and complete \(use only these\): \$\{stationFactsFor\(current\)\}/);
// The auto-narrate gate no longer demands an identified track.
assert.doesNotMatch(page, /_speechOwner==='story'\) return;[\s\S]{0,300}if\(!TA\.isIdentified\(np\)\) return;/,
  'maybeAutoNarrate still returns early when no track is identified');
assert.match(page, /const key=narrationSubjectFor\(np, s\)\.key;/);
// The narration fact line never comes from the on-screen track text.
assert.match(page, /function narrationNowPlayingLine\(np, subject\)/);
assert.match(page, /const line = stationOnly \? '' : narrationNowPlayingLine\(npSnapshot, subject\);/);
// Identity is decided once: the taxonomy layer delegates to the subject module.
assert.match(page, /const trackKey = np => NS \? NS\.trackKey\(np\) :/);
assert.match(page, /const isIdentified = np => NS \? NS\.isIdentified\(np\) :/);
// ...and the now-playing line refuses a promo title or placeholder artist.
assert.match(page, /const promoTitle = TA\.isPromoTitle\(np\.title\) \|\| TA\.isPromoTitle\(np\.work\);/);
assert.match(page, /else if \(!promoTitle && !promoArtist && np\.artist&&np\.title\)/);
console.log('PASS the page narrates the station name when it has no track, and never sends a promo title as one');

console.log('ALL NARRATION SUBJECT TESTS PASSED');
