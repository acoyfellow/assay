# ADR 0003: Golden Paths Change Only With Passing Proofs

## Status
Accepted

## Decision
Any change to an owner file listed in `golden/registry.json` requires:
1. Passing exhaustive model check of its formal state-machine spec in `specs/paths.ts`.
2. Passing broken-config negative proof showing the spec catches violations.
3. Updated `specs/drift-lock.json` proving the spec was reviewed alongside the code change.
4. Passing path-scoped E2E, unit, and boundary fuzz tests.

## Enforcement
`scripts/verify-specs.ts`, `scripts/test-affected.ts`, and `proof/golden-gate.sh`.
