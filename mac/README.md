# Agent Radio on a Mac

**The version that plays everything.** Same player as the website, plus a small server on your own
Mac that handles the stations a web page is not allowed to touch — and the spoken-intro half.

![The Agent Radio window: a station list on the left, the chosen station in the middle, what is
playing on the right, and the player along the bottom.](../assets/screenshot.png)

The reference deployment is a MacBook. This is what it runs, and why.

This is the **run it** half of three products, not a better version of the others:

```
TRY IT   the hosted page   docs/ — a plain website, no Node, no server, no permissions
RUN IT   the Mac app       ./run.sh — a local server that serves, proxies and refreshes
SERVICE  the Linux units   linux/ — the same server as a systemd user service
```

A machine that opens a website needs no server. A machine that must stay current needs one. Neither
is a fallback for the other.

## What you need

**Node 18 or newer** — type `node --version` to check — and internet access on the first run.
`ffmpeg` is optional and only improves artwork coverage by about 4%. There are no npm dependencies
and nothing is installed outside this folder and your own home directory.

## Start it

```sh
./run.sh
```

That checks Node, builds the station catalog if this is a fresh download (about two seconds), starts
the relay and opens `http://127.0.0.1:4211/`. Leave the window open while you listen; Ctrl-C stops
it.

```sh
./run.sh --install-desktop     # add "Agent Radio" to the app menu / desktop launcher
./run.sh --stations 300        # smaller catalog (default 1406)
./run.sh --rebuild             # rebuild the catalog even if one exists
./run.sh --help
```

By hand, those are the same two steps:

```sh
node tools/build-catalog.mjs --limit 1406     # station list → app/agent-radio-stations.json
node app/agent-radio-relay-v11.2.js           # serves http://127.0.0.1:4211/
```

## What you can do

The player is the same one described in the [main README](../README.md#what-you-can-do): 1,406
stations across 27 genres and 115 countries, including **97 single-artist Exclusive stations** and
four **Scanners** families (police and fire dispatch, weather radio, aviation, amateur repeaters).

Two features exist only here, because they need the server:

**Every station, not just the easy ones.** With the relay running, the 821 stations that stream over
plain `http` play too — they cannot on the hosted page — along with the stations that refuse to talk
to a browser or publish their artwork and track data awkwardly.

**The spoken and written half.** A voice that introduces the station (**A⁺**), a written note about
the current track, a box to ask about it, dictation, and a recap of your session. There are **four
voices** — Emily, Paul, Sophie and Steven — and **four personas** that change how they speak: Classic
FM announcer, Late-night lo-fi host, Hype MC, and Shock Jock (unfiltered), plus **No DJ** to switch it
off. Both pickers are at the top of the page. All of it runs on a model on your own machine; see
[Spoken DJ intros](../README.md#spoken-dj-intros-optional) in the main README for the one-time 6 GB
install.

**Four ways to read the music.** The analysis overlays — Vocabulary, Mathematics, Emotional, Motion —
work here and on the hosted page, because they are computed in the browser from the audio. See
[Four ways to read the music](../README.md#four-ways-to-read-the-music) for what each one shows.

Everything works without that extra model: the station list, playback, favourites, the map, track
titles, artwork, the four analysis views, the sleep timer and the recording button.

**Two stations at once** works here in full: **⧉** sends a station to the overlay and **⤓** ducks the
main player under it whenever the overlay carries real traffic. On the hosted page the same buttons
exist but ducking needs the relay, which is exactly what this is.

## What the relay actually does

It is a small program running on your own Mac that does jobs a web page is not allowed to do.

**It fetches streams the page is forbidden to touch.** The page is served securely (`https`). A
secure page may not play a station that streams over plain `http`. Those stations are a large
minority of the catalog. The relay runs on your machine, so *it* can fetch those streams and hand the
audio to the page.

**It introduces itself as a media player.** Some stations refuse to talk to anything that does not
announce itself as VLC or iTunes. A web page cannot choose how it introduces itself — the browser
decides and blocks tampering. The relay can, so those stations work.

**It fetches awkward pictures and data.** Station logos on dead or insecure servers, track info from
stations that do not broadcast it — same problem, same fix.

**It is not a server for other people.** It listens on `127.0.0.1` only. Nobody else can reach it,
and **it does not work on a phone**: `127.0.0.1` means *the device the page is running on*, so on a
mobile browser the address is the phone, where no relay is running. The relay makes the Mac better;
it cannot make anyone else's device better.

Switching the relay off costs the plain-`http` stations and the fussy ones. Everything else — the
station list, track titles, artwork, favourites — survives without it.

## Binding and ports

The relay pins its host to `127.0.0.1` in source, so the loopback address is the authorization
boundary: there is nothing to firewall off and nothing to configure. The source default port is
**4211**; the reference deployment runs on **18183** because that is what the launcher sets. If a
page and a relay disagree about the port, the page reports no relay rather than a broken one.

`AGENT_RADIO_PORT=8080` moves it. `AGENT_RADIO_NO_OPEN=1` stops the browser launch.

## What a fresh clone does not have

Neither of these is a broken install; both say so rather than showing an empty screen.

- **The catalog.** It is third-party station data that ages, so it is not committed. The relay serves
  the page with a banner naming the command that builds one.
- **Artwork.** Station favicons and artist photos are not admitted to this repository. Each affected
  station gets a generated initial-and-hue tile, returned as HTTP 200 with
  `X-Agent-Radio-Fallback: local-art-missing` — which means the page cannot distinguish generated art
  from real art. Measure coverage from the catalog against the files on disk, never from what the
  page renders. Both families are rebuildable from public sources:

```sh
node tools/build-art-exclusive.mjs    # art/exclusive/ — the broadcaster's own directory
node tools/build-art-stations.mjs     # art/stations/  — each station's own homepage
```

## Verifying

```sh
curl -s 127.0.0.1:4211/health                 # relay identity and version
curl -s -o /dev/null -w '%{http_code}\n' 127.0.0.1:8091/health   # narration server: 200 or it is down
node tests/tests-admission-manifest.cjs       # the manifest and the tree agree
node tests/tests-static-build.cjs             # the static bundle's seams are intact
./run.sh --help
```

The relay answering `/health` is the only reliable sign that it is up. A port that accepts a
connection but says nothing is not a working relay.

**The narration server is optional and may be down.** A `000` from 8091 is normal rather than damage,
and nothing else on this page depends on it. Check it by response, never by exit code — and check it
when you read this, because a health check is a fact about a moment and this file is not.

**After a restart, check the process actually changed** — `lsof -iTCP:18183 -sTCP:LISTEN -t`. On this
Mac `launchctl kickstart -k` has reported success while leaving the old process serving a catalogue
from before the edit, which looks exactly like a data bug in the page.
