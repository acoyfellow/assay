# ADR 0002: One Owner Per Concept

## Status
Accepted

## Decision
Shared runtime utilities and contracts have one canonical owner module. In `@assay/runner`, shared workspace dependency linking (`linkWorkspaceDeps`), URL normalization (`trimSlash`), and Pi extension hook types (`RunnerPiExtension`) live exclusively in `packages/runner/src/shared.ts`.

## Enforcement
`scripts/guard-laws.ts` fails CI if duplicate `trimSlash`, `linkWorkspaceDeps`, or `type PiExtension` definitions reappear across runner modules.
