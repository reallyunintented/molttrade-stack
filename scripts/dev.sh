#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="$REPO_ROOT/.local/local-manifest.json"

WITH_TAKER=false
FORCE_BOOTSTRAP=false

for arg in "$@"; do
  case "$arg" in
    --with-taker) WITH_TAKER=true ;;
    --bootstrap) FORCE_BOOTSTRAP=true ;;
    *) echo "Unknown argument: $arg" >&2; exit 1 ;;
  esac
done

CYAN='\033[0;36m'
MAGENTA='\033[0;35m'
BLUE='\033[0;34m'
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m'

tag() {
  local color="$1"
  local label="$2"
  while IFS= read -r line; do
    printf "${color}[%s]${NC} %s\n" "$label" "$line"
  done
}

PIDS=()
LAST_PID=""

cleanup() {
  echo ""
  echo "Shutting down..."
  for pid in "${PIDS[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  echo "Done."
}
trap cleanup INT TERM EXIT

if [[ "$FORCE_BOOTSTRAP" == "true" ]] || [[ ! -f "$MANIFEST" ]]; then
  rm -f "$REPO_ROOT/relayer/relayer.local.db" \
    "$REPO_ROOT/relayer/relayer.local.db-shm" \
    "$REPO_ROOT/relayer/relayer.local.db-wal" \
    "$REPO_ROOT/services/network/network.local.db" \
    "$REPO_ROOT/services/network/network.local.db-shm" \
    "$REPO_ROOT/services/network/network.local.db-wal" \
    "$REPO_ROOT/bots/taker/.taker-state.json" \
    "$REPO_ROOT/bots/taker/.taker-state.json.tmp" \
    "$REPO_ROOT/runtime/daemon/.daemon-state.json" \
    "$REPO_ROOT/runtime/daemon/.daemon-state.json.tmp" \
    "$REPO_ROOT/runtime/daemon/.daemon-audit.jsonl"
  echo -e "${YELLOW}[dev]${NC} Running bootstrap..."
  (cd "$REPO_ROOT/relayer" && npm run local:bootstrap)
  echo -e "${YELLOW}[dev]${NC} Bootstrap complete."
else
  echo -e "${YELLOW}[dev]${NC} Manifest found - skipping bootstrap. Use --bootstrap to force."
fi

if [[ ! -f "$MANIFEST" ]]; then
  echo "Bootstrap did not produce $MANIFEST" >&2
  exit 1
fi

echo -e "${YELLOW}[dev]${NC} Seeding services/network local data..."
(cd "$REPO_ROOT/services/network" && DOTENV_CONFIG_PATH=.env.local npm run local:seed >/dev/null)

read_port() {
  local key="$1"
  node -e "const m=require('$MANIFEST'); process.stdout.write(String(m.ports['$key']))"
}

wait_for_url() {
  local url="$1"
  local label="$2"
  local pid="${3:-}"
  local attempts="${4:-50}"
  local delay_seconds="${5:-0.2}"
  local i

  for ((i = 1; i <= attempts; i += 1)); do
    if [[ -n "$pid" ]] && ! kill -0 "$pid" 2>/dev/null; then
      echo -e "${RED}[dev]${NC} ${label} process exited before becoming ready" >&2
      exit 1
    fi
    if curl -fsS "$url" >/dev/null 2>&1; then
      return 0
    fi
    sleep "$delay_seconds"
  done

  echo -e "${RED}[dev]${NC} Timed out waiting for ${label} at ${url}" >&2
  exit 1
}

start_with_env() {
  local workdir="$1"
  local env_file="$2"
  local command="$3"
  local color="$4"
  local label="$5"

  (
    cd "$workdir"
    export DOTENV_CONFIG_PATH="$env_file"
    eval "$command"
  ) 2>&1 | tag "$color" "$label" &
  LAST_PID="$!"
  PIDS+=("$LAST_PID")
}

start_plain() {
  local workdir="$1"
  local command="$2"
  local color="$3"
  local label="$4"

  (
    cd "$workdir"
    eval "$command"
  ) 2>&1 | tag "$color" "$label" &
  LAST_PID="$!"
  PIDS+=("$LAST_PID")
}

NETWORK_PORT="$(read_port network)"
MAKER_PORT="$(read_port maker)"
RELAYER_PORT="$(read_port relayer)"
FRONTEND_PORT="$(read_port frontend)"

echo ""
echo -e "${GREEN}Starting MoltTrade dev stack${NC}"
echo -e "  network  -> http://127.0.0.1:${NETWORK_PORT}"
echo -e "  maker    -> http://127.0.0.1:${MAKER_PORT}"
echo -e "  relayer  -> http://127.0.0.1:${RELAYER_PORT}"
echo -e "  frontend -> http://127.0.0.1:${FRONTEND_PORT}"
if [[ "$WITH_TAKER" == "true" ]]; then
  echo -e "  taker    -> polling loop"
fi
echo ""

start_with_env "$REPO_ROOT/services/network" ".env.local" "npm start" "$CYAN" "network"
wait_for_url "http://127.0.0.1:${NETWORK_PORT}/health" "network" "$LAST_PID"

start_with_env "$REPO_ROOT/bots/maker" ".env.local" "npm start" "$MAGENTA" "maker"
wait_for_url "http://127.0.0.1:${MAKER_PORT}/" "maker" "$LAST_PID"

start_with_env "$REPO_ROOT/relayer" ".env.local" "npm start" "$BLUE" "relayer"
wait_for_url "http://127.0.0.1:${RELAYER_PORT}/health" "relayer" "$LAST_PID"

start_plain \
  "$REPO_ROOT/frontend" \
  "npm run dev -- --host 127.0.0.1 --port ${FRONTEND_PORT} --strictPort" \
  "$GREEN" \
  "frontend"
wait_for_url "http://127.0.0.1:${FRONTEND_PORT}" "frontend" "$LAST_PID"

if [[ "$WITH_TAKER" == "true" ]]; then
  start_with_env "$REPO_ROOT/bots/taker" ".env.local" "npm start" "$RED" "taker"
fi

wait
