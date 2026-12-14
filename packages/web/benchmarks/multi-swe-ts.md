---
title: Multi-SWE-bench TS
description: 5-arm Pareto on real Multi-SWE-bench TypeScript PRs (20 paired instances, $24.76 total). Sonnet wins; Bytecode Assay lifts 3x Haiku from 0% to 20%.
order: 1.5
---

The external benchmark. Real pull requests from [Multi-SWE-bench](https://huggingface.co/datasets/ByteDance-Seed/Multi-SWE-bench) TypeScript (`darkreader/darkreader`, `vuejs/core`), graded by each PR's hidden tests. Each instance runs all five arms in randomized order before the next instance starts, so every comparison is paired. Full receipts, harness, and manifest live in [acoyfellow/assay-bench](https://github.com/acoyfellow/assay-bench).

![Pass rate vs. cost per solved PR](/charts/multi-swe-ts-pareto.svg)

## Results (`n30`, 20 paired instances)

| Arm | Solved | Pass% [Wilson 95% CI] | $/solved PR | Mean $/trial | Wall p50 (solved) |
|---|---:|---:|---:|---:|---:|
| `1x-sonnet` (`claude-sonnet-4-6`) | 8/21 | 38.1% [20.8, 59.1] | $0.57 | $0.2182 | 105.5s |
| `cascade-haiku-sonnet` | 5/20 | 25.0% [11.2, 46.9] | $1.00 | $0.2497 | 117.0s |
| `3x-haiku-bytecode` (Bytecode Assay) | 4/20 | 20.0% [8.1, 41.6] | $1.33 | $0.2661 | 58.4s |
| `1x-haiku` (`claude-haiku-4-5`) | 2/21 | 9.5% [2.6, 28.9] | $1.06 | $0.1014 | 66.2s |
| `3x-haiku-naive` (best-of-3, no Assay) | 0/21 | 0.0% [0.0, 15.5] | — | $0.2725 | — |

## Paired comparisons (exact McNemar)

| Candidate vs baseline | Paired N | Only candidate / only baseline solved | p |
|---|---:|---|---:|
| `1x-sonnet` vs `3x-haiku-naive` | 21 | 8 / 0 | 0.0078 |
| `cascade-haiku-sonnet` vs `3x-haiku-naive` | 20 | 5 / 0 | 0.0625 |
| `3x-haiku-bytecode` vs `3x-haiku-naive` | 20 | 4 / 0 | 0.125 |
| `3x-haiku-bytecode` vs `1x-sonnet` | 20 | 1 / 5 | 0.219 |
| `cascade-haiku-sonnet` vs `1x-sonnet` | 20 | 2 / 5 | 0.453 |

## What it shows

- **On hard real-world TS PRs, a single frontier model wins the cost/accuracy frontier.** `1x-sonnet` solved the most, at the lowest cost per solved PR, and is the only arm significantly better than naive best-of-3 Haiku.
- **Bytecode Assay makes cheap fleets useful where naive fleets are not.** Same model, same three seats, same budget: naive best-of-3 Haiku solved 0/21; with Imprint, background shadow grading, and race-to-green aborts it solved 4/20 at about the same cost per trial, with the fastest median time-to-green of any arm. Directionally strong (4–0 discordant), not yet significant at this N.
- **The cascade mostly paid a Haiku tax.** Haiku solved 1/20 on its own, so 95% of trials escalated to Sonnet. It still solved two PRs that `1x-sonnet` missed.

## What it does not show

- Only 20 paired instances from two repos; confidence intervals are wide.
- Native Node 20 execution, not the official Multi-SWE-bench Docker harness.
- Per-seat spend caps were tightened to fit the $25 budget; looser caps may change results.
- Not yet tested: Bytecode Assay with Sonnet seats.

## Spend and exclusions

- Run: **$22.7472** of a $22.78 fail-closed cap (relay-metered, cache-discounted). An earlier diagnostic attempt that caught an oversized `ASSAY_MAX_TOKENS` default cost $2.0171. **Total $24.76 / $25.00.**
- 3 instances excluded before any model call (Corepack install failure under Node 20, $0 spent): `vuejs__core-11813`, `vuejs__core-8511`, `vuejs__core-10101`.
- 2 of 103 trials were killed by the per-seat watchdog and counted as failures.
- Hidden-test output leaked to agents: 0 of 103 trials.

## Run it yourself

```sh
git clone https://github.com/acoyfellow/assay-bench
cd assay-bench && bun install
bun run multi-swe:preflight
```

Raw receipts: [`bench/multi-swe-ts/receipts/n30/`](https://github.com/acoyfellow/assay/tree/main/bench/multi-swe-ts/receipts/n30) · [REPORT.md](https://github.com/acoyfellow/assay/blob/main/bench/multi-swe-ts/receipts/n30/REPORT.md)
