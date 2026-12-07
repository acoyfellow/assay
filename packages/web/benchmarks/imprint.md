---
title: Imprint A/B
description: 24-attempt interleaved A/B testing whether a repo map up front reduces cost, wall time, and diff size.
order: 2
---

[Imprint](https://github.com/acoyfellow/imprint) turns a git commit into a small map of the repo: every file, what it exports, and what it imports. With `ASSAY_IMPRINT=1`, each agent gets that map in its first prompt, so it does not have to explore the repo to find its way.

## Interleaved A/B (`tally`, 24 attempts, `claude-haiku-4-5`)

24 attempts run interleaved: without-map, with-map, without-map, with-map (`A1 -> B1 -> A2 -> B2`). Each pair ran back-to-back on the same machine to control for API and environment variance.

### Per-run breakdown

| Run | Arm | Passed attempts | Turns | Lines | Cost | Wall time |
|---|---|---:|---:|---:|---:|---:|
| A1 | Without map | 4/6 | 88 | 749 | $0.4236 | 94.9s |
| B1 | With map | 4/6 | 88 | 572 | $0.3944 | 78.4s |
| A2 | Without map | 4/6 | 109 | 733 | $0.5721 | 95.4s |
| B2 | With map | 5/6 | 93 | 618 | $0.3950 | 69.9s |

### Aggregate comparison

| Metric | Without map (A1+A2) | With map (B1+B2) | Delta |
|---|---:|---:|---:|
| Passed attempts | 8/12 | 9/12 | +1 |
| Turns | 197 | 181 | -8.1% |
| Lines changed | 1,482 | 1,190 | -19.7% |
| Total cost | $0.9957 | $0.7894 | -20.7% |
| Mean fleet wall time | 95.2s | 74.1s | -22.2% |

## Earlier non-interleaved baseline

Before interleaving, we ran two separate arms on `domain-race` and `tally`. These runs had time between arms, so API variance is not controlled. They show the same direction: smaller diffs, same or better task pass rate.

| Repo | Arm | Passed | Tasks | Turns | Lines | Cost | Change |
|---|---|---|---|---|---|---|---|
| domain-race | Without map | 8/8 | 4/4 | 78 | 1,151 | $0.8800 | baseline |
| domain-race | With map | 8/8 | 4/4 | 92 | 1,043 | $0.8803 | -9% lines |
| tally | Without map | 6/6 | 3/3 | 35 | 399 | $0.2164 | baseline |
| tally | With map | 6/6 | 3/3 | 29 | 364 | $0.2345 | -9% lines |

## What this does not show

- **Small sample size (`n=2` pairs).** Interleaving controls time order, not statistical significance. Only a larger multi-day trial would establish confidence intervals.
- **Unrecorded `mapBytes` on the `2026-12-06` receipt.** The committed JSON from that run recorded `mapBytes: 0` before map-size instrumentation was added; `scripts/bench-interleaved.ts` now fails closed on non-zero exit codes, records per-task pass counts, and asserts non-empty `mapBytes` for `with-map` runs going forward.
- **Smaller repos.** `tally` (20 files) and `domain-race` (30 files) are cheap to explore. The map benefit should be larger on 500+ file monorepos where exploration is expensive.
- **Partial failures in the interleaved run.** Unlike the earlier non-interleaved baseline (where every attempt passed), the interleaved run passed `8/12` without map and `9/12` with map.
- **One model, one harness.** Haiku only. Other models may interact differently with the prompt cost of the map.

## Run it yourself

```sh
bun scripts/bench-interleaved.ts
```

The receipts are in `examples/tally/receipts/imprint-interleaved.json`.
