# ADR 0005: Enforced Speed and Cost Budgets

## Status
Accepted

## Decision
Daily-driving `assay` requires low latency and minimal per-turn token overhead:
- Sundog Warden weight pack is disk-cached (`wardenColdBootMs <= 50ms`).
- `seedRepo` uses `git archive` on git repos (`seedRepoMs <= 1500ms`).
- Zero-config Imprint priming caps per-turn prompt injection (`quickSeatPromptBytes <= 6144`).
- Non-core changes run only affected golden-path tests via `scripts/test-affected.ts`.

## Enforcement
`scripts/bench-baseline.ts` + `proof/golden-gate.sh` check recorded speed and prompt-size budgets on every run.
