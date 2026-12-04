#!/usr/bin/env bash
# Render the Leaks section harness and save its screenshots.
#   bash docs/player-hud/harness/run-shots.sh [out dir] [port]
# Writes <out>/leaks-<state>-375.png and leaks-<state>-1440.png for every state.
set -euo pipefail
OUT="${1:-/tmp/hud-screens}"
PORT="${2:-5247}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
cd "$ROOT"
mkdir -p "$OUT"
VITE_SUPABASE_URL=https://example.supabase.co VITE_SUPABASE_ANON_KEY=harness \
  node "$ROOT/node_modules/vite/bin/vite.js" --config "$HERE/vite.leaks.mjs" --port "$PORT" --strictPort >"/tmp/player-hud-leaks-harness-$PORT.log" 2>&1 &
SERVER=$!
trap 'kill "$SERVER" 2>/dev/null || true' EXIT
URL="http://127.0.0.1:$PORT/hub/club-arena/docs/player-hud/harness/leaks-harness.html"
for _ in $(seq 1 60); do
  [ "$(curl -s --noproxy '*' -o /dev/null -w '%{http_code}' "$URL")" = "200" ] && break
  sleep 1
done
node "$HERE/shot.mjs" "$URL" "$OUT"
