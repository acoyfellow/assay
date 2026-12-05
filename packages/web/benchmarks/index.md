---
title: Benchmarks
description: Real runs, real receipts. What changed, what it cost, and what it does not show.
order: 1
---

Every number here comes from receipts in the repo. Each run uses hidden graders the agents cannot read and a relay that holds the model key. Each page ends with what the run does not show.

- **[Imprint A/B](/benchmarks/imprint/)**: does a repo map up front help agents? Nothing broke and diffs were 9% smaller, but speed is not proven yet.
- **[CLI vs MCP](/benchmarks/cli-vs-mcp/)**: do agents drive assay better through the CLI or MCP? After one fix, both passed 5 of 5, and MCP used fewer turns.

## Run them yourself

```sh
ASSAY_IMPRINT=1 bun assay run examples/domain-race/plan-neon-isolated.json
ASSAY_PI_PROVIDER=anthropic bun bench/cli-vs-mcp/run.ts
```
