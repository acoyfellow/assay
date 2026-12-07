#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

echo "== numbers and docs from the bench"
(cd packages/web && bun scripts/numbers.ts && bun scripts/docs.ts)

echo "== tsc -b"
npx tsc -b

echo "== biome"
npx biome check .

echo "== vite build"
(cd packages/web && bun run build)

echo "== preview"
mkdir -p "$root/.tmp"
PORT="$(node -e 'const net = require("node:net"); const s = net.createServer(); s.listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); });')"
(cd packages/web && npx vite preview --host 127.0.0.1 --port "$PORT" --strictPort > "$root/.tmp/preview.log" 2>&1) &
preview=$!
trap 'kill $preview 2>/dev/null || true' EXIT
ready=0
for _ in $(seq 1 50); do
  if ! kill -0 "$preview" 2>/dev/null; then
    echo "preview server exited early:"
    cat "$root/.tmp/preview.log"
    exit 1
  fi
  if curl -sf "http://127.0.0.1:$PORT/" > /dev/null; then
    ready=1
    break
  fi
  sleep 0.2
done
if [ "$ready" -ne 1 ]; then
  echo "preview server failed to become ready on port $PORT"
  cat "$root/.tmp/preview.log"
  exit 1
fi

echo "== routes, numbers, screenshots"
WEB_URL="http://127.0.0.1:$PORT" bun packages/web/test/pages.ts

echo "== hero plays, pauses, rests"
BASE_URL="http://127.0.0.1:$PORT" bun packages/web/test/hero.ts

echo "WEB GATE PASS"
