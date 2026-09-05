#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOG_FILE="$ROOT/.aiproject/backend.log"
NODE_BIN="${NODE_BIN:-/usr/local/bin/node}"
BACKEND_DIR="$ROOT/backend"

cd "$BACKEND_DIR"

if [[ ! -f "$BACKEND_DIR/.env" ]]; then
  echo "missing backend/.env" >&2
  exit 1
fi

if [[ ! -f "$BACKEND_DIR/dist/server.js" ]]; then
  echo "missing backend/dist/server.js; build the project first" >&2
  exit 1
fi

mkdir -p "$ROOT/.aiproject" "$ROOT/data/uploads" "$ROOT/data/videos" "$ROOT/data/logs" "$ROOT/data/aicat-jobs"

# Schema migrations are a separate explicitly approved operation, not a restart side effect.
# Application bootstrap still performs its existing initialization/recovery writes.

# Run in the foreground so the BT AI project manager can track the real PID.
exec "$NODE_BIN" "$BACKEND_DIR/dist/server.js" >>"$LOG_FILE" 2>&1
