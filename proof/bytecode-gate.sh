#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

echo "== 1. Spock formal model for Race-to-Green (safe_race + 2 negative bug models)"
spock test specs/assay_race.spock

echo "== 2. Bytecode Assay unit, CoW seed, .imp binary index, relay abort, and zero-dollar graft tests"
(cd packages/runner && bun test test/bytecode-assay.test.ts)

echo "== 3. Measured bytecode & CoW budgets"
bun scripts/bench-bytecode.ts

echo "BYTECODE GATE PASS"
