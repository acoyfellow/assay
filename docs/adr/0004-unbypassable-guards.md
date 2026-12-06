# ADR 0004: Unbypassable Guards and Protected Enforcement Files

## Status
Accepted

## Decision
Automated law checks, linters, and test assertions cannot be bypassed.
- No lint or type suppression comments (`biome-ignore`, `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`).
- No skipped or focused tests (`test.skip`, `it.skip`, `describe.skip`, `.only(`).
- No git hook bypass flags (`--no-verify`).
- Guard scripts, specs, drift lock, and registry files are protected paths under `golden/registry.json`.

## Enforcement
`scripts/guard-laws.ts` scans all source, test, and script files and fails with the exact file, line, and fix.
