# ADR 0001: One Canonical Path Per Golden Flow

## Status
Accepted

## Decision
Every critical user flow is listed once in `golden/registry.json` with a single canonical entrypoint and explicit owner files. Parallel legacy entrypoints or shadow implementations of a golden path are forbidden.

## Enforcement
`scripts/guard-laws.ts` verifies `golden/registry.json` against disk and `specs/paths.ts`.
