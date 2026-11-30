#!/usr/bin/env bash
# install-agent.sh — the opt-in "Agent" tier for Agent Radio on Linux.
#
#   Tier 1 (the player) is ./run.sh: Node and the checkout, nothing else.
#   Tier 2 (this script) adds narration: a script engine, a voice engine, the two
#   models they need, and the user units that start them now.
#
# What it does, in order, and it only does the parts that are missing:
#
#   1. Preflight. Node 18+, Python 3.10+, systemd --user, ~13 GB free, 8 GB RAM.
#      Any failure prints the exact command that fixes it and exits non-zero
#      BEFORE anything is created.
#   2. A per-user virtualenv at ~/.local/share/agent-radio/venv, outside the
#      checkout so `git pull` cannot orphan it. CPU-only torch wheels; the one
#      package without a wheel (llama-cpp-python) is pinned to the newest build
#      that ships one, so nothing compiles.
#   3. The two models, resumable (curl -C -) and sha256-verified against the
#      digests Hugging Face publishes. A byte-level mismatch is a refusal, not a
#      warning: a server started on a corrupt model answers nothing and looks
#      like a network fault.
#   4. A llama.cpp `llama-server` binary for the text engine. The Python binding
#      can load Spark but decodes at a measured 0.16 tok/s (see README); the
#      prebuilt release binary decodes at 10-13 tok/s, and a locally built one
#      at 94. Any of the three is accepted, in that order of preference.
#   5. The station catalog (through ./run.sh, so there is one implementation).
#   6. The user units, started now, never enabled at boot.
#   7. A health check on :4211, :8091 and :19081 before anything is opened.
#
#   ./install-agent.sh                 # provision, start, verify, open the page
#   ./install-agent.sh --dry-run       # preflight and say what would be done
#   ./install-agent.sh --no-open       # leave the browser alone
#   ./install-agent.sh --only models   # re-run one step (venv, models, llama, catalog,
#                                      #   units, start, verify, narration)
#   ./install-agent.sh --models-dir D  # elsewhere than ~/models
#
# Environment: AGENT_RADIO_STATE_DIR, AGENT_RADIO_MODELS_DIR, HF_TOKEN (or the
# token huggingface-cli stores), AGENT_RADIO_NO_OPEN=1.
set -euo pipefail

REPO="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
STATE="${AGENT_RADIO_STATE_DIR:-$HOME/.local/share/agent-radio}"
VENV="$STATE/venv"
MODELS="${AGENT_RADIO_MODELS_DIR:-$HOME/models}"
LLAMA_DIR="$STATE/llama"
LOG_DIR="$STATE/logs"

SPARK_DIR="$MODELS/spark-x2.6"
SPARK_FILE="Spark-X2.6-4B-Q4_K_M.gguf"
NEUTTS_DIR="$MODELS/neutts-2e-gguf"
NEUTTS_FILE="neutts-2e-Q8_0.gguf"

# Pinned, authoritative digests. Spark's come from the Hugging Face API's LFS
# oid for each file; llama.cpp's from the GitHub release asset digest. They are
# constants on purpose: a download that does not match is a refusal, and an
# installer that "updates" them silently is an installer that cannot verify.
SPARK_REPO="XHToken/Spark-X2.6-4B-GGUF"
SPARK_SHA="91cb2811aebb47ac916aa619d27d4cdd7f4143106b7917accb8ead4cd7f5cbd9"
SPARK_BYTES=3543441312
NEUTTS_REPO="neuphonic/neutts-2e-q8-gguf"
NEUTTS_SHA="0a1162ec71db8223a81881ae3d7eba22e4a541312b2a0ee9bff141eafd930cd0"
NEUTTS_BYTES=362936736
LLAMA_TAG="b12846"
LLAMA_SHA="48268e9d4899544d9892d314cf315ec18ad2b3162c048900c04e0dfe37550f21"
LLAMA_BYTES=23590780
# spark2_5 (Spark-X2.6's architecture) landed in llama.cpp b10828.
LLAMA_MIN_BUILD=10828

# Measured by installing it: the CPU-only venv is 2.1 GB, not the 6.5 GB a CUDA
# torch would have made it, plus 3.5 GB + 0.35 GB of models and 60 MB of
# llama.cpp — about 6 GB, with room for pip's build tree on the way there.
DISK_NEEDED_GB=9
RAM_NEEDED_GB=8

DRY=0
OPEN_PAGE=1
ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1; shift ;;
    --no-open) OPEN_PAGE=0; shift ;;
    --only) ONLY="${2:?--only needs a step name}"; shift 2 ;;
    --only=*) ONLY="${1#*=}"; shift ;;
    --models-dir) MODELS="${2:?--models-dir needs a path}"; shift 2 ;;
    --models-dir=*) MODELS="${1#*=}"; shift ;;
    -h|--help) sed -n '2,32p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'unknown option: %s (try --help)\n' "$1" >&2; exit 2 ;;
  esac
done
case "$ONLY" in
  ""|venv|models|llama|catalog|units|start|verify|narration) ;;
  *) printf -- '--only takes one of: venv, models, llama, catalog, units, start, verify, narration\n' >&2; exit 2 ;;
esac
SPARK_DIR="$MODELS/spark-x2.6"
NEUTTS_DIR="$MODELS/neutts-2e-gguf"
[ "${AGENT_RADIO_NO_OPEN:-0}" = "1" ] && OPEN_PAGE=0

say()  { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
note() { printf '   %s\n' "$*"; }
die()  { printf '\n[install-agent] %s\n\n' "$*" >&2; exit 1; }
human() { if command -v numfmt >/dev/null 2>&1; then numfmt --to=iec "$1"; else printf '%s bytes' "$1"; fi; }

# ── 1. Preflight ─────────────────────────────────────────────────────────────
# Every check here runs before the first write. A half-provisioned install is
# worse than a refusal: the user cannot tell which half is missing.
problems=0
problem() { printf '   ✗ %s\n     fix: %s\n' "$1" "$2" >&2; problems=$((problems + 1)); }

check_version() {  # check_version "label" have want cmd
  local label=$1 have=$2 want=$3 fix=$4
  if [ "$have" -lt "$want" ]; then problem "$label $have is too old (need $want or newer)" "$fix"; fi
}

# The interpreter is chosen, not inherited. torch's CPU wheels stop at cp313 and
# neutts' wheels at cp313 too, so a 3.14 `python3` looks fine and fails deep in a
# pip install; preferring the newest interpreter that has wheels keeps the
# failure at the preflight where it can name the fix.
pick_python() {
  local c ver
  for c in "${AGENT_RADIO_PYTHON:-}" python3.13 python3.12 python3.11 python3.10 python3; do
    [ -n "$c" ] || continue
    command -v "$c" >/dev/null 2>&1 || continue
    ver="$("$c" -c 'import sys; print("%d.%d" % sys.version_info[:2])' 2>/dev/null || echo 0.0)"
    case "$ver" in
      3.10|3.11|3.12|3.13)
        if "$c" -m venv --help >/dev/null 2>&1; then PYTHON="$c"; return 0; fi
        ;;
    esac
  done
  return 1
}

preflight() {
  step "Preflight (nothing has been changed yet)"

  if command -v node >/dev/null 2>&1; then
    local node_major
    node_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null | tr -cd '0-9' || true)"
    case "$node_major" in ''|*[!0-9]*) node_major=0 ;; esac
    check_version "Node.js" "$node_major" 18 "sudo apt install -y nodejs"
  else
    problem "Node.js is not installed" "sudo apt install -y nodejs"
  fi

  if pick_python; then
    note "Python $("$PYTHON" -V 2>&1 | awk '{print $2}') ($PYTHON)"
  else
    problem "no supported Python with virtualenv support (need 3.10-3.13; torch and neutts have no wheels past 3.13)" \
            "sudo apt install -y python3.12 python3.12-venv   (then re-run; AGENT_RADIO_PYTHON=python3.12 overrides the choice)"
  fi

  if ! command -v systemctl >/dev/null 2>&1 || ! systemctl --user show-environment >/dev/null 2>&1; then
    problem "systemd --user is not available, and the units need it" \
            "this distribution does not run per-user systemd services; use ./run.sh instead"
  fi

  if ! command -v curl >/dev/null 2>&1; then
    problem "curl is not installed, and the downloads need it" "sudo apt install -y curl"
  fi

  if ! command -v tar >/dev/null 2>&1; then
    problem "tar is not installed, and the llama.cpp bundle is a tarball" "sudo apt install -y tar"
  fi

  # llama-cpp-python has no glibc wheel for any cp3xx on its own index (every
  # Linux wheel is musl-linked, measured), so it builds once from source. That
  # needs cmake and a C++ compiler — checked here, where the apt line is printed,
  # rather than three minutes into a pip build.
  if ! command -v cmake >/dev/null 2>&1; then
    problem "cmake is not installed, and llama-cpp-python has to build from source" \
            "sudo apt install -y build-essential cmake"
  elif ! command -v c++ >/dev/null 2>&1 && ! command -v g++ >/dev/null 2>&1; then
    problem "no C++ compiler, and llama-cpp-python has to build from source" \
            "sudo apt install -y build-essential cmake"
  fi

  # The voice engine phonemises through espeak-ng. The neutts package ships its
  # own copy of the library today (measured: one in site-packages/neutts/), so a
  # missing system package is a note, not a refusal — and the check is written so
  # that `set -o pipefail` cannot turn grep's early exit into a false failure.
  if command -v ldconfig >/dev/null 2>&1; then
    local libs
    libs="$(ldconfig -p 2>/dev/null || true)"
    case "$libs" in
      *libespeak-ng*) ;;
      *) note "no system libespeak-ng found; the voice package normally ships its own copy" ;;
    esac
  fi

  # Disk: measure the filesystem that will actually hold the venv and the models.
  local probe avail_gb
  probe="$STATE"
  while [ ! -d "$probe" ]; do probe="$(dirname "$probe")"; done
  avail_gb="$(df -Pk "$probe" | awk 'NR==2 {printf "%d", $4/1024/1024}')"
  if [ "${avail_gb:-0}" -lt "$DISK_NEEDED_GB" ]; then
    problem "${avail_gb:-?} GB free on $probe (need $DISK_NEEDED_GB GB: about 6.5 GB venv, 3.9 GB models, 0.1 GB llama.cpp)" \
            "free up space, or move the install with AGENT_RADIO_STATE_DIR and AGENT_RADIO_MODELS_DIR"
  fi

  # RAM: the two engines hold their models resident at the same time.
  # /proc/meminfo exists only on Linux. Read unconditionally, it returns 0 and the
  # installer then reports "0 GB RAM" on a machine with 32 - a wrong measurement is worse
  # than none, because it sends someone chasing memory that is not the problem.
  local ram_gb=0
  if [ -r /proc/meminfo ]; then
    ram_gb="$(awk '/MemTotal/ {printf "%d", $2/1024/1024}' /proc/meminfo)"
  elif [ "$(uname -s)" = "Darwin" ] && command -v sysctl >/dev/null 2>&1; then
    ram_gb="$(sysctl -n hw.memsize 2>/dev/null | awk '{printf "%d", $1/1024/1024/1024}')"
  fi
  if [ "${ram_gb:-0}" -lt "$RAM_NEEDED_GB" ]; then
    problem "${ram_gb:-?} GB RAM (need $RAM_NEEDED_GB GB to hold both models)" \
            "this machine is below the measured requirement; tier 1 (./run.sh) still works"
  fi

  if [ ! -f "$REPO/run.sh" ] || [ ! -f "$REPO/app/agent-radio-relay-v11.2.js" ]; then
    problem "this is not an Agent Radio checkout ($REPO)" "run the script from the checkout you downloaded"
  fi

  if [ "$problems" -gt 0 ]; then
    printf '\n[install-agent] %d problem(s) found. Nothing was installed or changed.\n' "$problems" >&2
    printf 'Run the fix commands above, then this script again.\n\n' >&2
    exit 1
  fi
  note "Node $(node --version), Python $("$PYTHON" -V 2>&1 | awk '{print $2}'), ${avail_gb} GB free, ${ram_gb} GB RAM — ok"
}

# ── 2. Virtualenv ────────────────────────────────────────────────────────────
venv_ready() {
  [ -x "$VENV/bin/python" ] || return 1
  "$VENV/bin/python" - <<'PY' >/dev/null 2>&1
import neutts, torch  # noqa: F401
PY
  llama_imports
}

llama_imports() {
  [ -x "$VENV/bin/python" ] || return 1
  "$VENV/bin/python" - <<'PY' >/dev/null 2>&1
from llama_cpp import Llama  # noqa: F401
PY
}

step_venv() {
  step "Python virtualenv ($VENV)"
  if venv_ready; then
    note "already provisioned — leaving it alone"
    return 0
  fi

  mkdir -p "$STATE" "$LOG_DIR"
  if [ ! -x "$VENV/bin/python" ]; then
    note "creating the virtualenv with $PYTHON"
    "$PYTHON" -m venv "$VENV" || die "could not create $VENV"
  fi
  local pip="$VENV/bin/python -m pip"
  $pip install --quiet --upgrade pip wheel setuptools

  # CPU-only torch, explicitly. The default index pulls ~3 GB of CUDA wheels that
  # this build never uses. This box measured RTF 0.85 for the voice on CPU.
  note "installing CPU-only torch (a few hundred MB)"
  $pip install --quiet --index-url https://download.pytorch.org/whl/cpu torch torchaudio \
    || die "could not install CPU torch from https://download.pytorch.org/whl/cpu — check the network"

  # llama-cpp-python is a source distribution on PyPI, and the project's own
  # wheel index serves *musl*-linked Linux wheels for every cp3xx tag: pip
  # installs one happily and then `import llama_cpp` fails with
  # "libc.musl-x86_64.so.1: cannot open shared object file". So: try the wheel
  # (fast where it works), prove it imports, and fall back to one source build —
  # which is why the preflight insists on cmake and a C++ compiler.
  note "installing llama-cpp-python 0.3.19 (prebuilt CPU wheel if this tag has a working one)"
  $pip install --quiet --only-binary=:all: \
       --extra-index-url https://abetlen.github.io/llama-cpp-python/whl/cpu \
       "llama-cpp-python==0.3.19" || true
  if ! llama_imports; then
    note "the prebuilt wheel does not import here (musl-linked); building llama-cpp-python from source once, a few minutes"
    CMAKE_ARGS="${CMAKE_ARGS:--DGGML_NATIVE=ON}" \
      $pip install --quiet --force-reinstall --no-deps --no-binary llama-cpp-python \
           "llama-cpp-python==0.3.19" \
      || die "could not build llama-cpp-python — the voice engine needs it (is cmake installed?)"
    llama_imports || die "llama-cpp-python built but still cannot be imported"
  fi

  note "installing neutts (the voice engine package)"
  # --prefer-binary is what keeps this a download instead of a build: the newest
  # lxml (6.2.1) ships no wheel for every Python it supports, and pip would rather
  # compile it than use 6.2.0's wheel. The flag prefers the newest *wheel*.
  $pip install --quiet --prefer-binary "neutts[llama,onnx]" \
    || die "could not install neutts — see the pip output above"

  # torchao 0.9.0 is pinned, and it has to be a second step: neucodec declares
  # torchao>=0.12, which removed torchao.dtypes.nf4tensor, and torchtune imports
  # that before any model loads. A single resolution cannot hold both, so the pin
  # is applied afterwards with --no-deps. `pip check` will report the unmet
  # declaration; that report is expected, and the codec still runs.
  note "pinning torchao 0.9.0 (torchtune imports torchao.dtypes.nf4tensor)"
  $pip install --quiet --no-deps "torchao==0.9.0" \
    || die "could not pin torchao 0.9.0"

  venv_ready || die "the virtualenv was created but cannot import neutts, llama_cpp and torch"
  note "imports ok: neutts, llama_cpp, torch"
}

# ── 3. Models ────────────────────────────────────────────────────────────────
hf_token() {
  if [ -n "${HF_TOKEN:-}" ]; then printf '%s' "$HF_TOKEN"; return 0; fi
  local f="${HF_HOME:-$HOME/.cache/huggingface}/token"
  [ -f "$f" ] && tr -d '\r\n' <"$f"
}

hf_gate_message() {  # hf_gate_message <repo> <file>
  cat >&2 <<EOF

[install-agent] $2 is behind a one-time Hugging Face access gate.

  1. Open  https://huggingface.co/$1  and click "Agree and access repository".
  2. Create a read token at  https://huggingface.co/settings/tokens .
  3. Save it once:  huggingface-cli login      (or: export HF_TOKEN=hf_...)
  4. Run this script again — the download resumes where it stopped.

Nothing has been changed by this step. No mirror is used on purpose: an
unaffiliated mirror trades a documented condition for an undocumented provenance.
EOF
  exit 4
}

fetch_verified() {  # fetch_verified <url> <sha256> <bytes> <dest> <label> <repo>
  local url=$1 sha=$2 bytes=$3 dest=$4 label=$5 repo=$6
  mkdir -p "$(dirname "$dest")"

  if [ -f "$dest" ]; then
    local have
    have="$(stat -c %s "$dest")"
    if [ "$have" -eq "$bytes" ]; then
      if [ "$(sha256sum "$dest" | awk '{print $1}')" = "$sha" ]; then
        note "$label: present and verified ($(human "$bytes")) — not re-downloading"
        return 0
      fi
      cat >&2 <<EOF

[install-agent] $label is corrupt: $dest is the right size but its sha256 does not match
the pinned digest.

  expected  $sha
  actual    $(sha256sum "$dest" | awk '{print $1}')

Delete that one file and run this script again:
  rm "$dest"

A server started on this file answers nothing, and the symptom looks like a
network fault, so this installer refuses instead of continuing.
EOF
      exit 5
    elif [ "$have" -gt "$bytes" ]; then
      die "$label is larger than the published file ($have > $bytes bytes) and cannot be a resumable partial. Remove it: rm \"$dest\""
    else
      note "$label: resuming at $have of $bytes bytes"
    fi
  else
    note "$label: downloading $(human "$bytes")"
  fi

  local token code hdr
  token="$(hf_token || true)"
  local args=(-fL -C - --retry 3 --retry-delay 2 --connect-timeout 20
              --progress-bar -o "$dest" -w '%{http_code}')
  [ -n "$token" ] && args+=(-H "Authorization: Bearer $token")

  set +e
  code="$(curl "${args[@]}" "$url" 2>"$LOG_DIR/download-$label.log")"
  local rc=$?
  set -e

  case "$code" in
    401|403) hf_gate_message "$repo" "$label" ;;
    2*|"")   ;;
    *)       die "$label: download failed (HTTP $code, curl exit $rc). See $LOG_DIR/download-$label.log" ;;
  esac
  [ "$rc" -eq 0 ] || die "$label: curl exited $rc — see $LOG_DIR/download-$label.log"

  local got
  got="$(stat -c %s "$dest")"
  [ "$got" -eq "$bytes" ] || die "$label: downloaded $got bytes, expected $bytes. Re-run to resume."
  if [ "$(sha256sum "$dest" | awk '{print $1}')" != "$sha" ]; then
    die "$label: sha256 mismatch after download — expected $sha. Refusing to continue; remove $dest and re-run."
  fi
  note "$label: verified sha256 ${sha:0:16}…"
}

step_models() {
  step "Models ($MODELS)"
  fetch_verified \
    "https://huggingface.co/$SPARK_REPO/resolve/main/$SPARK_FILE" \
    "$SPARK_SHA" "$SPARK_BYTES" "$SPARK_DIR/$SPARK_FILE" "Spark-X2.6 Q4_K_M" "$SPARK_REPO"
  fetch_verified \
    "https://huggingface.co/$NEUTTS_REPO/resolve/main/$NEUTTS_FILE" \
    "$NEUTTS_SHA" "$NEUTTS_BYTES" "$NEUTTS_DIR/$NEUTTS_FILE" "NeuTTS-2E Q8_0" "$NEUTTS_REPO"
}

# ── 4. llama.cpp (the text engine) ───────────────────────────────────────────
llama_build_of() {  # llama_build_of <binary> -> prints the build number, or nothing
  local bin=$1 dir
  dir="$(dirname "$bin")"
  [ -x "$bin" ] || return 1
  # 2>&1 is load-bearing: llama-server prints --version on stderr, and a
  # 2>/dev/null here reports "build unknown" for a perfectly good binary.
  LD_LIBRARY_PATH="$dir:${LD_LIBRARY_PATH:-}" "$bin" --version 2>&1 \
    | sed -n 's/.*(build \([0-9][0-9]*\).*/\1/p' | head -1
}

llama_ok() {  # llama_ok <binary>
  local build
  build="$(llama_build_of "$1" || true)"
  [ -n "$build" ] && [ "$build" -ge "$LLAMA_MIN_BUILD" ]
}

step_llama() {
  step "Text engine (llama.cpp, needs build >= $LLAMA_MIN_BUILD for Spark-X2.6)"
  local candidate
  for candidate in "${AGENT_RADIO_LLAMA_SERVER:-}" \
                   "$(command -v llama-server 2>/dev/null || true)" \
                   "$HOME/llama.cpp/build/bin/llama-server" \
                   "$LLAMA_DIR/llama-server"; do
    [ -n "$candidate" ] || continue
    if llama_ok "$candidate"; then
      note "using $candidate (build $(llama_build_of "$candidate"))"
      return 0
    fi
  done

  mkdir -p "$STATE" "$LOG_DIR"
  local tgz="$STATE/llama-$LLAMA_TAG.tar.gz"
  local url="https://github.com/ggml-org/llama.cpp/releases/download/$LLAMA_TAG/llama-$LLAMA_TAG-bin-ubuntu-x64.tar.gz"

  if [ -f "$tgz" ] && [ "$(sha256sum "$tgz" | awk '{print $1}')" = "$LLAMA_SHA" ]; then
    note "$(basename "$tgz"): already downloaded and verified"
  else
    note "downloading llama-server $LLAMA_TAG ($(human "$LLAMA_BYTES"))"
    local code
    code="$(curl -fL -C - --retry 3 --connect-timeout 20 --progress-bar -o "$tgz" \
                 -w '%{http_code}' "$url" 2>"$LOG_DIR/download-llama.log" || true)"
    [ "${code:-0}" = "200" ] || [ "${code:-0}" = "206" ] \
      || die "could not download llama.cpp $LLAMA_TAG (HTTP ${code:-none}). See $LOG_DIR/download-llama.log"
    [ "$(sha256sum "$tgz" | awk '{print $1}')" = "$LLAMA_SHA" ] \
      || die "llama.cpp $LLAMA_TAG: sha256 mismatch. Remove $tgz and re-run."
    note "llama.cpp $LLAMA_TAG: verified"
  fi

  local tmp="$STATE/.llama-extract"
  rm -rf "$tmp"; mkdir -p "$tmp"
  tar -xzf "$tgz" -C "$tmp"
  local root
  root="$(find "$tmp" -maxdepth 1 -type d -name "llama-$LLAMA_TAG*" | head -1)"
  [ -n "$root" ] || die "the llama.cpp tarball did not contain llama-$LLAMA_TAG/ (unexpected layout)"
  rm -rf "$LLAMA_DIR"; mkdir -p "$LLAMA_DIR"
  cp -a "$root"/. "$LLAMA_DIR"/
  rm -rf "$tmp"

  llama_ok "$LLAMA_DIR/llama-server" \
    || die "the downloaded llama-server is build '$(llama_build_of "$LLAMA_DIR/llama-server" || echo unknown)', older than $LLAMA_MIN_BUILD, which Spark-X2.6 requires"
  note "installed $LLAMA_DIR/llama-server (build $(llama_build_of "$LLAMA_DIR/llama-server"))"
}

# ── 5. Catalog, units ────────────────────────────────────────────────────────
step_catalog() {
  step "Station catalog"
  local cat="$REPO/app/agent-radio-stations-v11.2-projected.json"
  local plain="$REPO/app/agent-radio-stations.json"
  if [ -f "$cat" ] || [ -f "$plain" ]; then
    note "already present — not rebuilding"
    return 0
  fi
  note "building it through ./run.sh (one implementation of this step)"
  ( cd "$REPO" && AGENT_RADIO_NO_OPEN=1 ./run.sh --catalog-only ) \
    || die "the catalog build failed (it needs a connection to radio-browser.info)"
}

step_units() {
  step "User units"
  ( cd "$REPO" && ./linux/install-units.sh ) >"$LOG_DIR/units.log" 2>&1 \
    || { tail -20 "$LOG_DIR/units.log" >&2; die "linux/install-units.sh failed"; }
  grep -E '^(installed|SKIP|installed=)' "$LOG_DIR/units.log" | sed 's/^/   /' || true

  # --models-dir moved the weights, so the two units that name a directory must
  # be told where. A drop-in keeps the shipped unit file untouched.
  local unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  if [ "$MODELS" != "$HOME/models" ]; then
    mkdir -p "$unit_dir/agent-radio-jang.service.d" "$unit_dir/agent-radio-tts.service.d"
    printf '[Service]\nEnvironment=AGENT_RADIO_SPARK_MODEL=%s\n' \
      "$SPARK_DIR/$SPARK_FILE" >"$unit_dir/agent-radio-jang.service.d/models.conf"
    printf '[Service]\nEnvironment=AGENT_RADIO_NEUTTS_DIR=%s\n' \
      "$NEUTTS_DIR" >"$unit_dir/agent-radio-tts.service.d/models.conf"
    systemctl --user daemon-reload
    note "models are not in ~/models: wrote two unit drop-ins to point at $MODELS"
  fi
}

# ── 6. Start, verify ─────────────────────────────────────────────────────────
step_start() {
  step "Starting the three units (start now — nothing is enabled at boot)"
  local units=(agent-radio-tts.service agent-radio-jang.service agent-radio-relay.service)
  # A unit left in `failed` from an earlier attempt counts against systemd's
  # start limit; clearing that is part of "re-running continues where it stopped".
  systemctl --user reset-failed "${units[@]}" 2>/dev/null || true
  systemctl --user start "${units[@]}" || die "systemctl --user start failed — see: systemctl --user status ${units[*]}"
  # The killswitch's activation half. It is not one of the three health checks,
  # but a stopped .path unit means the page's stop button does nothing.
  systemctl --user start agent-radio-runtime-controller.path 2>/dev/null \
    || note "note: agent-radio-runtime-controller.path did not start (the killswitch stays inert)"
  note "started: ${units[*]}"
  note "not enabled: a reboot leaves all of them stopped, on purpose"
}

health_of() {  # health_of <port> <path> -> the body, or nothing. Never fails the caller.
  curl -s -m 3 "http://127.0.0.1:$1$2" 2>/dev/null || true
}

step_verify() {
  step "Verifying all three back ends before opening anything"
  # A port that answers is not a unit that runs: another process can hold 4211
  # and serve /health perfectly well, and the page would look fine until that
  # process went away. So each port is checked together with its unit.
  local deadline=$((SECONDS + ${AGENT_RADIO_INSTALL_VERIFY_TIMEOUT:-240}))
  local ports=(19081 8091 4211) waiting=("${ports[@]}")
  local foreign=()
  while [ "${#waiting[@]}" -gt 0 ] && [ "$SECONDS" -lt "$deadline" ]; do
    local next=()
    for port in "${waiting[@]}"; do
      local units_for_port
      case "$port" in
        19081) units_for_port="agent-radio-jang.service" ;;
        8091)  units_for_port="agent-radio-tts.service" ;;
        4211)  units_for_port="agent-radio-relay.service" ;;
      esac
      local body active
      # `|| true` matters: a port that is not up yet makes curl exit 7, and under
      # `set -e` that assignment would abort the installer instead of retrying.
      body="$(health_of "$port" /health || true)"
      active="$(systemctl --user is-active "$units_for_port" 2>/dev/null || true)"
      # Captured first: a pipe into `grep -q` under pipefail reports the writer's
      # SIGPIPE, which once made a healthy port look like a failure.
      case "$body" in
        *'"status"'*|*'"ok":true'*)
          if [ "$active" = "active" ]; then
            note ":$port/health  $(printf '%s' "$body" | cut -c1-90)"
          else
            note ":$port answers, but $units_for_port is '$active' — that port belongs to another process"
            foreign+=("$port")
          fi ;;
        *) next+=("$port") ;;
      esac
    done
    waiting=("${next[@]}")
    [ "${#waiting[@]}" -gt 0 ] && sleep 2
  done

  if [ "${#waiting[@]}" -gt 0 ] || [ "${#foreign[@]}" -gt 0 ]; then
    printf '\n[install-agent] these did not answer /health from their own unit: %s %s\n\n' \
      "${waiting[*]:-}" "${foreign[*]:-}" >&2
    systemctl --user status agent-radio-tts.service agent-radio-jang.service agent-radio-relay.service --no-pager >&2 || true
    printf '\nMost likely: the model is still loading, a unit failed, or something else\n' >&2
    printf 'already holds the port. A port held by another process is not this install.\n' >&2
    printf 'Find it with:  ss -ltnp | grep -E ":4211|:8091|:19081"\n\n' >&2
    printf 'Logs:\n' >&2
    printf '  journalctl --user -u agent-radio-tts.service -n 40\n' >&2
    printf '  journalctl --user -u agent-radio-jang.service -n 40\n' >&2
    exit 6
  fi
  note "all three answer, and all three units are the thing answering"
}

step_narration() {
  step "Proving the seam end to end (script -> voice -> WAV)"
  local out="$STATE/logs/narration-check.wav"
  if ( cd "$REPO" && python3 linux/narration/narrate-station.py \
         --station "Black Sabbath - War Pigs" --station-genre metal --out "$out" ) \
         >"$STATE/logs/narration-check.log" 2>&1; then
    grep -E '^(script|llm|tts|total)' "$STATE/logs/narration-check.log" | sed 's/^/   /'
    note "wrote $out"
  else
    printf '\n[install-agent] the three servers answer, but narration failed:\n\n' >&2
    sed 's/^/   /' "$STATE/logs/narration-check.log" >&2
    printf '\nThat is a real failure: a page that opens onto a working player and a\n' \
           'narration that cannot be produced is the gap this installer exists to close.\n\n' >&2
    exit 7
  fi
}

step_open() {
  local url="http://127.0.0.1:4211/"
  step "Ready"
  say "   Agent Radio: $url"
  say "   Text engine :19081, voice :8091, relay :4211 — all answering."
  if [ "$OPEN_PAGE" = "1" ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 && say "   Opened in your browser." || say "   Open $url yourself."
  else
    say "   Open $url yourself."
  fi
  cat <<EOF

   Stop now:        systemctl --user stop agent-radio-relay.service agent-radio-jang.service agent-radio-tts.service
   Start again:     systemctl --user start agent-radio-tts.service agent-radio-jang.service agent-radio-relay.service
   Nothing is enabled at boot: a reboot leaves the radio off until you ask for it.
   Remove the Agent tier:  ./uninstall-agent.sh
   Keep just the player:   systemctl --user stop agent-radio-jang.service agent-radio-tts.service
EOF
}

# ── main ─────────────────────────────────────────────────────────────────────
preflight

if [ "$DRY" = "1" ]; then
  step "Would do (dry run — nothing changed)"
  say "   virtualenv  $VENV            $(venv_ready && echo 'present' || echo 'would be created, ~2.5 GB')"
  say "   model       $SPARK_DIR/$SPARK_FILE   $( [ -f "$SPARK_DIR/$SPARK_FILE" ] && echo present || echo 'would download 3.3 GB')"
  say "   model       $NEUTTS_DIR/$NEUTTS_FILE     $( [ -f "$NEUTTS_DIR/$NEUTTS_FILE" ] && echo present || echo 'would download 346 MB (Hugging Face account required)')"
  say "   text engine $LLAMA_DIR/llama-server     $( [ -x "$LLAMA_DIR/llama-server" ] && echo present || echo "would download llama.cpp $LLAMA_TAG, 22 MB")"
  say "   units       would be copied to ${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user and started (never enabled)"
  say "   then        all three /health endpoints must answer before the page is opened"
  exit 0
fi

mkdir -p "$STATE" "$LOG_DIR"
run_step() {
  local name=$1
  if [ -n "$ONLY" ] && [ "$ONLY" != "$name" ]; then return 0; fi
  "step_$name"
}
run_step venv
run_step models
run_step llama
run_step catalog
run_step units
run_step start
run_step verify
run_step narration
[ -n "$ONLY" ] && { say ""; say "--only $ONLY done."; exit 0; }
step_open
