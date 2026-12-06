# Agent Radio, hosted

**A radio you open in a browser tab.** No download, no install, no account, no API key, no
permissions — and it is the only version that works on a phone.

<https://agenticocho.github.io/agent-radio-v11/>

![The Agent Radio window: a station list on the left, the chosen station in the middle, what is
playing on the right, and the player along the bottom.](../assets/screenshot.png)

**What you need:** a browser and an internet connection.

This is the **try it** half of three products, not a cut-down version of the others:

```
TRY IT   this page      a plain website — open the URL and listen
RUN IT   the Mac app    mac/ — a local server that proxies the awkward stations
SERVICE  the Linux units linux/ — the same server as systemd user services
```

Nothing here needs a server to exist. Everything here also works on a phone, which is the one thing
the Mac app cannot do.

## What you can do here

Everything in this list works with no server of any kind, on a desktop or a phone.

**Find something to hear.** Search, or browse **2,069 stations** across **27 genres** and **115
countries**. Two families are worth knowing about:

- **Exclusive** — 97 single-artist stations: Pink Floyd, Motörhead, Sade, George Strait, Depeche
  Mode, Jethro Tull, and so on. Nothing but that artist.
- **Scanners** — real radio traffic in four groups: **Police, Fire & Rescue** (17), **Weather**
  radio (17), **Aviation** (11 — live tower and ground control), and **Amateur & Repeaters** (3).
  A quiet minute on these is normal: it means the channel is idle, not that the feed is broken.

**Shuffle** jumps to a random station. **Map** plots where stations actually broadcast from.

**Keep what you like.** The **heart** saves a station. The favourites list keeps the **order you
drag it into**, and two buttons step through your favourites without going back to the list.
**Recently played** can be filtered, cleared, or exported as a CSV.

**See what is playing.** Artist and track for the stations that publish them, with copy and Apple
Music buttons. Under that, four full-window **analysis views** of the same station, computed in your
browser from the audio itself:

![Four analysis views, clockwise from top left: VOCABULARY with the tonal centre; MATHEMATICS with the
detected frequency and chroma distribution; EMOTIONAL on a valence/arousal plane; MOTION with four
traces over time.](../assets/analysis-quadrants.png)

- **Vocabulary** — the music in words: the tonal centre as a single letter, the dominant note and its
  frequency, the key with a confidence figure, and a plain-language read of dynamics, tempo, harmony.
- **Mathematics** — the same moment as signal: detected frequency, interval ratio and its error,
  spectral centroid, the strongest components, a chroma distribution, and complexity in bits.
- **Emotional** — where the phrase sits between *darker* and *brighter*, *low* and *high arousal*,
  with words like *brooding*, *urgent* and *noble* placed on the plane.
- **Motion** — the shape over time: opening → arrival → climax, and arousal, valence, tension and
  density plotted as four traces.

They describe the music rather than the station, and each says on its own face that it is a heuristic
estimate (*major/minor only*).

**Two stations at once.** Press **⧉** to send the current station to the overlay, then pick a second
one for the main player — each row has its own volume. Press **⤓** and the main station ducks under
the overlay whenever it is carrying real radio traffic, the same trick SomaFM's *SF 10-33* does in a
studio. On this page the overlay plays the station's own address, so ducking needs the relay and says
so instead of failing quietly.

**Sleep timer, wake alarm, and a ● record button**, all on the player.

**On a phone.** Add it to your home screen: it opens full-screen, keeps playing with the screen off,
and remembers your favourites. Everything except the audio itself works offline.

## What works without any server

Measured on the 1,320-station catalog this page was last benchmarked against; the catalogue has since
grown to 2,069, so read these as floors rather than exact counts:

| | |
| --- | --- |
| stations that play directly | all stations that stream over `https`, plus **464** recovered from `http` |
| artist and title | **467** stations |
| musical analysis (key, tempo, brightness, tension) | **425** stations |
| broadcast-origin map | **1,307** stations plotted |
| artwork | **1,618 of 2,069** carry an artwork URL in the catalogue |

Everything above is same-origin: the page reads its own JSON files. There is no third party in the
path at request time.

## What needs the Mac, and therefore does not work on a phone

Some things are impossible for a web page and are not attempted here:

- **Stations that stream over plain `http`.** An `https` page may not play `http` media — 1,040 of the
  2,069 are in this group. The Mac relay fetches those and passes the audio through; a hosted page
  cannot.
- **Stations that refuse a browser's User-Agent.** A page cannot choose its own `User-Agent`; the
  relay sends a permitted one.
- **Narration, the AI-written card, asking about a track, and the session recap.** All of those need
  a model running locally.
- **Overlay ducking.** It needs to read the overlay's waveform, which only works when the overlay is
  same-origin — which in practice means the relay.

The hosted page offers a **⚡ Relay** button that connects to a relay on the same machine. **It does
nothing on a phone** — `127.0.0.1` is the device the page is running on, so on a mobile browser that
address is the phone, where no relay exists. The button is remembered once used, and asks for
local-network permission only when pressed.

## Where the numbers come from, and how honest they are

`tools/fetch-now-playing.mjs` samples 30 seconds of each stream and runs the page's **own** analysis
modules through Node, so the hosted numbers match the local app rather than drifting from a second
implementation. Every analysis carries `measuredAt`, the page states the measurement time, and the
workflow refuses to publish one that does not.

**Analysis is a rotating slice, not a full pass.** A full pass over every station is about an hour at
30 seconds each, which does not fit a 20-minute schedule, so each run measures about 110 stations —
oldest first — and carries every other station's analysis forward untouched. The catalog refreshes
roughly every 3 hours; track titles refresh every run.

Tempo is intermittent on purpose. It depends on the music and on the engine's confidence gate, so a
station without a reliable beat shows `—` rather than a number.

Two classes of station cannot report a track at all: those that transmit no ICY metadata, and those
that publish none. That is a property of the station, not a fault in the page.

## Refreshing the data

```sh
node tools/probe-streams.mjs --catalog catalog.json --out docs/streams.json
node tools/fetch-now-playing.mjs --catalog catalog.json --out docs/now-playing.json --analyse-rotate 110
node tools/build-geo.mjs --catalog catalog.json --out docs/geo.json
node tools/fetch-art-origins.mjs
```

`.github/workflows/now-playing.yml` automates the first two on a 20-minute schedule. It cannot be
pushed without a token carrying the `workflow` scope, so until that exists the published data is a
snapshot and must be refreshed by hand.

## Verifying

```sh
curl -s https://agenticocho.github.io/agent-radio-v11/ | grep -c mobileView
curl -s https://agenticocho.github.io/agent-radio-v11/now-playing.json | head -c 200
node tests/tests-static-build.cjs
```

A cache-busting `?v=1` on the URL is the fastest way to tell a stale page from a broken one. GitHub
Pages sends `cache-control: max-age=600`, and a normal reload can serve HTML from one deploy and
data from another.

## What is in this folder

```
docs/index.html            the page, with the station catalog inlined
docs/now-playing.json      current artist and title, plus musical analysis
docs/streams.json          which stations were reachable, and which recovered to https
docs/geo.json              coordinates for the broadcast-origin map
docs/art-origins.json      where each station's artwork actually lives
docs/manifest.webmanifest  installs to a home screen as an app
docs/sw.js                 service worker: offline shell, cached artwork
docs/assets/scanner.svg    the mark drawn for scanner feeds with no icon of their own
tools/fetch-now-playing.mjs  metadata and analysis  → now-playing.json
tools/probe-streams.mjs      stream health and https recovery → streams.json
tools/build-geo.mjs          offline geocoding        → geo.json
tools/fetch-art-origins.mjs  artwork source URLs      → art-origins.json
```
