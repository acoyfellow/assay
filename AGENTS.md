# AGENTS.md

Follow this path. Machine-checkable rules live in code (`scripts/guard-laws.ts`, `scripts/verify-specs.ts`, `biome.json`), not prose.

## Definition of Done
A change is done only when:
1. `bash proof/golden-gate.sh` exits 0 (ADRs, formal specs, broken-config proofs, drift lock, Spock model + live trace, Semguard rules, E2E, fuzz, prune, SQLite trace, speed & cost budgets).
2. `bash proof/gate.sh` exits 0 (types, lint, domain, server E2E, runner, DO + MCP transport, recipes).
3. If any file owned by a golden path changed, its spec in `specs/paths.ts` was verified and `specs/drift-lock.json` updated (`bun scripts/verify-specs.ts --write-lock`).

## Golden Path Registry
Single source of truth: [`golden/registry.json`](golden/registry.json)

| Path | Entrypoint | Spec |
|---|---|---|
| `quick-cli` | `packages/runner/src/cli.ts` → `quick.ts` | `specs/paths.ts#quick-cli` |
| `pi-extension` | `packages/pi-extension/index.ts` | `specs/paths.ts#pi-extension` |
| `fleet-run` | `packages/runner/src/run.ts` | `specs/paths.ts#fleet-run` |
| `land-merge` | `packages/runner/src/land.ts` | `specs/paths.ts#land-merge` |
| `domain-ledger` | `packages/server/src/{cli,mcp}.ts` → `packages/domain/` | `specs/paths.ts#domain-ledger` |
| `cloud-terraloop` | `packages/do/src/{index,mcp}.ts` | `specs/paths.ts#cloud-terraloop` |

## Commands
- Fast affected-path check: `bun scripts/test-affected.ts --run`
- Full golden-path gate: `bash proof/golden-gate.sh`
- Full repo gate: `bash proof/gate.sh`
- Formal Spock check + trace: `spock test specs/assay_fleet.spock && bun test specs/spock-trace.test.ts`
- Semguard architectural check: `semguard check --root .`
- Live hosted MCP verification: `node packages/do/scripts/prove-mcp-live.mjs`
- Update drift lock after verified spec review: `bun scripts/verify-specs.ts --write-lock`
- Measure speed & cost baseline: `bun scripts/bench-baseline.ts after`
- Daily-driver self-run: `assay "<prompt>"` (or `/assay "<prompt>"` in Pi)

## ADRs
- [`docs/adr/0001-one-canonical-path.md`](docs/adr/0001-one-canonical-path.md)
- [`docs/adr/0002-one-owner-per-concept.md`](docs/adr/0002-one-owner-per-concept.md)
- [`docs/adr/0003-golden-paths-require-proofs.md`](docs/adr/0003-golden-paths-require-proofs.md)
- [`docs/adr/0004-unbypassable-guards.md`](docs/adr/0004-unbypassable-guards.md)
- [`docs/adr/0005-speed-and-cost-budgets.md`](docs/adr/0005-speed-and-cost-budgets.md)
