#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE_BIN="${NODE_BIN:-node}"
PID_FILE="$ROOT/.aiproject/ai_drawing_platform.pid"
# Refuse old deployments and ambiguous PID ownership. Never use pkill or SIGKILL.
[[ -f "$PID_FILE" && ! -L "$PID_FILE" ]] || { echo 'Missing or unsafe managed PID file' >&2; exit 1; }
pid="$(tr -d '[:space:]' < "$PID_FILE")"
[[ "$pid" =~ ^[1-9][0-9]*$ ]] || { echo 'Invalid PID' >&2; exit 1; }
kill -0 "$pid" 2>/dev/null || { echo 'Managed process is not running' >&2; exit 1; }
"$NODE_BIN" - "$pid" "$ROOT/backend/dist/server.js" <<'NODE'
const fs = require('node:fs');
const [pid, target] = process.argv.slice(2);
const args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
if (!args.includes(target)) throw new Error('PID does not match the managed backend');
NODE
"$NODE_BIN" "$ROOT/scripts/maintenance.cjs" on
"$NODE_BIN" "$ROOT/scripts/maintenance.cjs" wait
kill -TERM "$pid"
for ((i=0; i<140; i++)); do
  if ! kill -0 "$pid" 2>/dev/null; then
    "$NODE_BIN" "$ROOT/scripts/maintenance.cjs" off --offline
    echo 'Backend stopped; maintenance lock cleared'
    exit 0
  fi
  sleep 0.5
done
echo 'Stop timed out; refusing SIGKILL. Inspect the process before proceeding.' >&2
exit 1
