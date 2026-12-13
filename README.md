# assay

Coding agents, checked by tests they never see. The passing work lands on your branch.

[assay.customer0.dev](https://assay.customer0.dev) · [Docs](https://assay.customer0.dev/docs/) · [Recipes](https://assay.customer0.dev/docs/recipes/) · [llms.txt](https://assay.customer0.dev/llms.txt)

## Three rules

| Rule | How |
|---|---|
| Agents never see the tests | Folders in `hidden` are blocked: `sandbox-exec` on macOS, bubblewrap on Linux. No sandbox, no run. |
| Agents never hold a key | A relay holds the provider token. Each agent gets a seat key that only works through the relay, for the models on the card, inside the budget. |
| Only passing work lands | `land` puts the passing seats on one branch and runs your tests there. You merge. |

## Where it runs

On your machine, or in any Linux container with git, bun and bubblewrap. Agents are [Pi](https://pi.dev) processes, each in its own git worktree, with temporary worktrees auto-pruned after each quick run while keeping receipts. For hosted fleet grading, lessons, and Streamable-HTTP MCP, `packages/do` runs the same control plane in a Cloudflare Durable Object (`https://assay.customer0.dev/mcp`).

## Install

No npm package yet. Clone it and install the local CLI + Pi extension:

```sh
git clone https://github.com/acoyfellow/assay
cd assay && bun install
bash scripts/install-local.sh
```

Point the relay at your provider (`ANTHROPIC_API_KEY` or `~/.assay/relay.json`). The token stays with assay, never with the agents:

```sh
export ANTHROPIC_API_KEY=...
# or point the relay at a custom Anthropic-compatible gateway:
export ASSAY_UPSTREAM_URL=https://api.anthropic.com
export ASSAY_UPSTREAM_TOKEN_COMMAND='cat ~/.secrets/anthropic'
```

## Daily driver (zero config)

Sit in any git repository and run one command:

```sh
assay "fix the flaky retry backoff"
```

Assay infers your test command, primes attempts with Imprint, guards every tool call with Sundog Warden, lands the verified diff onto a clean local branch `assay/<slug>` without touching your working tree, and prunes heavy temp worktrees in `$TMPDIR/assay-runs` while retaining compact receipts.

## From a chat, in Pi

With `scripts/install-local.sh`, run `/reload` in Pi and use `/assay "<prompt>"` or let Pi call `assay_do`. For full interactive plan mode:

```sh
pi -e packages/pi/src/index.ts
```

Talk about the work, then type `/assay <what you want>`. Your agent writes the tasks and the hidden tests, proves the tests, and shows a contract card. Nothing runs before you type `go`. Steer in plain words. Only `/assay-off` ends it. Nothing is merged.

## From a terminal

```sh
bun assay run examples/tally/plan.json
bun assay status
bun assay steer <seat> "run the tests before you stop"
bun assay stop <seat>
bun assay land runs/<run>
```

## Recipes

| Recipe | Use it when |
|---|---|
| [`fix-the-build`](examples/recipes/fix-the-build) | Tests are red |
| [`backlog`](examples/recipes/backlog) | Several small tickets |
| [`best-of-n`](examples/recipes/best-of-n) | A task is hard for a cheap model |
| [`model-bakeoff`](examples/recipes/model-bakeoff) | Is the cheap model good enough? |

Each has a plan, tasks, a hidden test, a known good fix and the receipts from a real run.

## Other guarantees

| | How |
|---|---|
| Agents only write their files | A Pi extension blocks writes outside the seat's `writable` |
| Spend stays in budget | A seat starts only if its worst case fits. It is stopped when its streamed spend passes its cap. The relay refuses calls past the budget. |
| Tests are worth trusting | `proof/recipes-gate.sh`: the untouched repo must fail, a known good fix must pass |

## Layout

| Path | What |
|---|---|
| `packages/domain` | The books: budget, holds, receipts, grades, score. Built with [Alchemy Domain](https://alchemy.run/domain). |
| `packages/server` | The local ledger CLI and MCP server, both made from one Api |
| `packages/runner` | Agents in git worktrees, zero-config daily driver (`quick.ts`), APFS `clonefile` bare seeding, binary `.imp` Imprint index, pre-compiled V8 `.aqbc` bytecode hidden grader, `RaceCoordinator` mid-flight relay abort, `$0` speculative hunk grafting, Sundog Warden, `land`, worktree auto-pruning |
| `packages/do` | Cloudflare Durable Object (`AssayDO`) serving Streamable-HTTP MCP (5 hibernation-safe Assay tools), Spore grading dispatch, Warden, and verified lessons |
| `packages/pi` | Interactive assay mode for Pi |
| `packages/pi-extension` | `/assay` command and `assay_do` tool extension for Pi |
| `packages/web` | `assay.customer0.dev` docs, benchmarks, and labs |
| `specs/` & `.semguard/` | Formal state-machine specs, Spock fleet + race models (`specs/assay_fleet.spock`, `specs/assay_race.spock`), trace checks, and Semguard Datalog architectural rules |
| `examples/` | The tally repo, full-stack live proof, and recipes |
| `proof/` | The gates |

## Checks

```sh
bash proof/bytecode-gate.sh # Spock race model, APFS CoW seed, .imp binary index, .aqbc grader, relay abort, $0 graft
bash proof/golden-gate.sh   # ADRs, formal specs, drift lock, Spock models+trace, Semguard, fuzz, budgets
bash proof/gate.sh          # tsc, biome, domain, server E2E, runner, DO/MCP, recipes
bash proof/web-gate.sh      # build, preview, Playwright routes/hero audit
bash proof/prod-verify.sh   # live https://assay.customer0.dev HTTP + Streamable-HTTP MCP proof
```

## License

MIT
