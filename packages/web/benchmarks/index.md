---
title: Benchmarks
description: Real runs, real receipts. What changed, what it cost, and what it does not show.
order: 1
---

Every number here comes from receipts in the repo. Each run uses hidden graders and a relay that holds the model key.

- **[Multi-SWE-bench TS](/benchmarks/multi-swe-ts/)**: 5-arm Pareto on 20 paired real TypeScript PRs (`$24.76` total). `1x-sonnet` leads at `38.1%` and `$0.57`/solved PR; Bytecode Assay lifts best-of-3 Haiku from `0/21` to `4/20` at the same cost per trial.
- **[Speed & Cost + Bytecode Assay](/benchmarks/speed-and-cost/)**: APFS `clonefile` bare seeding (`17.83ms`, `57x` faster), binary `.imp` Imprint load (`0.31ms`, `845x` faster), pre-compiled V8 `.aqbc` hidden grading (`0.297ms`), `$0.00` speculative hunk grafting (`0.296ms`), and a 24-attempt live `claude-haiku-4-5` interleaved A/B (`-35.2%` fleet spend, `-65.3%` spend and `-73.7%` wall time per solved task).
- **[Imprint A/B](/benchmarks/imprint/)**: 24-attempt interleaved A/B (`A1 -> B1 -> A2 -> B2`) on `tally` — `-20.7%` cost, `-22.2%` wall time, `-19.7%` lines changed, `9/12` vs `8/12` passed (`6/6` vs `5/6` tasks solved).

## Run them yourself

```sh
bash proof/bytecode-gate.sh
bun scripts/bench-bytecode-ab.ts examples/tally/plan-real.json 2
bun scripts/bench-interleaved.ts
```
