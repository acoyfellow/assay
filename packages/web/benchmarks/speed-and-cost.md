---
title: Speed & Cost
description: Measured harness overhead before and after optimization, plus zero-container live verification receipts.
order: 3
---

## Measured harness optimization

This 532-file monorepo measured before and after major optimization passes. All times are on the same machine (baseline from cold fs cache).

| Metric | Before | After | Speedup | Change |
|---|---|---|---|---|
| Warden cold boot (per spawned process) | 397.2 ms | 1.7 ms | 233x faster | -99.6% |
| `seedRepo` on assay (532 files) | 1,193.0 ms | 486.4 ms | 2.45x faster | -59.2% |
| Quick-mode Imprint prompt injection | 12,114 B (~3,029 tok/turn) | 4,209 B (~1,053 tok/turn) | — | -65.3% |
| Warden test suite (`warden-lessons-spore.test.ts`) | 405.6 ms | 2.88 ms | 141x faster | — |

The Warden cold boot (before `09de64a`) included disk reads and JIT. After, it uses a seed-7 disk-cached pack. The improvements compound: agents start sooner, seed faster, and get smaller prompts.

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
| Formal Spock fleet + Warden check | 2 models (`201` states + negative bug model), `0.01s` (`spock test specs/assay_fleet.spock`) |
| Semguard architectural Datalog check | `5` rules across `314` files, `1ms`, `0` violations (`semguard check`) |

Each tool (Imprint context, Warden isolation, Spore tracing, Accrete tsc, Sundog exfil block, AssayDO promotion) validated live in a single run. No mocks. No pre-recorded traces.

## What this does not show

- **Day-to-day variance.** One baseline snapshot. API, fs cache, and GC can vary significantly hour-to-hour.
- **Large-scale comparison.** The harness runs fine on larger repos; these numbers are from one repo on one machine.
- **Cost comparison with alternatives.** We measure our own overhead, not cost vs other tools (since there are no direct competitors with the same constraints).
- **End-to-end wall time.** The measured numbers are component-level (Warden boot, seed, prompt). Real agent runs include waiting for model, network latency, and grader checks.

## Run it yourself

```sh
bun scripts/bench-baseline.ts after
bash proof/golden-gate.sh
bash proof/full-stack-live.sh
```

`bench-baseline.ts after` writes a local snapshot to `.tmp/perf/after.json` (gitignored). The live 6-tool runner is `proof/full-stack-live.sh` with `examples/full-stack/plan.json`.
