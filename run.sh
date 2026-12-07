#!/usr/bin/env bash
# run.sh — start Agent Radio on Linux without knowing how any of it works.
#
# One command: checks the runtime, derives the station catalogue, then starts the app AND its engines
# — the relay, the voice server and the narration model — and stops them again when this process ends.
# Nothing is left running behind a closed window, and nothing has to be enabled as a service first.
#
#   ./run.sh                  # start (engines included)
#   ./run.sh --no-engines     # relay only: no voice server, no narration model
#   ./run.sh --stations 300   # how many stations a fresh build fetches (default 1320)
#   ./run.sh --rebuild        # rebuild the catalogue from radio-browser (guarded, see below)
#   ./run.sh --force          # allow a rebuild that would replace the catalogue wholesale
#   ./run.sh --catalog-only   # prepare the catalogue, then exit (used by install-agent.sh)
#   ./run.sh --install-desktop  # add Agent Radio to the desktop / app menu
#   ./run.sh --help
#
# Environment: AGENT_RADIO_PORT (default 4211), AGENT_RADIO_NO_OPEN=1 to skip the browser,
#              AGENT_RADIO_TTS_PORT (default 8091), AGENT_RADIO_JANG_PORT (default 19081),
#              AGENT_RADIO_ROOT (where logs and pid files go, default ~/.local/share/agent-radio).
set -euo pipefail

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$HERE"

STATIONS=1320
REBUILD=0
FORCE=0
INSTALL_DESKTOP=0
CATALOG_ONLY=0
ENGINES=1

usage() {
  sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}

while [ $# -gt 0 ]; do
  case "$1" in
    --stations) STATIONS="${2:-1320}"; shift 2 ;;
    --stations=*) STATIONS="${1#*=}"; shift ;;
    --rebuild) REBUILD=1; shift ;;
    --force) FORCE=1; shift ;;
    --no-engines) ENGINES=0; shift ;;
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
TRACKED="$HERE/catalog.json"

# The tracked catalogue is the source of truth and the artefact is derived from it, so derive it
# HERE rather than leaving it to whoever remembers. Four separate investigations into a stale
# catalogue came down to this one file being a build behind: the relay prefers $CATALOG
# (CATALOG_FILE, relay:397), so an old copy of it decides what the app serves while catalog.json —
# the file the admission check signs — says something else.
#
# Only when the tracked file exists and is NEWER. A rebuild (--rebuild, or no catalogue at all)
# still goes to radio-browser below, which is the only case where that is the right answer.
if [ -f "$TRACKED" ] && { [ ! -f "$CATALOG" ] || [ "$TRACKED" -nt "$CATALOG" ]; }; then
  cp "$TRACKED" "$CATALOG"
  say "Station list refreshed from catalog.json (the tracked catalogue is newer than the copy the relay loads)."
fi

# A REBUILD DOES NOT OVERWRITE A DIFFERENT CATALOGUE BY DEFAULT.
#
# `tools/build-catalog.mjs` fetches from radio-browser.info, which is a DIFFERENT POPULATION from the
# curated catalogue this repository tracks: measured, a fresh build shared zero stream keys with it.
# So --rebuild on a tree that already has catalog.json would silently replace 1,943 curated records
# with a popularity sample — same filename, different stations, no warning. That is the damage the
# start-up derivation above exists to prevent, arriving by the other door.
#
# The build goes to a temporary file first and is compared against what is already there. Below 50%
# overlap in stream identity it stops and prints both counts; --force is how a person says they meant
# it. Overlap is computed with the same key the dedupe uses (tools/stream-key.mjs), so "same stream"
# means the same thing everywhere in this tree.
if [ "$REBUILD" = "1" ] || { [ ! -f "$CATALOG" ] && [ ! -f "$PLAIN" ]; }; then
  EXISTING="$CATALOG"
  [ -f "$EXISTING" ] || EXISTING="$PLAIN"
  CANDIDATE="$(mktemp "${TMPDIR:-/tmp}/agent-radio-catalog.XXXXXX.json")"
  say "Fetching the station list from radio-browser (a few seconds)..."
  if ! node tools/build-catalog.mjs --limit "$STATIONS" --out "$CANDIDATE"; then
    rm -f "$CANDIDATE"
    die "Could not build the station list. That needs an internet connection to
  radio-browser.info. Check the connection and run this again."
  fi
  if [ -f "$EXISTING" ]; then
    if ! OVERLAP="$(node -e '
      import("./tools/stream-key.mjs").then(({ streamKey }) => {
        const fs = require("node:fs");
        const read = (p) => { const d = JSON.parse(fs.readFileSync(p, "utf8")); return Array.isArray(d) ? d : d.stations || []; };
        const key = (r) => streamKey(r.stream_url || r.streamUrl || "");
        const a = new Set(read(process.argv[1]).map(key).filter(Boolean));
        const b = new Set(read(process.argv[2]).map(key).filter(Boolean));
        const shared = [...b].filter((k) => a.has(k)).length;
        console.log(`${shared} ${b.size} ${a.size}`);
      }).catch((e) => { console.error(e.message); process.exit(1); });
    ' "$EXISTING" "$CANDIDATE")"; then
      rm -f "$CANDIDATE"
      die "Could not compare the built catalogue with the existing one. Nothing was replaced."
    fi
    read -r SHARED NEW_N OLD_N <<< "$OVERLAP"
    PCT=$(( SHARED * 100 / (NEW_N > 0 ? NEW_N : 1) ))
    if [ "$NEW_N" -gt 0 ] && [ "$PCT" -lt 50 ] && [ "$FORCE" != "1" ]; then
      rm -f "$CANDIDATE"
      die "That rebuild would replace the catalogue, not extend it.

  existing: $OLD_N streams
  built:    $NEW_N streams, of which $SHARED are already in the existing one ($PCT%)

  radio-browser is a popularity sample; the tracked catalogue is curated, and the two share almost
  nothing. Replacing it here would silently swap the station list under the app.

  If you meant to rebuild from radio-browser anyway, run: ./run.sh --rebuild --force
  If you meant to keep the curated catalogue, do nothing — it is still in place."
    fi
    say "Rebuild accepted: ${PCT}% of the new catalogue was already in the existing one."
  fi
  mv "$CANDIDATE" "$CATALOG"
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

# ── 4. Engines: started here, stopped here ───────────────────────────────────
PORT="${AGENT_RADIO_PORT:-4211}"
TTS_PORT="${AGENT_RADIO_TTS_PORT:-8091}"     # the port the shipped page's voice bridge expects
JANG_PORT="${AGENT_RADIO_JANG_PORT:-19081}"  # the port the page's narration bridge expects
STATE_DIR="${AGENT_RADIO_ROOT:-$HOME/.local/share/agent-radio}"
mkdir -p "$STATE_DIR/logs"

ENGINE_NAMES=()
ENGINE_PIDS=()

health_ok() { # url, seconds
  local url="$1" deadline=$(( $(date +%s) + ${2:-0} ))
  while :; do
    if node -e 'fetch(process.argv[1]).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' "$url" 2>/dev/null; then return 0; fi
    [ "$(date +%s)" -ge "$deadline" ] && return 1
    sleep 0.5
  done
}

port_open() { # port, seconds
  local port="$1" deadline=$(( $(date +%s) + ${2:-0} ))
  while :; do
    if command -v ss >/dev/null 2>&1 && ss -ltn 2>/dev/null | grep -q ":$port "; then return 0; fi
    [ "$(date +%s)" -ge "$deadline" ] && return 1
    sleep 0.5
  done
}

start_engine() { # name, logname, command...
  local name="$1" log="$STATE_DIR/logs/$2.log"
  shift 2
  : > "$log"
  ( "$@" ) >> "$log" 2>&1 &
  local pid=$!
  ENGINE_NAMES+=("$name")
  ENGINE_PIDS+=("$pid")
  printf '%s' "$pid" > "$STATE_DIR/$name.pid"
  return 0
}

stop_pid() { # pid, label — TERM, wait up to 10s, then KILL. A stop that only signals is not a stop.
  local pid="$1" label="$2"
  kill -0 "$pid" 2>/dev/null || return 0
  kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 40); do kill -0 "$pid" 2>/dev/null || return 0; sleep 0.25; done
  kill -KILL "$pid" 2>/dev/null || true
  say "[Agent Radio] $label did not stop on TERM; killed it."
  return 0
}

stop_engines() {
  local i pid name
  for i in "${!ENGINE_PIDS[@]}"; do
    pid="${ENGINE_PIDS[$i]}"
    name="${ENGINE_NAMES[$i]}"
    stop_pid "$pid" "$name"
    rm -f "$STATE_DIR/$name.pid"
  done
  ENGINE_PIDS=()
  ENGINE_NAMES=()
}

CLEANED=0
cleanup() {
  [ "$CLEANED" = "1" ] && return 0
  CLEANED=1
  # The relay is stopped first and explicitly: it is the app, not one of its engines, and it is NOT
  # in the engine list. Leaving it out of the cleanup is how the first version of this supervisor
  # stopped the voice and the narration model and left the relay answering on its port — the engines
  # were cleaned and the app survived, which is the opposite of the rule.
  local had_any=0
  if [ -n "${RELAY_PID:-}" ]; then
    if kill -0 "$RELAY_PID" 2>/dev/null; then had_any=1; fi
  fi
  if [ "${#ENGINE_PIDS[@]}" -gt 0 ] || [ "$had_any" = "1" ]; then
    say ""
    say "Stopping Agent Radio and the engines it started..."
  fi
  if [ -n "${RELAY_PID:-}" ]; then
    stop_pid "$RELAY_PID" relay
  fi
  stop_engines
  if [ "$had_any" = "1" ] || [ "${#ENGINE_PIDS[@]}" -gt 0 ]; then
    say "Stopped. Nothing of Agent Radio is left running."
  fi
}
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM
trap cleanup EXIT

start_engines() {
  # Voice: the NeuTTS-2E Q8 server, which speaks the same contract the page's bridge was written
  # against (/health, /synthesize → a whole WAV). Skipped, with a reason, when its venv or weights
  # are not on this machine — narration is optional and silence is its documented default state.
  local venv="${AGENT_RADIO_NEUTTS_VENV:-$HOME/.venvs/neutts}"
  local py="$venv/bin/python"
  if [ -n "${AGENT_RADIO_TTS_CMD:-}" ]; then
    # shellcheck disable=SC2086
    start_engine tts tts $AGENT_RADIO_TTS_CMD
    health_ok "http://127.0.0.1:$TTS_PORT/health" 5 && say "Voice server ready on $TTS_PORT." || say "Voice server is still loading (see $STATE_DIR/logs/tts.log)."
  elif [ -n "${AGENT_RADIO_KOKORO_CMD:-}" ]; then
    # shellcheck disable=SC2086
    start_engine tts tts $AGENT_RADIO_KOKORO_CMD
    health_ok "http://127.0.0.1:$TTS_PORT/health" 10 && say "Voice server ready on $TTS_PORT." || say "Voice server is still loading (see $STATE_DIR/logs/tts.log)."
  elif [ -x "$py" ] && [ -f "$HERE/linux/tts-server/agent-radio-neutts-server.py" ]; then
    # SANITISE THE PYTHON ENVIRONMENT. Started from a shell that has another virtualenv on PYTHONPATH —
    # which is what an activated Hermes/anaconda/conda shell looks like — the voice server inherits
    # that venv's site-packages and dies on an ABI mismatch: measured here, "cannot import name
    # '_imaging' from 'PIL'" out of a python3.14 tree being read by this python3.12 process. The log
    # line names PIL, which sends you looking at the voice engine instead of the shell, so the
    # launcher does not pass the variable on at all.
    start_engine tts tts env -u PYTHONPATH -u PYTHONHOME -u PYTHONSTARTUP \
      "$py" "$HERE/linux/tts-server/agent-radio-neutts-server.py" --port "$TTS_PORT"
    if health_ok "http://127.0.0.1:$TTS_PORT/health" 45; then
      say "Voice server ready on $TTS_PORT (NeuTTS-2E Q8)."
    elif ! kill -0 "${ENGINE_PIDS[${#ENGINE_PIDS[@]}-1]}" 2>/dev/null; then
      # A dead process and a slow one need different words: one is a failure, the other is a wait.
      say "Voice server exited before it could answer. First line of its log:"
      say "  $(grep -v '^$' "$STATE_DIR/logs/tts.log" | head -1 | cut -c1-160)"
      say "The radio plays either way; narration stays off. Full log: $STATE_DIR/logs/tts.log"
    else
      say "Voice server is still loading on $TTS_PORT — the radio plays either way. Log: $STATE_DIR/logs/tts.log"
    fi
  else
    say "Voice server not started: no venv at $venv and no AGENT_RADIO_TTS_CMD set. Narration stays off."
  fi

  # Narration model: Spark-X2.6-4B behind llama-server, on the port the page's bridge expects. The
  # wrapper decides binary, model and flags; this script only decides WHEN. A missing binary or an
  # old llama.cpp build is reported by the wrapper in its log, and the app still plays music.
  if [ -x "$HERE/linux/narration/spark-server.sh" ]; then
    start_engine jang jang "$HERE/linux/narration/spark-server.sh"
    if port_open "$JANG_PORT" 25; then
      say "Narration model ready on $JANG_PORT (Spark-X2.6-4B Q4_K_M)."
    else
      say "Narration model did not open $JANG_PORT — see $STATE_DIR/logs/jang.log. The radio plays either way."
    fi
  else
    say "Narration model not started: linux/narration/spark-server.sh is missing."
  fi
}

# If something already answers on this port — a copy already started in another window, or a service
# unit — starting a second relay would only fail with "port in use". Open the page instead: that is
# what the desktop entry is for, and double-clicking it must work either way. Nothing is started and
# nothing is stopped, because this process did not start anything.
if health_ok "http://127.0.0.1:$PORT/health" 0; then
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
if [ "$ENGINES" = "1" ]; then
  say "Starting its engines too: voice on $TTS_PORT, narration on $JANG_PORT."
else
  say "Engines skipped (--no-engines): the relay only. Narration will stay silent."
fi
say "Leave this window open while you listen. Press Ctrl-C to stop — the engines stop with it."
say ""

if [ "$ENGINES" = "1" ]; then
  start_engines
  say ""
fi

# The relay is the app. It runs in this shell rather than behind `exec`, because a shell that exec'd
# cannot run the trap that stops the engines — and "the engines stop when the app does" is the whole
# point of starting them here.
node app/agent-radio-relay-v11.2.js &
RELAY_PID=$!
wait "$RELAY_PID"
