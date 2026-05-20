#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="$REPO_ROOT/.local/local-manifest.json"
ANVIL_PID_FILE="$REPO_ROOT/.local/anvil.pid"
DEV_LOG="${LOCAL_PRE_SHIP_DEV_LOG:-/tmp/molttrade-local-pre-ship-dev.log}"
DEV_PID=""

assert_port_free() {
  local port="$1"
  if ss -ltnH "( sport = :${port} )" 2>/dev/null | grep -q .; then
    echo "[pre-ship] port ${port} is already in use; stop the existing local stack first" >&2
    exit 1
  fi
}

wait_for_pid_exit() {
  local pid="$1"
  local attempts="${2:-20}"
  local delay_seconds="${3:-0.2}"
  local i

  for ((i = 1; i <= attempts; i += 1)); do
    if ! kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
    sleep "$delay_seconds"
  done

  return 1
}

kill_listener_on_port() {
  local port="$1"
  local pid
  pid="$(ss -ltnpH "( sport = :${port} )" 2>/dev/null | sed -n 's/.*pid=\([0-9]\+\).*/\1/p' | head -n1)"
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    wait_for_pid_exit "$pid" 10 0.1 || kill -9 "$pid" 2>/dev/null || true
  fi
}

assert_dev_stack_alive() {
  if [[ -n "$DEV_PID" ]] && ! kill -0 "$DEV_PID" 2>/dev/null; then
    echo "[pre-ship] local dev stack exited unexpectedly; check $DEV_LOG" >&2
    exit 1
  fi
}

wait_for_file() {
  local path="$1"
  local label="$2"
  local pid="${3:-}"
  local attempts="${4:-120}"
  local delay_seconds="${5:-0.5}"
  local i

  for ((i = 1; i <= attempts; i += 1)); do
    if [[ -n "$pid" ]] && ! kill -0 "$pid" 2>/dev/null; then
      echo "[pre-ship] ${label} producer exited before ${path} appeared" >&2
      exit 1
    fi
    if [[ -f "$path" ]]; then
      return 0
    fi
    sleep "$delay_seconds"
  done

  echo "[pre-ship] timed out waiting for ${label}: ${path}" >&2
  exit 1
}

wait_for_url() {
  local url="$1"
  local label="$2"
  local pid="${3:-}"
  local attempts="${4:-120}"
  local delay_seconds="${5:-0.5}"
  local i

  for ((i = 1; i <= attempts; i += 1)); do
    if [[ -n "$pid" ]] && ! kill -0 "$pid" 2>/dev/null; then
      echo "[pre-ship] ${label} producer exited before ${url} became healthy" >&2
      exit 1
    fi
    if curl -fsS "$url" >/dev/null 2>&1; then
      return 0
    fi
    sleep "$delay_seconds"
  done

  echo "[pre-ship] timed out waiting for ${label}: ${url}" >&2
  exit 1
}

cleanup() {
  if [[ -n "$DEV_PID" ]] && kill -0 "$DEV_PID" 2>/dev/null; then
    echo "[pre-ship] stopping local dev stack"
    kill "$DEV_PID" 2>/dev/null || true
    if ! wait_for_pid_exit "$DEV_PID"; then
      kill -9 "$DEV_PID" 2>/dev/null || true
    fi
  fi
  for port in 4100 5173 4001 4000 3000; do
    kill_listener_on_port "$port"
  done
  if [[ -f "$ANVIL_PID_FILE" ]]; then
    local anvil_pid
    anvil_pid="$(tr -d '[:space:]' < "$ANVIL_PID_FILE")"
    if [[ -n "$anvil_pid" ]] && kill -0 "$anvil_pid" 2>/dev/null; then
      echo "[pre-ship] stopping local anvil"
      kill "$anvil_pid" 2>/dev/null || true
      wait_for_pid_exit "$anvil_pid" 10 0.1 || kill -9 "$anvil_pid" 2>/dev/null || true
    fi
    rm -f "$ANVIL_PID_FILE"
  fi
}
trap cleanup EXIT INT TERM

echo "[pre-ship] starting clean local stack"
for port in 8545 3000 4000 4001 5173; do
  assert_port_free "$port"
done
rm -f "$MANIFEST"
(
  cd "$REPO_ROOT"
  bash scripts/dev.sh --bootstrap
) >"$DEV_LOG" 2>&1 &
DEV_PID="$!"

wait_for_file "$MANIFEST" "local manifest" "$DEV_PID"

NETWORK_PORT="$(node -e "const m=require('$MANIFEST'); process.stdout.write(String(m.ports.network))")"
RELAYER_PORT="$(node -e "const m=require('$MANIFEST'); process.stdout.write(String(m.ports.relayer))")"
FRONTEND_PORT="$(node -e "const m=require('$MANIFEST'); process.stdout.write(String(m.ports.frontend))")"

wait_for_url "http://127.0.0.1:${NETWORK_PORT}/health" "network health" "$DEV_PID"
wait_for_url "http://127.0.0.1:${RELAYER_PORT}/health" "relayer health" "$DEV_PID"
wait_for_url "http://127.0.0.1:${FRONTEND_PORT}" "frontend" "$DEV_PID"

assert_dev_stack_alive
echo "[pre-ship] stack healthy"

echo "[pre-ship] running recovery smoke bundle"
assert_dev_stack_alive
(
  cd "$REPO_ROOT/relayer"
  npm run smoke:all
)

echo "[pre-ship] running runtime-context / RFQ rehearsal"
assert_dev_stack_alive
(
  cd "$REPO_ROOT/relayer"
  npm run smoke:runtime-context
)

echo "[pre-ship] running marketplace guardrail + settlement rehearsal"
assert_dev_stack_alive
(
  cd "$REPO_ROOT/runtime/daemon"
  node scripts/local-pre-ship-rehearsal.mjs
)

echo "[pre-ship] PASS"
echo "[pre-ship] dev stack log: $DEV_LOG"
echo "[pre-ship] summary artifact: $REPO_ROOT/alpha/local-pre-ship.latest.json"
