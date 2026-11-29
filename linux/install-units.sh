#!/usr/bin/env bash
# linux/install-units.sh — install the Agent Radio user units. Nothing is started.
#
# This script only copies files and reloads systemd's user manager. Enabling and starting
# services is left to the operator, on purpose: the repository's own safety section forbids
# automated processes from starting or stopping Agent Radio, and a script that quietly brings
# a radio relay and a model runner up at boot is exactly that.
#
#   ./linux/install-units.sh              # install every unit that is ready
#   ./linux/install-units.sh --dry-run    # say what would be installed, change nothing
#   ./linux/install-units.sh --all        # also install the ones still marked TODO_UNRESOLVED
#
# Skipped units are ones whose command line is not yet known; each one names what it needs.
set -euo pipefail

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd -- "$HERE/.." && pwd)"
DEST="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
DRY=0
ALL=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --all) ALL=1 ;;
    -h|--help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "$*"; }
installed=0; skipped=0

say "Agent Radio user units"
say "  source: $HERE/systemd"
say "  target: $DEST"
say ""

mkdir -p "$DEST" 2>/dev/null || true

skipped_names=""
for unit in "$HERE"/systemd/*.service "$HERE"/systemd/*.timer "$HERE"/systemd/*.path; do
  [ -e "$unit" ] || continue
  name="$(basename "$unit")"

  # A timer or .path unit whose service is skipped must be skipped too: installing the schedule
  # or the trigger without the job it drives produces a timer that fires into a missing unit, or a
  # path unit that activates nothing. The .path pattern is last above so its service is already
  # known to be skipped by the time it is examined.
  case "${name##*.}" in
  timer|path)
    target="$(sed -n 's/^Unit=//p' "$unit" | head -1)"
    if [ -n "$target" ] && printf '%s' "$skipped_names" | grep -qx "$target" && [ "$ALL" = "0" ]; then
      skipped=$((skipped + 1))
      say "SKIP  $name — it drives $target, which is not ready."
      say ""
      continue
    fi
    ;;
  esac

  if grep -q 'TODO_UNRESOLVED' "$unit" && [ "$ALL" = "0" ]; then
    skipped=$((skipped + 1))
    skipped_names="$skipped_names$name
"
    say "SKIP  $name — command line not yet known:"
    grep -A3 'TODO_UNRESOLVED' "$unit" | sed 's/^/        /'
    say ""
    continue
  fi
  if [ "$DRY" = "1" ]; then
    say "WOULD INSTALL  $name"
  else
    # The units are written against the reference checkout, which is not where
    # everyone keeps this repository. Rewrite that one path to wherever this
    # copy actually lives; %h (the user's home) is left for systemd to expand.
    # & and | are escaped because sed reads the replacement as a template and
    # this pattern uses | as its delimiter.
    replacement="$(printf '%s' "$REPO" | sed -e 's/[\\&|]/\\&/g')"
    sed "s|%h/workspace/dj/agent-radio|$replacement|g" "$unit" > "$DEST/$name"
    chmod 0644 "$DEST/$name"
    say "installed  $name"
  fi
  installed=$((installed + 1))
done

if [ "$DRY" = "0" ] && [ "$installed" -gt 0 ] && command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload || say "note: 'systemctl --user daemon-reload' failed; run it yourself."
fi

say ""
say "installed=$installed skipped=$skipped"
say ""
say "Nothing has been enabled or started. When you are ready, run these yourself:"
say ""
say "  systemctl --user enable --now agent-radio-relay.service"
say "  systemctl --user status agent-radio-relay.service"
say ""
say "  # the voice server — the runtime controller's stop target:"
say "  systemctl --user enable --now agent-radio-tts.service"
say "  curl -s 127.0.0.1:8091/health"
say ""
say "  # its request-activated controller (the killswitch). Enable the .path unit, not the"
say "  # service: presence in requests/ is what starts it. The directory it watches is created"
say "  # by the relay on first use, so start the relay before enabling this."
say "  systemctl --user enable --now agent-radio-runtime-controller.path"
say ""
say "  # optional, periodic catalogue refresh:"
say "  systemctl --user enable --now agent-radio-refresh.timer"
say ""
say "To keep the units running without a login session, an admin can enable lingering"
say "for this user once:  loginctl enable-linger $USER"
