---
title: Benchmarks
description: Real runs, real receipts. What changed, what it cost, and what it does not show.
order: 1
---

Every number here comes from receipts in the repo. Each run uses hidden graders and a relay that holds the model key.

- **[Imprint A/B](/benchmarks/imprint/)**: 24-attempt interleaved A/B (`A1 -> B1 -> A2 -> B2`) on `tally` — `-20.7%` cost, `-22.2%` wall time, `-19.7%` lines changed, `9/12` vs `8/12` passed (`6/6` vs `5/6` tasks solved).
- **[Speed & Cost](/benchmarks/speed-and-cost/)**: harness cold-start and prompt-budget wins (`397.2ms -> 1.7ms` Warden boot, `1,193ms -> 486.4ms` repo seed, `-65.3%` quick-mode prompt bytes) plus zero-container 6-tool live receipts.

## Run them yourself

```sh
bun scripts/bench-interleaved.ts
bun scripts/bench-baseline.ts after
```
