---
title: The bench
description: An early test. Do agents drive the assay ledger better through the CLI or MCP?
order: 5
---

An early test, run before the runner existed. Does an agent drive the assay ledger better with the CLI or with the MCP tools?

## How it ran

- {{seatsPerArm}} seats per arm, {{model}} on {{harness}}.
- Each seat gets its own server and one task: start an assay with two seats, claim both, record two receipts, grade them, and report the score.
- After the agent stops, a hidden grader reads that server and checks the score and both seats.
- A second assay records every receipt and grade. The check fails if its score does not match the receipts.

## Run 1

`target` had no description, and a wrong-id refusal said only `NotRunning`.

{{run1}}

Most seats first sent `ClaimSeat` to a seat id. CLI seats saw the exit code and tried again. MCP seats did not.

## Run 2

We added a description to each id, and made the refusal name the right id. The task, model and grader did not change.

{{run2}}

No seat used the wrong id. Both surfaces passed 5 of 5 and cost less.

## What this does not show

- {{seatsPerArm}} seats per arm is a first signal, not proof.
- One task, one model, one harness.
- Both surfaces now find the task easy. The next bench needs a harder task.

## Run it yourself

```sh
ASSAY_PI_PROVIDER=anthropic bun bench/cli-vs-mcp/run.ts
bash proof/bench-gate.sh
```

The receipts are in `bench/cli-vs-mcp/receipts/`.

## Commit-bound priming with Imprint (`ASSAY_IMPRINT=1`)

A 28-seat A/B on `claude-haiku-5-5` (Pi, sandbox-blocked hidden graders, key-isolated relay) comparing baseline runs against `@acoyfellow/imprint` commit-bound AST map seeding and `land` content digests (`examples/tally/receipts/imprint-ab.json`):

### `domain-race` (16 seats: 8 baseline vs 8 `ASSAY_IMPRINT=1`)

| Metric | Baseline | `ASSAY_IMPRINT=1` |
| --- | --- | --- |
| Pass / land | 8/8 · 4/4 | 8/8 · 4/4 |
| Fleet wall time | 173.6s | 89.7s (-48%) |
| Total seat time | 706.2s | 474.5s (-33%) |
| Diff size (8 seats) | 1,151 lines | 1,043 lines (-9%) |
| Fleet spend | $0.8800 | $0.8803 |
| Land digest | `sha256:b238fc29f519` | `sha256:39eb202731b8` |

### `tally` (12 seats: 6 baseline vs 6 `ASSAY_IMPRINT=1`)

| Metric | Baseline | `ASSAY_IMPRINT=1` |
| --- | --- | --- |
| Pass / land | 6/6 · 3/3 | 6/6 · 3/3 |
| Total turns | 35 (5.83/seat) | 29 (4.83/seat, -17%) |
| Diff size (6 seats) | 399 lines | 364 lines (-9%) |
| Fleet spend | $0.2164 | $0.2345 |
| Land digest | `sha256:79df1df623fd` | `sha256:0839f5c4d088` |

```sh
ASSAY_IMPRINT=1 bun assay run examples/domain-race/plan-neon-isolated.json
```
