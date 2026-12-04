#!/usr/bin/env bash
# Print whether the bundled processes are running.
set -Eeuo pipefail
BASE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
RUN_DIR="$BASE_DIR/run"

show() {
  local name="$1" file="$2" pid
  if [[ ! -f "$file" ]]; then
    echo "$name: stopped"
    return
  fi
  pid="$(cat "$file" 2>/dev/null || true)"
  if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
    echo "$name: running (pid $pid)"
  else
    echo "$name: stopped (stale pid file)"
  fi
}

show icode-api "$RUN_DIR/api.pid"
show icodelet "$RUN_DIR/host.pid"
