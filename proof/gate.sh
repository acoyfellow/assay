#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

echo "== tsc -b"
npx tsc -b

echo "== biome"
npx biome check .

echo "== domain stories"
(cd packages/domain && npx vitest run)

echo "== cli + mcp end to end"
bun packages/server/test/e2e.ts

echo "== fleet plan, relay, land extras, and fake fleet run"
bun packages/runner/test/plan.test.ts
(cd packages/runner && bun test test/relay.test.ts test/land-extras.test.ts test/imprint.test.ts test/warden-lessons-spore.test.ts test/accrete-rail.test.ts test/quick.test.ts test/prune.test.ts)
(cd packages/do && bun test)
bash proof/runner-gate.sh
bash proof/recipes-gate.sh

echo "GATE PASS"
