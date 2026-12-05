---
title: CLI vs MCP
description: An early test. Do agents drive the assay ledger better through the CLI or MCP?
order: 3
---

An early test, run before the runner existed. Does an agent drive the assay ledger better with the CLI or with the MCP tools?

## How it ran

- {{seatsPerArm}} attempts per arm, {{model}} on {{harness}}.
- Each attempt gets its own server and one task: start an assay with two attempts, claim both, record two receipts, grade them, and report the score.
- After the agent stops, a hidden grader reads that server and checks the score and both attempts.
- A second assay records every receipt and grade. The check fails if its score does not match the receipts.

## Run 1

`target` had no description, and a wrong-id refusal said only `NotRunning`.

{{run1}}

Most agents first sent `ClaimSeat` to a nested id instead of the assay id. CLI agents saw the exit code and tried again. MCP agents did not.

## Run 2

We added a description to each id, and made the refusal name the right id. The task, model and grader did not change.

{{run2}}

No agent used the wrong id. Both surfaces passed 5 of 5 and cost less.

## What this does not show

- {{seatsPerArm}} attempts per arm is a first signal, not proof.
- One task, one model, one harness.
- Both surfaces now find the task easy. The next bench needs a harder task.

## Run it yourself

```sh
ASSAY_PI_PROVIDER=anthropic bun bench/cli-vs-mcp/run.ts
bash proof/bench-gate.sh
```

The receipts are in `bench/cli-vs-mcp/receipts/`.
