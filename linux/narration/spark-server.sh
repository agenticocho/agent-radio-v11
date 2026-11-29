#!/bin/sh
# Agent Radio narration engine — the command the text unit runs (Spark-X2.6-4B, Q4_K_M GGUF).
#
# The Mac's counterpart is a JANG runner, which is not in this repository and whose build, model and
# port the launchd unit never stated. This is the Linux answer to those three facts, and it answers
# them here rather than in the unit so there is one place to change:
#
#   binary  $AGENT_RADIO_LLAMA_SERVER, else llama-server on PATH, else ~/llama.cpp/build/bin/
#   model   $AGENT_RADIO_SPARK_MODEL, else ~/models/spark-x2.6/Spark-X2.6-4B-Q4_K_M.gguf
#   port    $AGENT_RADIO_JANG_PORT, else 19081  (the port the shipped page's bridge expects)
#
# Q4_K_M and not Q8_0: measured on this box at 93.3 vs 10.7 tok/s, so Q8 is nine times slower and
# would put the narration behind the music. See linux/README.md.
#
# Native `spark2_5` support needs llama.cpp build >= b10828. An older binary exits with "unknown
# model architecture" and that is the honest failure — this wrapper does not try to work around it.
#
# Nothing here starts, stops or reconfigures anything else; the runtime controller is the only thing
# that may touch this unit.
set -eu

PORT="${AGENT_RADIO_JANG_PORT:-19081}"
MODEL="${AGENT_RADIO_SPARK_MODEL:-$HOME/models/spark-x2.6/Spark-X2.6-4B-Q4_K_M.gguf}"
CTX="${AGENT_RADIO_SPARK_CTX:-4096}"
THREADS="${AGENT_RADIO_SPARK_THREADS:-10}"
MANAGED_DIR="$HOME/.local/share/agent-radio/llama"
MANAGED_BIN="$MANAGED_DIR/llama-server"
# spark2_5, the architecture inside Spark-X2.6, landed in llama.cpp b10828.
MIN_BUILD="${AGENT_RADIO_LLAMA_MIN_BUILD:-10828}"

build_of() {  # build_of <binary> -> the llama.cpp build number, if it prints one
  # 2>&1 because llama-server writes --version to stderr.
  "$1" --version 2>&1 | sed -n 's/.*(build \([0-9][0-9]*\).*/\1/p' | head -1
}

find_binary() {
  if [ -n "${AGENT_RADIO_LLAMA_SERVER:-}" ]; then
    printf '%s' "$AGENT_RADIO_LLAMA_SERVER"
    return 0
  fi
  if command -v llama-server >/dev/null 2>&1; then
    command -v llama-server
    return 0
  fi
  # A local build is preferred when it exists: measured on this box at 94 tok/s
  # against 10-13 for the prebuilt release bundle on the same model.
  for candidate in "$HOME/llama.cpp/build/bin/llama-server" "$MANAGED_BIN" /usr/local/bin/llama-server; do
    if [ -x "$candidate" ]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}

if ! BINARY=$(find_binary); then
  echo "agent-radio-jang: cannot start: no llama-server found. Looked for:" >&2
  echo "  \$AGENT_RADIO_LLAMA_SERVER, llama-server on PATH, ~/llama.cpp/build/bin/llama-server," >&2
  echo "  $MANAGED_BIN, /usr/local/bin/llama-server" >&2
  echo "  install one without compiling:  ./install-agent.sh" >&2
  exit 3
fi

# The bundled release ships its shared libraries beside the binary, so the
# loader needs that directory; a locally built or distro binary ignores this.
BIN_DIR=$(dirname -- "$BINARY")
if [ -d "$MANAGED_DIR" ] && [ "$BIN_DIR" = "$MANAGED_DIR" ]; then
  LD_LIBRARY_PATH="$BIN_DIR${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  export LD_LIBRARY_PATH
fi

# Spark-X2.6's `spark2_5` architecture is a llama.cpp build number, not a feature
# of any library: an older binary refuses with "unknown model architecture", and
# that reads as a broken model file. Fail here, where it can be named.
BUILD=$(build_of "$BINARY" || true)
if [ -n "$BUILD" ] && [ "$BUILD" -lt "$MIN_BUILD" ]; then
  echo "agent-radio-jang: cannot start: $BINARY is llama.cpp build $BUILD, and Spark-X2.6 needs >= $MIN_BUILD" >&2
  echo "  ./install-agent.sh downloads a current prebuilt llama-server" >&2
  exit 3
fi

if [ ! -f "$MODEL" ]; then
  echo "agent-radio-jang: cannot start: model not found: $MODEL" >&2
  echo "fetch it once: huggingface-cli download XHToken/Spark-X2.6-4B-GGUF \\" >&2
  echo "  Spark-X2.6-4B-Q4_K_M.gguf --local-dir $(dirname "$MODEL")" >&2
  echo "or run:  ./install-agent.sh   (downloads and verifies it)" >&2
  exit 2
fi

# --jinja is required, not cosmetic: the chat template is what carries `enable_thinking`, and without
# a template the model spends its whole budget reasoning and returns empty content.
exec "$BINARY" -m "$MODEL" --host 127.0.0.1 --port "$PORT" -c "$CTX" -t "$THREADS" --jinja
