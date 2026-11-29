# Agent Radio, hosted

A static copy of Agent Radio served from GitHub Pages at
<https://agenticocho.github.io/agent-radio-v11/>. No Node, no server, no API key, no
permissions.

This is the **try it** half of three products, not a cut-down version of the others:

```
TRY IT   this page      a plain website — open the URL and listen
RUN IT   the Mac app    mac/ — a local server that proxies the awkward stations
SERVICE  the Linux units linux/ — the same server as systemd user services
```

Nothing here needs a server to exist. Everything here also works on a phone, which is the
one thing the Mac app cannot do.

```
docs/index.html            the page, with the station catalog inlined
docs/now-playing.json      current artist and title, plus musical analysis
docs/streams.json          which stations were reachable, and which recovered to https
docs/geo.json              coordinates for the broadcast-origin map
docs/art-origins.json      where each station's artwork actually lives
docs/manifest.webmanifest  installs to a home screen as an app
docs/sw.js                 service worker: offline shell, cached artwork
tools/fetch-now-playing.mjs  metadata and analysis  → now-playing.json
tools/probe-streams.mjs      stream health and https recovery → streams.json
tools/build-geo.mjs          offline geocoding        → geo.json
tools/fetch-art-origins.mjs  artwork source URLs      → art-origins.json
```

## What works without any server

Measured against the live catalog of **1,320 stations**:

| | |
| --- | --- |
| stations that play directly | all stations that stream over `https`, plus **464** recovered from `http` |
| artist and title | **467** stations |
| musical analysis (key, tempo, brightness, tension) | **425** stations |
| broadcast-origin map | **1,307** stations plotted |
| artwork | **80** of the 86 Exclusive stations, plus any station publishing its own `https` icon |

Everything above is same-origin: the page reads its own JSON files. There is no third
party in the path at request time.

## What needs the Mac, and therefore does not work on a phone

Some things are impossible for a web page and are not attempted here:

- **Stations that stream over plain `http`.** An `https` page may not play `http` media.
  The Mac relay fetches those and passes the audio through; a hosted page cannot.
- **Stations that refuse a browser's User-Agent.** A page cannot choose its own
  `User-Agent`; the relay sends a permitted one.
- **Narration, and the AI-written card.** Both need a model running locally.

The hosted page offers a **⚡ Relay** button that connects to a relay on the same machine.
**It does nothing on a phone** — `127.0.0.1` is the device the page is running on, so on a
mobile browser that address is the phone, where no relay exists. The button is remembered
once used, and asks for local-network permission only when pressed.

## Where the numbers come from, and how honest they are

`tools/fetch-now-playing.mjs` samples 30 seconds of each stream and runs the page's **own**
analysis modules through Node, so the hosted numbers match the local app rather than
drifting from a second implementation. Every analysis carries `measuredAt`, the page states
the measurement time, and the workflow refuses to publish one that does not.

**Analysis is a rotating slice, not a full pass.** A full pass over every station is about
an hour at 30 seconds each, which does not fit a 20-minute schedule, so each run measures
about 110 stations — oldest first — and carries every other station's analysis forward
untouched. The catalog refreshes roughly every 3 hours; track titles refresh every run.

Tempo is intermittent on purpose. It depends on the music and on the engine's confidence
gate, so a station without a reliable beat shows `—` rather than a number.

Two classes of station cannot report a track at all: those that transmit no ICY metadata,
and those that publish none. That is a property of the station, not a fault in the page.

## Refreshing the data

```sh
node tools/probe-streams.mjs --catalog catalog.json --out docs/streams.json
node tools/fetch-now-playing.mjs --catalog catalog.json --out docs/now-playing.json --analyse-rotate 110
node tools/build-geo.mjs --catalog catalog.json --out docs/geo.json
node tools/fetch-art-origins.mjs
```

`.github/workflows/now-playing.yml` automates the first two on a 20-minute schedule. It
cannot be pushed without a token carrying the `workflow` scope, so until that exists the
published data is a snapshot and must be refreshed by hand.

## Verifying

```sh
curl -s https://agenticocho.github.io/agent-radio-v11/ | grep -c mobileView
curl -s https://agenticocho.github.io/agent-radio-v11/now-playing.json | head -c 200
node tests/tests-static-build.cjs
```

A cache-busting `?v=1` on the URL is the fastest way to tell a stale page from a broken
one. GitHub Pages sends `cache-control: max-age=600`, and a normal reload can serve HTML
from one deploy and data from another.
