#!/usr/bin/env bash
# uninstall-agent.sh — remove the opt-in Agent tier and say what was left alone.
#
# It removes exactly what install-agent.sh created:
#   * the six user units it installs, stopped and disabled first
#   * the virtualenv at ~/.local/share/agent-radio/venv
#   * the two model files it downloaded, and the llama.cpp bundle
#
# It does NOT touch the checkout, the station catalog, album art, the relay's
# state directory, or anything else in ~/models. Those are named at the end so
# "did it delete my music?" has an answer instead of a shrug.
#
#   ./uninstall-agent.sh                 # stop, disable, remove
#   ./uninstall-agent.sh --dry-run       # say what would go, remove nothing
#   ./uninstall-agent.sh --keep-models   # keep the 3.7 GB of weights
set -euo pipefail

REPO="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
STATE="${AGENT_RADIO_STATE_DIR:-$HOME/.local/share/agent-radio}"
VENV="$STATE/venv"
MODELS="${AGENT_RADIO_MODELS_DIR:-$HOME/models}"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

SPARK_FILE="$MODELS/spark-x2.6/Spark-X2.6-4B-Q4_K_M.gguf"
NEUTTS_FILE="$MODELS/neutts-2e-gguf/neutts-2e-Q8_0.gguf"
LLAMA_DIR="$STATE/llama"

UNITS=(agent-radio-relay.service agent-radio-jang.service agent-radio-tts.service
       agent-radio-runtime-controller.path agent-radio-runtime-controller.service
       agent-radio-runtime-controller.timer)

DRY=0
KEEP_MODELS=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1; shift ;;
    --keep-models) KEEP_MODELS=1; shift ;;
    -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'unknown option: %s (try --help)\n' "$1" >&2; exit 2 ;;
  esac
done

say()  { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
note() { printf '   %s\n' "$*"; }
run()  { if [ "$DRY" = "1" ]; then say "   would: $*"; else "$@"; fi; }

step "Stopping and disabling the Agent units"
for unit in "${UNITS[@]}"; do
  run systemctl --user stop "$unit" 2>/dev/null || true
done
# Disable only where it is actually enabled: a unit that was never enabled must
# not make this script look like it changed the boot configuration.
for unit in "${UNITS[@]}"; do
  if [ -f "$UNIT_DIR/$unit" ] && systemctl --user is-enabled "$unit" >/dev/null 2>&1; then
    run systemctl --user disable "$unit" 2>/dev/null || true
  fi
done

step "Removing the unit files this installer copied"
removed_units=0
for unit in "${UNITS[@]}"; do
  if [ -f "$UNIT_DIR/$unit" ]; then
    run rm -f "$UNIT_DIR/$unit"
    removed_units=$((removed_units + 1))
  fi
done
note "$removed_units of ${#UNITS[@]} present"
if [ "$DRY" = "0" ] && command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload || note "note: 'systemctl --user daemon-reload' failed; run it yourself"
fi

step "Removing the virtualenv"
if [ -d "$VENV" ]; then
  size="$(du -sh "$VENV" 2>/dev/null | awk '{print $1}')"
  note "$VENV ($size)"
  run rm -rf "$VENV"
else
  note "not present"
fi

step "Removing the text engine and the models it downloaded"
if [ -d "$LLAMA_DIR" ]; then
  note "$LLAMA_DIR"
  run rm -rf "$LLAMA_DIR"
else
  note "llama.cpp bundle: not present"
fi
if [ "$KEEP_MODELS" = "1" ]; then
  note "keeping both model files (--keep-models)"
else
  for f in "$SPARK_FILE" "$NEUTTS_FILE"; do
    if [ -f "$f" ]; then
      note "$f"
      run rm -f "$f"
      rmdir "$(dirname "$f")" 2>/dev/null || true
    fi
  done
fi

step "Left alone on purpose"
cat <<EOF
   $REPO                     the checkout, its catalog and its album art
   ${XDG_STATE_HOME:-$HOME/.local/state}/agent-radio      the relay's runtime state and the killswitch queue
   $MODELS                   anything else you keep there
   tier 1 (./run.sh)         still works: node and the checkout, nothing else
EOF

if [ "$DRY" = "1" ]; then
  say ""
  say "Dry run: nothing was stopped, removed or disabled."
else
  say ""
  say "The Agent tier is removed. The player is untouched: ./run.sh still starts it."
fi
