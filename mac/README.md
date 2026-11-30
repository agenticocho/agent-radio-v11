# Agent Radio on a Mac

The reference deployment is a MacBook. This is what it runs, and why.

This is the **run it** half of three products, not a better version of the others:

```
TRY IT   the hosted page   docs/ — a plain website, no Node, no server, no permissions
RUN IT   the Mac app       ./run.sh — a local server that serves, proxies and refreshes
SERVICE  the Linux units   linux/ — the same server as a systemd user service
```

A machine that opens a website needs no server. A machine that must stay current needs one.
Neither is a fallback for the other.

```
run.sh                     checks Node, builds the catalog, starts the relay, opens the page
app/agent-radio-relay-v11.2.js   the local server
app/agent-radio-v11.2.html       the page that server serves
tools/build-catalog.mjs          station list → app/agent-radio-stations.json
linux/README.md                  the same server as systemd user units
docs/README.md                   the hosted copy, and what it can and cannot do
```

## What the relay actually does

It is a small program running on your own Mac that does jobs a web page is not allowed to
do.

**It fetches streams the page is forbidden to touch.** The page is served securely
(`https`). A secure page may not play a station that streams over plain `http`. Those
stations are a large minority of the catalog. The relay runs on your machine, so *it* can
fetch those streams and hand the audio to the page.

**It introduces itself as a media player.** Some stations refuse to talk to anything that
does not announce itself as VLC or iTunes. A web page cannot choose how it introduces
itself — the browser decides and blocks tampering. The relay can, so those stations work.

**It fetches awkward pictures and data.** Station logos on dead or insecure servers, track
info from stations that do not broadcast it — same problem, same fix.

**It is not a server for other people.** It listens on `127.0.0.1` only. Nobody else can
reach it, and **it does not work on a phone**: `127.0.0.1` means *the device the page is
running on*, so on a mobile browser the address is the phone, where no relay is running.
The relay makes the Mac better; it cannot make anyone else's device better.

Switching the relay off costs the plain-`http` stations and the fussy ones. Everything
else — the station list, track titles, artwork, favourites — survives without it.

## Quick start

Requires **Node 18 or newer** and internet access on the first run. `ffmpeg` is optional
and only improves artwork coverage by about 4%. There are no npm dependencies.

```sh
./run.sh
```

That checks Node, builds the station catalog if this is a fresh download (about two
seconds), starts the relay and opens `http://127.0.0.1:4211/`. Leave the window open while
you listen; Ctrl-C stops it.

```sh
./run.sh --install-desktop     # add "Agent Radio" to the app menu / desktop launcher
./run.sh --stations 300        # smaller catalog (default 1320)
./run.sh --rebuild             # rebuild the catalog even if one exists
./run.sh --help
```

By hand, those are the same two steps:

```sh
node tools/build-catalog.mjs --limit 1320     # station list → app/agent-radio-stations.json
node app/agent-radio-relay-v11.2.js           # serves http://127.0.0.1:4211/
```

## Binding and ports

The relay pins its host to `127.0.0.1` in source, so the loopback address is the
authorization boundary: there is nothing to firewall off and nothing to configure. The
source default port is **4211**; the reference deployment runs on **18183** because that is
what the launcher sets. If a page and a relay disagree about the port, the page reports no
relay rather than a broken one.

`AGENT_RADIO_PORT=8080` moves it. `AGENT_RADIO_NO_OPEN=1` stops the browser launch.

## What a fresh clone does not have

Neither of these is a broken install; both say so rather than showing an empty screen.

- **The catalog.** It is third-party station data that ages, so it is not committed. The
  relay serves the page with a banner naming the command that builds one.
- **Artwork.** Station favicons and artist photos are not admitted to this repository. Each
  affected station gets a generated initial-and-hue tile, returned as HTTP 200 with
  `X-Agent-Radio-Fallback: local-art-missing` — which means the page cannot distinguish
  generated art from real art. Measure coverage from the catalog against the files on disk,
  never from what the page renders. Both families are rebuildable from public sources:

```sh
node tools/build-art-exclusive.mjs    # art/exclusive/ — the broadcaster's own directory
node tools/build-art-stations.mjs     # art/stations/  — each station's own homepage
```

## Verifying

```sh
curl -s 127.0.0.1:4211/health                 # relay identity and version
node tests/tests-admission-manifest.cjs       # the manifest and the tree agree
node tests/tests-static-build.cjs             # the static bundle's seams are intact
./run.sh --help
```

The relay answering `/health` is the only reliable sign that it is up. A port that accepts
a connection but says nothing is not a working relay.
