#!/usr/bin/env bash
# run.sh — start Agent Radio on Linux without knowing how any of it works.
#
# One command: checks the runtime, builds the station catalog if this is a fresh
# download, then starts the relay (which opens the page itself).
#
#   ./run.sh                  # start; build a 1,320-station catalog first if missing
#   ./run.sh --stations 300   # how many stations to build (default 1320)
#   ./run.sh --rebuild        # rebuild the catalog even if one is already there
#   ./run.sh --catalog-only   # build the catalog if missing, then exit (used by install-agent.sh)
#   ./run.sh --install-desktop  # add Agent Radio to the desktop / app menu
#   ./run.sh --help
#
# Environment: AGENT_RADIO_PORT (default 4211), AGENT_RADIO_NO_OPEN=1 to skip the browser.
set -euo pipefail

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$HERE"

STATIONS=1320
REBUILD=0
INSTALL_DESKTOP=0
CATALOG_ONLY=0

usage() {
  sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}

while [ $# -gt 0 ]; do
  case "$1" in
    --stations) STATIONS="${2:-1320}"; shift 2 ;;
    --stations=*) STATIONS="${1#*=}"; shift ;;
    --rebuild) REBUILD=1; shift ;;
    --catalog-only) CATALOG_ONLY=1; shift ;;
    --install-desktop) INSTALL_DESKTOP=1; shift ;;
    -h|--help) usage ;;
    *) echo "Unknown option: $1 (try --help)" >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "$*"; }
die() { printf '\n[Agent Radio] %s\n\n' "$*" >&2; exit 1; }

# ── 1. Runtime ───────────────────────────────────────────────────────────────
if ! command -v node >/dev/null 2>&1; then
  die "Node.js is not installed, and Agent Radio needs it.

  On Debian/Ubuntu:   sudo apt install nodejs
  On Fedora:          sudo dnf install nodejs
  On Arch:            sudo pacman -S nodejs

  Then run this again."
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "${NODE_MAJOR:-0}" -lt 18 ]; then
  die "Node.js 18 or newer is required; this is $(node --version).

  Install a current Node from your distribution, or from https://nodejs.org/
  Then run this again."
fi

# ── 2. Desktop entry (optional, then exit) ───────────────────────────────────
install_desktop_entry() {
  local apps="$HOME/.local/share/applications"
  local icon="$HERE/assets/agent-radio.svg"
  mkdir -p "$apps"
  cat > "$apps/agent-radio.desktop" <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=Agent Radio
Comment=Local internet radio, played through a relay on this machine
Exec=$HERE/run.sh
Path=$HERE
Icon=$icon
Terminal=true
Categories=AudioVideo;Audio;Player;
Keywords=radio;music;stations;
StartupNotify=false
EOF
  chmod +x "$apps/agent-radio.desktop"
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$apps" >/dev/null 2>&1 || true
  say "Added Agent Radio to your applications menu."
  say "  $apps/agent-radio.desktop"
  say "Look for 'Agent Radio' in your app menu, or run: agent-radio"
}

if [ "$INSTALL_DESKTOP" = "1" ]; then
  install_desktop_entry
  exit 0
fi

# ── 3. Station catalog ───────────────────────────────────────────────────────
CATALOG="$HERE/app/agent-radio-stations-v11.2-projected.json"
PLAIN="$HERE/app/agent-radio-stations.json"

# The tracked catalogue is the source of truth and the artefact is derived from it, so derive it
# HERE rather than leaving it to whoever remembers. Four separate investigations into a stale
# catalogue came down to this one file being a build behind: the relay prefers $CATALOG
# (CATALOG_FILE, relay:397), so an old copy of it decides what the app serves while catalog.json —
# the file the admission check signs — says something else.
#
# Only when the tracked file exists and is NEWER. A rebuild (--rebuild, or no catalogue at all)
# still goes to radio-browser below, which is the only case where that is the right answer.
TRACKED="$HERE/catalog.json"
if [ -f "$TRACKED" ] && { [ ! -f "$CATALOG" ] || [ "$TRACKED" -nt "$CATALOG" ]; }; then
  cp "$TRACKED" "$CATALOG"
  say "Station list refreshed from catalog.json (the tracked catalogue is newer than the copy the relay loads)."
fi

if [ "$REBUILD" = "1" ] || { [ ! -f "$CATALOG" ] && [ ! -f "$PLAIN" ]; }; then
  say "Fetching the station list (a few seconds)..."
  if ! node tools/build-catalog.mjs --limit "$STATIONS"; then
    die "Could not build the station list. That needs an internet connection to
  radio-browser.info. Check the connection and run this again."
  fi
fi

# The installer provisions, then hands the catalog step to this script so there
# is one implementation of it; --catalog-only stops here instead of starting the
# relay, because the installer starts it as a unit.
if [ "$CATALOG_ONLY" = "1" ]; then
  if [ -f "$CATALOG" ]; then say "Station list ready: $CATALOG"
  elif [ -f "$PLAIN" ]; then say "Station list ready: $PLAIN"
  else die "No station list was produced."; fi
  exit 0
fi

# ── 4. Start ─────────────────────────────────────────────────────────────────
PORT="${AGENT_RADIO_PORT:-4211}"

# If something already answers on this port — the systemd unit after
# ./install-agent.sh, or a copy already started in another window — starting a
# second relay would only fail with "port in use". Open the page instead: that is
# what the desktop entry is for, and double-clicking it must work whether or not
# the Agent tier's unit is running.
if AGENT_RADIO_PORT="$PORT" node -e 'fetch(`http://127.0.0.1:${process.env.AGENT_RADIO_PORT}/health`).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null; then
  say ""
  say "Agent Radio is already running on http://127.0.0.1:$PORT/"
  if [ "${AGENT_RADIO_NO_OPEN:-0}" != "1" ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null 2>&1; then
    xdg-open "http://127.0.0.1:$PORT/" >/dev/null 2>&1 && say "Opened it in your browser." || true
  else
    say "Open that address in your browser."
  fi
  exit 0
fi

say ""
say "Starting Agent Radio on http://127.0.0.1:$PORT/"
say "Leave this window open while you listen. Press Ctrl-C to stop."
say ""
exec node app/agent-radio-relay-v11.2.js
