# Multi-SWE-bench TS 5-Arm Pareto Report (`n30`)

- **Assay commit:** `5231fb2` (run launched on `6ee71af`; resumed with `--resume` on `5231fb2` after the runFleet clean-exit + per-CLI watchdog fix — no arm, prompt, budget, or grader changes; raw `config.json`/`summary.json` receipts keep the launch commit)
- **Finished:** 2026-12-14T04:56:34.451Z
- **Completed paired instances (all 5 arms):** 20 (3 arms also completed partial instance #21 `vuejs__core-10522` before the hard cap tripped)
- **Run relay-metered spend:** **$22.7472** / $22.78 fail-closed cap (`budgetExhausted: true`)
- **Prior aborted diagnostic attempt (`n30-aborted-maxtokens`):** $2.0171 (halted early after catching default `ASSAY_MAX_TOKENS=16000` reserving $0.24/req on Sonnet and starving Stage 2 on turn 2; accounted inside the $25.00 total cap -> **combined mission spend $24.7643 / $25.00**)
- **Hidden-test leaks:** 0
- **Harness errors:** 2 · **Preflight `ENV_ERROR` exclusions:** 3

![Multi-SWE-bench TS Pareto Frontier](./pareto.png)

## Per-Arm Results (Pass% ± Wilson 95% CI, Cost, Wall-to-Green)

| Arm | Solved | Pass% [Wilson 95% CI] | $/Solved PR | Mean $/Trial | Total USD | Wall p50 (solved / all) | Wall p90 | Total Turns |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `1x-haiku` | 2/21 | 9.5% [2.6%, 28.9%] | $1.0642 | $0.1014 | $2.1284 | 66.2s / 66.9s | 78.4s | 495 |
| `1x-sonnet` | 8/21 | 38.1% [20.8%, 59.1%] | $0.5727 | $0.2182 | $4.5815 | 105.5s / 96.8s | 138.9s | 434 |
| `3x-haiku-naive` | 0/21 | 0.0% [0.0%, 15.5%] | — | $0.2725 | $5.7223 | — / 66.3s | 84.2s | 1240 |
| `3x-haiku-bytecode` | 4/20 | 20.0% [8.1%, 41.6%] | $1.3304 | $0.2661 | $5.3215 | 58.4s / 62.3s | 303.0s | 1226 |
| `cascade-haiku-sonnet` | 5/20 | 25.0% [11.2%, 46.9%] | $0.9987 | $0.2497 | $4.9935 | 117.0s / 134.3s | 155.2s | 719 |

## Cascade (`cascade-haiku-sonnet`) Breakdown

- **Escalation rate:** 95.0% (19 escalated)
- **Stage 1 (`claude-haiku-4-5`) solves:** 1 (total $1.6451, mean $0.0823/trial)
- **Stage 2 (`claude-sonnet-4-6`) solves:** 4 (total $3.3484, mean $0.1762/escalated trial)

## Paired Statistical Comparisons (Exact McNemar + Paired Bootstrap 95% CI)

| Candidate vs Baseline | Paired N | Discordant (cand-only / base-only) | McNemar p | Mean ΔUSD/Trial [95% CI] | Mean ΔWall |
| --- | ---: | --- | ---: | --- | ---: |
| `3x-haiku-bytecode` vs `3x-haiku-naive` | 20 | b=4, c=0 | 0.1250 | $-0.0059 [-0.0169, 0.0040] | 22.2s |
| `cascade-haiku-sonnet` vs `3x-haiku-naive` | 20 | b=5, c=0 | 0.0625 | $-0.0223 [-0.0555, 0.0055] | 48.7s |
| `1x-sonnet` vs `3x-haiku-naive` | 21 | b=8, c=0 | 0.0078 | $-0.0543 [-0.0839, -0.0329] | 22.0s |
| `1x-haiku` vs `3x-haiku-naive` | 21 | b=2, c=0 | 0.5000 | $-0.1711 [-0.1766, -0.1654] | -12.7s |
| `cascade-haiku-sonnet` vs `1x-sonnet` | 20 | b=2, c=5 | 0.4531 | +$0.0261 [0.0034, 0.0450] | 23.2s |
| `3x-haiku-bytecode` vs `1x-sonnet` | 20 | b=1, c=5 | 0.2188 | +$0.0425 [0.0267, 0.0648] | -3.3s |
| `3x-haiku-naive` vs `1x-sonnet` | 21 | b=0, c=8 | 0.0078 | +$0.0543 [0.0329, 0.0842] | -22.0s |
| `1x-haiku` vs `1x-sonnet` | 21 | b=1, c=7 | 0.0703 | $-0.1168 [-0.1361, -0.0903] | -34.8s |

## Anomalies, Exclusions & Caveats

- `leakedHiddenOutput`: 0
- `budgetExhausted`: true (fail-closed hard cap enforced by both Assay relay and benchmark ledger)
- **Excluded preflight `ENV_ERROR` instances ($0 spent):** `vuejs__core-11813` (Corepack/Node 20 pnpm install failure), `vuejs__core-8511` (Corepack/Node 20 pnpm install failure), `vuejs__core-10101` (Corepack/Node 20 pnpm install failure)
- **Harness errors (counted conservatively as FAILs with partial relay USD included):** `vuejs__core-10289/3x-haiku-naive` (watchdog SIGKILL exit=137); `vuejs__core-9442/cascade-haiku-sonnet` (watchdog SIGKILL exit=137)
- **Diagnostic attempt (`n30-aborted-maxtokens`):** spent $2.0171 across 4 instances before halting because default `ASSAY_MAX_TOKENS=16000` caused $0.24/req relay holds on `claude-sonnet-4-6`; fixed via `ASSAY_MAX_TOKENS=3072` (Sonnet) / `4096` (Haiku) and deducted from the clean run's cap ($22.78) so combined spend stayed strictly under $25.00.
- **What this does not show:** Native Node 20 execution (not Docker containers); only `darkreader/darkreader` and `vuejs/core` from Multi-SWE-bench TS; per-seat caps tighten long-tail spend to maximize paired N within the $25.00 budget.

