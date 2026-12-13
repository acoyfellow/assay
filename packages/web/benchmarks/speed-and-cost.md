---
title: Speed & Cost
description: Measured harness overhead before and after optimization, Bytecode Assay receipts, and zero-container live verification.
order: 3
---

## Bytecode Assay (APFS CoW + binary `.imp` + V8 `.aqbc` + Race-to-Green + $0 graft)

Measured on this 575-file monorepo (`proof/bytecode-gate.sh`, `scripts/bench-bytecode.ts`).

| Metric | Before (`ecbf693`) | Bytecode Assay | Speedup / Change |
|---|---|---|---|
| `seedRepo` on assay (575 files, APFS `clonefile` bare pack) | 1,015.2 ms | 17.83 ms | 56.9x faster |
| Imprint AST map load (binary `.imp` bytecode index) | 262.2 ms | 0.31 ms | 845x faster |
| Targeted Imprint prompt slice (writable + keyword symbols) | 4,209 B (~1,053 tok/turn) | 1,190 B (~298 tok/turn) | -71.7% |
| Hidden test grade (pre-compiled V8 `.aqbc`, warm in-process) | ~350–900 ms (OS spawn) | 0.297 ms (2,328 B `.aqbc`) | >1,000x faster |
| Zero-dollar speculative hunk graft (2 failing → 1 verified pass) | N/A | 0.296 ms · $0.00 | +1 verified branch |
| Formal Spock Race-to-Green model (`specs/assay_race.spock`) | N/A | 3/3 models · 65 states · 0.00s | 0 leaks · $0 post-abort |

## Live 24-attempt interleaved A/B (`claude-haiku-4-5`)

Interleaved `baseline:r1 -> bytecode:r1 -> bytecode:r2 -> baseline:r2` on `examples/tally/plan-real.json` (3 tasks × 2 competing attempts × 2 rounds = 24 real `claude-haiku-4-5` attempts). Receipt: `examples/tally/receipts/bytecode-ab.json`.

| Metric | Baseline Assay | Bytecode Assay | Delta |
|---|---|---|---|
| Mean spend per fleet trial (6 attempts) | $0.5025 | $0.3258 | -35.2% |
| Mean LLM turns per fleet trial | 109 | 69 | -36.7% |
| Mean spend per solved task (both attempts combined) | $0.1554 | $0.0539 | -65.3% (2.9x cheaper) |
| Mean wall time per solved task | 72.9 s | 19.1 s | -73.7% (3.8x faster) |
| `cart-merge` (2 parallel attempts, 2/2 solved both arms) | $0.1340 · 30 turns · 61.6 s | $0.0396 · 9 turns · 14.9 s | -70.4% USD · -75.8% wall |
| `discount-cap` (2 parallel attempts, 2/2 solved both arms) | $0.1510 · 35 turns · 73.8 s | $0.0681 · 17 turns · 23.4 s | -54.9% USD · -68.3% wall |
| In-process bytecode shadow grades (0 hidden leaks) | 0 | 82 (< 1 ms each) | 4 live mid-flight sibling aborts |

Every `race-won-self` attempt was still double-verified against the official shell hidden test suite (`node --test`) after early abort.

## Earlier harness optimization baseline

Measured across the original optimization pass (`09de64a`) on the same machine:

| Metric | Original | After `09de64a` | After Bytecode Assay |
|---|---|---|---|
| Warden cold boot (per spawned process) | 397.2 ms | 1.7 ms | 1.6 ms |
| `seedRepo` on assay monorepo | 1,193.0 ms | 486.4 ms | 17.83 ms |
| Imprint prompt injection | 12,114 B (~3,029 tok/turn) | 4,209 B (~1,053 tok/turn) | 1,190 B (~298 tok/turn) |
| Warden test suite (`warden-lessons-spore.test.ts`) | 405.6 ms | 2.88 ms | 2.88 ms |

## Zero-fixture 6-tool live integration proof

A single real assay run, entirely live over HTTP, with 6 independent tool verifications. No containers, no fixtures.

| Item | Measured |
|---|---|
| Model spend | $0.0411 (claude-haiku-4-5, 2 live agents) |
| Container seconds | 0.00s (Accrete zero-container isolate `tsc` on real agent-written code) |
| Sundog Warden exfil block | 1 live `BLOCK_EXFIL` caught at sub-millisecond latency (`bitExactReplay: true`) |
| Spore Rail live promotion | 248 syscalls traced; broken Worker fixed live and verified over HTTP |
| AssayDO Cloud Terraloop | Real DO `alarm()` heartbeat reached `gated` with SHA-256 `chainDigest` |
| Proof completeness | All 6 tools and 2 agents verified via `proof/full-stack-live.sh` (`examples/full-stack/plan.json`) |
| Formal Spock fleet + race checks | 5 models (`201` + `65` states + 3 negative bug models), `0.01s` |
| Semguard architectural Datalog check | `5` rules across `324` files, `52ms`, `0` violations (`semguard check`) |

## What this does not show

- **Hard-task pass rate variance (`catalog-search`).** On the 24-attempt live A/B, `baseline` solved `5/6` tasks (`catalog-search` passed 1/2 rounds) while `bytecode` solved `4/6` (`catalog-search` failed tiebreaker order on 2/2 rounds). Because whole-trial wall time is the `max` across all 3 parallel tasks, whole-trial wall time was nearly identical (`97.9s` vs `97.3s`) even though solved tasks finished `3.8x` faster (`19.1s` vs `72.9s`).
- **Warm cache vs cold cache.** `seedRepo` (`17.83 ms`) and binary `.imp` load (`0.31 ms`) measure warm cache hits via APFS `clonefile()` and SHA-256 keyed `.imp` files; the first cold build of a brand-new commit tree still hashes and packs the tree once.
- **Bytecode grader scope.** The in-process V8 bytecode grader covers pure JS/TS hidden tests (`workspace.load` + `assert`); repos requiring native binaries or shell services still run the full shell or Spore grader after commit.
- **Day-to-day API variance.** Real runs depend on upstream model latency and stochastic sampling; re-run `scripts/bench-bytecode-ab.ts` on your own repo to measure your workload.

## Run it yourself

```sh
bash proof/bytecode-gate.sh
bun scripts/bench-bytecode-ab.ts examples/tally/plan-real.json 2
bash proof/golden-gate.sh
bash proof/full-stack-live.sh
```
