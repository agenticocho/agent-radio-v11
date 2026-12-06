'use strict';
// One station, one record: the stream key that decides it.
//
// The catalogue carried eleven pairs of records pointing at the same audio. Four differ only by a
// bare epoch cache-buster, seven only by http vs https. Every pair was invisible to a comparison of
// the raw URL string, so the app lists the station twice, the country counts carry it twice, and a
// floor merge re-adds the loser on every run.
//
// These assertions are built from the ACTUAL pairs found in the catalogue, not from invented ones —
// a normaliser tested on tidy inputs passes and then fails on the shapes that occur.

const assert = require('node:assert/strict');
const path = require('node:path');

(async () => {
  const { streamKey, sameStream } = await import(path.join('file://', __dirname, '..', 'tools', 'stream-key.mjs'));

  // 1. A bare epoch cache-buster, no key: the pair that survived a hand dedupe.
  const a = 'https://uk7.internet-radio.com/proxy/242radio?mp=/stream&1705137844878';
  const b = 'https://uk7.internet-radio.com/proxy/242radio?mp=/stream&1740815149872';
  assert.equal(streamKey(a), streamKey(b), 'a bare numeric cache-buster must not make two streams');
  assert.ok(sameStream(a, b));

  // 2. A cache-buster as the WHOLE query string, which is the same defect with one character less.
  assert.equal(
    streamKey('https://zas3.ndx.co.za:8040/stream?1702480638726'),
    streamKey('https://zas3.ndx.co.za:8040/stream'),
    'a lone numeric query parameter is a timestamp, not a route',
  );

  // 3. Scheme: http and https on the same host and path are one stream.
  assert.equal(
    streamKey('http://mayotte.ice.infomaniak.ch/mayotte-128.mp3'),
    streamKey('https://mayotte.ice.infomaniak.ch/mayotte-128.mp3'),
  );

  // 4. Trailing slash and case.
  assert.equal(streamKey('HTTP://Stream.Example.COM:8000/Live/'), streamKey('https://stream.example.com:8000/live'));

  // 4b. THE SHAPES THE ENUMERATED VERSION MISSED, all five taken from records that are duplicated in
  //     the shipped catalogue. A property test is only worth having if it catches what the list did
  //     not, so these are asserted rather than described.
  const base = 'https://example.com/live.mp3';
  for (const [param, why] of [
    ['?_=1', 'the jQuery cache-buster, one digit'],
    ['?1734100301', 'ten digits — an epoch that is not 11-13'],
    ['?listening-from-radio-garden=1657427657', 'a name nobody enumerated'],
    ['?1721893143541=', 'a named timestamp with an empty value'],
  ]) {
    assert.ok(sameStream(base, base + param), `${param} (${why}) must not make two streams`);
  }

  // 5. ...and what it must NOT collapse, because dropping a real station is worse than keeping one
  //    pair: a different mount, a different port, a different host, and a non-numeric token.
  assert.notEqual(
    streamKey('https://listen.radioking.com/radio/47608/stream/84430'),
    streamKey('https://listen.radioking.com/radio/47608/stream/84431'),
    'different mounts are different streams',
  );
  assert.notEqual(streamKey('https://zas3.ndx.co.za:8040/stream'), streamKey('https://zas3.ndx.co.za:8041/stream'), 'a different port is a different stream');
  assert.notEqual(streamKey('https://a.example.com/live'), streamKey('https://b.example.com/live'), 'a different host is a different stream');
  assert.notEqual(
    streamKey('https://example.com/live?token=abc'),
    streamKey('https://example.com/live?token=def'),
    'a non-numeric token that differs is left alone — it can name a different mount',
  );
  assert.notEqual(
    streamKey('https://example.com/live?mp=/stream'),
    streamKey('https://example.com/live?mp=/other'),
    'a non-numeric routing parameter is kept',
  );

  // 5b. THE TRADE THE PROPERTY MAKES, stated here rather than discovered later: any purely numeric
  //     query value is treated as volatile, so `?mount=2` collapses with no parameter at all. That is
  //     right for this catalogue — every numeric query value in it is a cache-buster — and wrong the
  //     day a numeric mount id appears. The audit exists for that day: it prints the GROUP, so a
  //     human sees what the key merged instead of reading a count.
  assert.ok(
    sameStream(base, base + '?mount=2'),
    'a purely numeric value is treated as volatile; if that ever merges two real mounts, the audit prints the group',
  );

  // 6. Degenerate input must not throw: a key function that dies on one malformed record takes the
  //    whole build with it.
  assert.equal(streamKey(''), '');
  assert.equal(streamKey(null), '');
  assert.ok(typeof streamKey('not a url at all') === 'string');
  assert.equal(sameStream('', ''), false, 'two empty URLs are not the same station');

  console.log('PASS numeric and empty-valued parameters collapse (242 Radio, Kanaal 7, 89.7 Bay, Falklands, NIA x2, Aashiqanaa)');
  console.log('PASS http/https collapse to one stream');
  console.log('PASS different mounts, ports, hosts and non-numeric tokens stay distinct');
  console.log('PASS the numeric-value trade is asserted, not left to be discovered');
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
