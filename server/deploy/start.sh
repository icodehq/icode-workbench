#!/usr/bin/env bash
# Start icode-api and (optionally) a local icodelet host.
set -Eeuo pipefail
umask 077

BASE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${ICODE_ENV_FILE:-$BASE_DIR/icode.env}"
if [[ -f "$ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  set -a
  . "$ENV_FILE"
  set +a
fi

API_BIN="$BASE_DIR/bin/icode-api"
HOST_BIN="$BASE_DIR/bin/icodelet"
RUN_DIR="$BASE_DIR/run"
LOG_DIR="$BASE_DIR/logs"
DATA_DIR="${ICODE_DATA_DIR:-$BASE_DIR/data/api}"
HOST_DATA_DIR="${ICODE_HOST_DATA_DIR:-$BASE_DIR/data/host}"
LISTEN="${ICODE_LISTEN:-127.0.0.1:8787}"
START_HOST="${ICODE_START_HOST:-1}"
FOREGROUND="${ICODE_FOREGROUND:-0}"
HOST_NAME="${ICODE_HOST_NAME:-$(hostname 2>/dev/null || echo icode-host)}"
HOST_API_URL="${ICODE_HOST_API_URL:-}"
API_CA_FILE="${ICODE_API_CA:-}"
TLS_CERT="${ICODE_TLS_CERT:-}"
TLS_KEY="${ICODE_TLS_KEY:-}"
COOKIE_SECURE="${ICODE_COOKIE_SECURE:-}"
ENROLL_TOKEN_ENV="${ICODE_HOST_ENROLL_TOKEN:-}"
PUBLIC_URL="${ICODE_PUBLIC_URL:-}"

CONTEXT="${ICODE_CONTEXT_PATH:-/}"
[[ "$CONTEXT" != /* ]] && CONTEXT="/$CONTEXT"
CONTEXT="${CONTEXT%/}"
[[ "$CONTEXT" == "/" ]] && CONTEXT=""

PORT="${LISTEN##*:}"
[[ "$PORT" =~ ^[0-9]+$ ]] || { echo "cannot read a port from ICODE_LISTEN=$LISTEN" >&2; exit 1; }

mkdir -p "$DATA_DIR" "$HOST_DATA_DIR" "$RUN_DIR" "$LOG_DIR"
chmod 700 "$DATA_DIR" "$HOST_DATA_DIR" "$RUN_DIR" 2>/dev/null || true

api_pid=""
host_pid=""

running() {
  local file="$1"
  [[ -f "$file" ]] || return 1
  local pid
  pid="$(cat "$file" 2>/dev/null || true)"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null
}

if running "$RUN_DIR/api.pid"; then
  echo "icode-api is already running (pid $(cat "$RUN_DIR/api.pid")); run ./stop.sh first." >&2
  exit 1
fi
if [[ "$START_HOST" == "1" ]] && running "$RUN_DIR/host.pid"; then
  echo "icodelet is already running (pid $(cat "$RUN_DIR/host.pid")); run ./stop.sh first." >&2
  exit 1
fi

API_SCHEME="http"
API_CURL_FLAGS=(-fsS)
API_ARGS=(run --listen "$LISTEN" --data-dir "$DATA_DIR" --context-path "${CONTEXT:-/}")
if [[ -n "$TLS_CERT" || -n "$TLS_KEY" ]]; then
  if [[ -z "$TLS_CERT" || -z "$TLS_KEY" ]]; then
    echo "ICODE_TLS_CERT and ICODE_TLS_KEY must be set together." >&2
    exit 1
  fi
  API_SCHEME="https"
  API_CURL_FLAGS+=(-k)
  API_ARGS+=(--tls-cert "$TLS_CERT" --tls-key "$TLS_KEY")
else
  API_ARGS+=(--insecure-dev)
fi
if [[ -n "$TLS_CERT" || "$COOKIE_SECURE" == "1" || "$COOKIE_SECURE" == "true" ]]; then
  API_ARGS+=(--cookie-secure)
fi
if [[ -z "$HOST_API_URL" ]]; then
  HOST_API_URL="$API_SCHEME://127.0.0.1:$PORT$CONTEXT"
fi

enroll_token=""
if [[ "$START_HOST" == "1" && ! -f "$HOST_DATA_DIR/host.json" ]]; then
  if [[ -n "$ENROLL_TOKEN_ENV" ]]; then
    enroll_token="$ENROLL_TOKEN_ENV"
  else
    echo "Minting a one-time enrollment token for the local host..."
    if ! enroll_token="$("$API_BIN" enrollment-token --data-dir "$DATA_DIR" --ttl 15m --label "local host")"; then
      echo "Could not mint an enrollment token." >&2
      exit 1
    fi
    if [[ -z "$enroll_token" ]]; then
      echo "Enrollment token command returned an empty token." >&2
      exit 1
    fi
  fi
fi

echo "Starting icode-api on $LISTEN (context path: ${CONTEXT:-/})..."
nohup "$API_BIN" "${API_ARGS[@]}" >>"$LOG_DIR/api.log" 2>&1 &
api_pid=$!
echo "$api_pid" >"$RUN_DIR/api.pid"

health_url="$API_SCHEME://127.0.0.1:$PORT$CONTEXT/v1/health"
healthy=0
for _ in $(seq 1 80); do
  if ! kill -0 "$api_pid" 2>/dev/null; then
    echo "icode-api exited during startup. Last log lines:" >&2
    tail -n 20 "$LOG_DIR/api.log" >&2 || true
    rm -f "$RUN_DIR/api.pid"
    exit 1
  fi
  if command -v curl >/dev/null 2>&1; then
    if curl "${API_CURL_FLAGS[@]}" "$health_url" >/dev/null 2>&1; then
      healthy=1
      break
    fi
  else
    sleep 1
    healthy=1
    break
  fi
  sleep 0.5
done
if [[ "$healthy" != "1" ]]; then
  echo "icode-api did not become healthy at $health_url. Last log lines:" >&2
  tail -n 20 "$LOG_DIR/api.log" >&2 || true
  exit 1
fi

if [[ "$START_HOST" == "1" ]]; then
  if [[ ! -f "$HOST_DATA_DIR/host.json" ]]; then
    echo "Enrolling local host $HOST_NAME with $HOST_API_URL..."
    ENROLL_ARGS=(enroll --api "$HOST_API_URL" --token "$enroll_token" --name "$HOST_NAME" --data-dir "$HOST_DATA_DIR")
    if [[ -n "$API_CA_FILE" ]]; then
      ENROLL_ARGS+=(--api-ca "$API_CA_FILE")
    fi
    if [[ "$API_SCHEME" == "http" ]]; then
      ENROLL_ARGS+=(--insecure-dev)
    fi
    if ! "$HOST_BIN" "${ENROLL_ARGS[@]}" >>"$LOG_DIR/host-enroll.log" 2>&1; then
      echo "Host enrollment failed. Last log lines:" >&2
      tail -n 20 "$LOG_DIR/host-enroll.log" >&2 || true
      kill -TERM "$api_pid" 2>/dev/null || true
      rm -f "$RUN_DIR/api.pid"
      exit 1
    fi
    enroll_token=""
  fi
  HOST_ARGS=(run --data-dir "$HOST_DATA_DIR")
  if [[ -n "$API_CA_FILE" ]]; then
    HOST_ARGS+=(--api-ca "$API_CA_FILE")
  fi
  if [[ "$API_SCHEME" == "http" ]]; then
    HOST_ARGS+=(--insecure-dev)
  fi
  echo "Starting icodelet..."
  nohup "$HOST_BIN" "${HOST_ARGS[@]}" >>"$LOG_DIR/host.log" 2>&1 &
  host_pid=$!
  echo "$host_pid" >"$RUN_DIR/host.pid"
  sleep 1
  if ! kill -0 "$host_pid" 2>/dev/null; then
    echo "Warning: icodelet exited during startup. Check $LOG_DIR/host.log." >&2
    rm -f "$RUN_DIR/host.pid"
    host_pid=""
  fi
fi

show() {
  local base="${PUBLIC_URL:-$API_SCHEME://127.0.0.1:$PORT$CONTEXT}"
  base="${base%/}"
  echo
  echo "iCode is starting."
  echo "  Web UI:       ${base:-$API_SCHEME://127.0.0.1:$PORT}/"
  echo "  Setup token:  $DATA_DIR/admin.token"
  echo "  Logs:         $LOG_DIR"
  echo "  Stop:         $BASE_DIR/stop.sh"
}

if [[ "$FOREGROUND" == "1" ]]; then
  stop_children() {
    trap - INT TERM
    [[ -n "$host_pid" ]] && kill -TERM "$host_pid" 2>/dev/null || true
    [[ -n "$api_pid" ]] && kill -TERM "$api_pid" 2>/dev/null || true
    wait 2>/dev/null || true
    rm -f "$RUN_DIR/api.pid" "$RUN_DIR/host.pid"
    exit 0
  }
  trap stop_children INT TERM
  show
  wait
else
  show
fi
