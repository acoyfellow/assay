#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

echo "== 1. Speed & cost measurement against ADR 0005 budgets"
bun scripts/bench-baseline.ts warmup > /dev/null
bun scripts/bench-baseline.ts after

echo "== 2. Unbypassable ADR law guards (ADRs 0001-0005)"
bun scripts/guard-laws.ts

echo "== 3. Formal state-machine specs, broken-config proofs, and drift lock"
bun scripts/verify-specs.ts

echo "== 4. Path-scoped affected-test router self-test"
bun scripts/test-affected.ts --self-test

echo "== 5. Golden-path E2E, boundary fuzz, Spock model+trace, SQLite write-trace, and Semguard"
(cd packages/runner && bun test test/golden-e2e.test.ts test/fuzz.test.ts test/prune.test.ts)
bun test specs/sqlite-trace.test.ts specs/spock-trace.test.ts
spock test specs/assay_fleet.spock
spock test specs/assay_race.spock
semguard check --root "$root"

echo "GOLDEN GATE PASS"
