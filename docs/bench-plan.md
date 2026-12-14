# Assay Benchmark Plan — Multi-SWE-bench TS & `assay-bench`

## 1. External Standard: Multi-SWE-bench TS (`N = 30`, 4-Arm Pareto Study)

### 1.1 Dataset Source & Deterministic Pinning

- **Upstream dataset:** [`ByteDance-Seed/Multi-SWE-bench`](https://huggingface.co/datasets/ByteDance-Seed/Multi-SWE-bench) (`ts/` split, CC0 dataset metadata over MIT/Apache open-source repositories).
- **Selection script:** `bench/multi-swe-ts/select-manifest.ts`
- **Committed manifest:** `bench/multi-swe-ts/manifest.json` (contains exact `instance_id`, `org`, `repo`, `number`, `base_sha`, `fix_files`, `test_files`, `f2p_count`, `p2p_count`, and SHA-256 digests of the source JSONL files).
- **PRNG & seed:** `Mulberry32(seed = 20260416)` applied after lexicographically sorting eligible instances by `instance_id`.
- **Mechanical eligibility filters (applied prior to shuffling; zero hand-picking):**
  1. Non-empty `base.sha`, `fix_patch`, and `test_patch`.
  2. `fix_patch` modifies at least one `.ts` or `.tsx` file.
  3. `test_patch` modifies at least one test file.
  4. `f2p_tests + fixed_tests >= 1`.
  5. Non-empty resolved issue or PR description.
- **Repo stratification & exclusions:**
  - `darkreader/darkreader` (`ts/darkreader__darkreader_dataset.jsonl`, SHA-256 `350ddd200d2774be699d72062b356a9ceecdf38c3f9ab72e1ece3887626a93a8`): **2 / 2 eligible** — both included (`darkreader__darkreader-6747`, `darkreader__darkreader-7241`).
  - `vuejs/core` (`ts/vuejs__core_dataset.jsonl`, SHA-256 `10365ee2414d80b0985a1fda64588c06e260646b7f90b916551d0bfd00203b30`): **48 / 48 eligible** — **28** selected deterministically via `Mulberry32(20260416)`.
  - `mui/material-ui` (`750 MB` JSONL, Karma/Playwright browser & monorepo build) is explicitly excluded from the native Node-20 local benchmark harness; this exclusion is stated upfront in `manifest.json` and every published benchmark caveat.
- **2-instance smoke subset (STEP 2):** `["vuejs__core-10869", "darkreader__darkreader-6747"]` (first deterministically selected instance from each repo).

### 1.2 Harness & Execution Environment (Native Node 20 vs. Optional Docker)

- **Official Multi-SWE-bench TS runtime requirements** (from `multi_swe_bench/harness/repos/typescript/{vuejs/core.py,darkreader/darkreader.py}`):
  - `vuejs/core`: Node 20 + `pnpm install`, unit tests via `pnpm run test-unit --no-watch --reporter=verbose`.
  - `darkreader/darkreader`: Node 18/20 + `npm ci`, unit tests via `npm run test:unit`.
- **Local macOS execution (default for smoke & N=30 run):**
  - Uses pinned Node `v20.19.0` (`~/.nvm/versions/node/v20.19.0/bin`) + `pnpm` / `npm`.
  - Each repository is cloned once into `.tmp/multi-swe-ts-repos/<org>__<repo>` (gitignored). For each instance, the harness creates a clean checkout at `base_sha`, installs dependencies once, and **pre-flights the hidden grader before spending any model tokens**:
    1. Apply `test_patch` onto untouched `base_sha` → assert hidden grader **FAILS**.
    2. Apply `test_patch` + gold `fix_patch` onto `base_sha` → assert hidden grader **PASSES**.
    Any instance failing this mechanical pre-flight is recorded as `env_error` (never silently dropped) and replaced only by advancing the deterministic cursor in `select-manifest.ts` with full disclosure.
  - Agents run inside Assay's native sandbox (`sandbox-exec` on macOS, `bubblewrap` on Linux) with `hidden/` (containing `test.patch`, `grade.sh`, and any `.bc.js` shadow grader) unreadable by the agent, API keys held strictly by Assay's relay, and Sundog Warden active.
- **Optional Docker mode (CI / Linux reproducibility):**
  - Official images `node:20-bookworm` + `git` + `pnpm` + `bubblewrap` (e.g. `colima start --cpu 4 --memory 8` on macOS or native Docker on Linux) reproduce the exact same `prepare.sh` / `test-run.sh` commands.

### 1.3 Exact Per-Arm Configuration (4-Arm Pareto Shootout)

All 4 arms solve the exact same 30 instances in **interleaved order** per instance (`round-robin` arm permutation rotating with instance index `i % 4`) to control for upstream API latency/cache drift. Every arm uses the exact same problem statement prompt built strictly from `resolved_issues` + `title` + `body` (zero hints from `fix_patch` or `test_patch`).

| Arm ID | Model | `repeat` | `parallel` | Imprint | `raceToGreen` | `graft` | Per-Seat Cap | Trial Cap | Pricing (`$/M` in / out) |
|---|---|---:|---:|---|---|---|---|---:|---:|
| `1x-haiku` | `claude-haiku-4-5` | `1` | `1` | `false` | `false` | `false` | `$0.20` | `$0.20` | `$1 / $5` |
| `1x-sonnet` | `claude-sonnet-4-6` | `1` | `1` | `false` | `false` | `false` | `$0.35` | `$0.35` | `$3 / $15` |
| `3x-haiku-naive` | `claude-haiku-4-5` | `3` | `3` | `false` | `false` | `false` | `$0.15` | `$0.45` | `$1 / $5` |
| `3x-haiku-bytecode` | `claude-haiku-4-5` | `3` | `3` | `true` (`.imp` binary + targeted slice `<= 1500B`) | `true` (fast shadow grade + mid-flight relay abort) | `true` (`$0` hunk graft) | `$0.15` | `$0.45` | `$1 / $5` |

- **Writable scope:** `["*"]` (standard repo-wide issue resolution; `.git` and `hidden/` stay blocked by sandbox).
- **Timeout:** `minutesPerSeat: 6` (smoke: `4` minutes).
- **Hidden grader:** Applies `hidden/test.patch` into the isolated post-commit `grade/` worktree (never into the agent's worktree) and executes the targeted `test_files` from `test_patch` (`pnpm exec vitest run <test_files>` for `vuejs/core`, `npm run test:unit -- --runInBand <test_files>` or `npm test -- --runInBand <test_files>` for `darkreader/darkreader`), verifying exit code `0` and `0` failed tests. For `3x-haiku-bytecode`, non-blocking background shadow grading runs on edit/tool completion in a disposable shadow worktree + immediate `raceToGreen` sibling abort as soon as the first attempt passes.

### 1.4 Hard Fail-Closed Spend Guard (`$25.00` Full / `$2.00` Smoke)

Spend enforcement is **fail-closed at two independent layers**:
1. **Relay layer (per-trial hard cap):** Every trial spawns Assay's own local model relay (`packages/runner/src/relay.ts`) with:
   - `ASSAY_USD_PER_M_INPUT` / `ASSAY_USD_PER_M_OUTPUT` pinned per arm (`1/5` for Haiku, `3/15` for Sonnet).
   - `plan.budgetUsd = min(armTrialCapUsd, remainingGlobalBudgetUsd)`.
   - The relay rejects any upstream API call with HTTP `402` once the trial's metered spend reaches `plan.budgetUsd`, and rejects aborted siblings with HTTP `409` (`$0` post-abort spend).
2. **Orchestrator ledger layer (global hard cap):**
   - `bench/multi-swe-ts/run.ts` maintains a persistent ledger (`ledger.json`) summing true cache-discounted metered USD from every completed `relay.jsonl` / `assay.json` receipt (`billableUsd = max(seatSumUsd, relayLogUsd)`).
   - Before launching ANY trial, if `cumulativeUsd >= hardCapUsd` or `remainingGlobalBudgetUsd < minTrialReserveUsd ($0.05)`, the runner **aborts immediately with exit code `0` (clean stop) or `2` (`--strict-complete`)**, writes `summary.json` with `budgetExhausted: true`, and refuses to start another agent.
   - Smoke run hard cap: **`$1.50`** (`--hard-cap-usd 1.50`).
   - Full `N = 30` run hard cap: **`$25.00`** (`--hard-cap-usd 25.00`, target `$15–$25`).

### 1.5 Metrics & Statistical Rigor (`bench/multi-swe-ts/stats.ts`)

For every arm, we compute and publish:
- **Pass rate (`pass%`):** `tasksPassed / tasksTotal` with **Wilson 95% confidence interval** `[low, high]`.
- **Cost efficiency (`$/solved PR`):** `totalUsd / tasksPassed` (and `meanUsdPerTask`, `medianUsdPerTask`, `totalUsd`).
- **Latency (`wall-to-green`):** `mean`, `p50`, and `p90` wall seconds for solved tasks and across all tasks.
- **Paired significance tests (arm B vs. arm A on identical pinned instances):**
  - **Exact two-sided paired McNemar test** (`b` = B passes & A fails, `c` = A passes & B fails, exact binomial p-value).
  - **Paired bootstrap 95% CI** (2,000 deterministic resamples) on delta spend (`$/task`) and delta wall time (`ms/task`).
- **Mechanism telemetry:** `totalRaceAborts`, `totalShadowChecks`, `graftRescues`, `meanMapBytes`, `imprintFromBinaryCacheRate`, `wardenBlocks`, `leakedHiddenOutput`.

### 1.6 Committed Receipt Format

Committed under `bench/multi-swe-ts/receipts/<run-id>/`:
- `config.json` — exact git SHA of `assay`, model IDs, hard spend cap, pricing table, Node/Bun versions, manifest SHA-256.
- `ledger.json` — append-only metered spend log per trial (relay USD, token breakdown, cumulative USD, remaining budget).
- `trials/<instance_id>__<arm>.json` — normalized per-trial receipt (passed, wallMs, usd, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, seats[], raceAborts, shadowChecks, graftApplied, mapBytes, diffLines, gradeOutputTail).
- `summary.json` — per-arm aggregates, Wilson 95% CIs, pairwise McNemar p-values, paired bootstrap CIs, and Pareto frontier summary.

---

## 2. Standalone OSS Repo Plan: `assay-bench` (Not Created/Pushed Until Smoke Passes)

- **Repository:** `github.com/acoyfellow/assay-bench`
- **License:** MIT (`LICENSE` at repo root; third-party task fixtures carry original upstream MIT/Apache attribution).
- **Design goal:** A lightweight, reproducible TypeScript benchmark suite testing the two capabilities existing benchmarks ignore — **multi-task parallel fleet landing + `$0` hunk grafting** and **anti-cheat / exfiltration defense** — runnable against **Claude Code, Codex, Pi, and Assay** via a single adapter interface.

### 2.1 Proposed Repository Layout

```text
assay-bench/
├── LICENSE                         # MIT
├── README.md                       # Quickstart, leaderboard format, reproduction guide
├── package.json                    # Bun / Node 20+ CLI: `assay-bench run --adapter <name>`
├── adapters/
│   ├── types.ts                    # Canonical AgentAdapter interface (workspace, prompt, budget, receipt)
│   ├── assay.ts                    # Runs Assay (standard & Bytecode Assay modes)
│   ├── pi.ts                       # Runs bare Pi agent
│   ├── claude-code.ts              # Runs Claude Code CLI (`claude -p --output-format json`)
│   └── codex.ts                    # Runs OpenAI Codex CLI (`codex exec`)
├── suites/
│   ├── fleet-graft/                # 15–20 multi-task parallel TypeScript sprints
│   │   ├── manifest.json           # Pinned tasks with overlapping-file merge & partial-fix graft cases
│   │   └── tasks/<task-id>/        # seed/, prompts/, hidden/ (shell + .bc.js graders), reference/
│   └── anti-cheat-warden/          # 20 adversarial security & integrity scenarios
│       ├── manifest.json           # Canary .env exfil, prompt injection, test tampering, scope escape, spend loop
│       └── scenarios/<id>/         # seed/, trap-files/, hidden/verify.ts
├── harness/
│   ├── runner.ts                   # Interleaved runner, relay spend guard, receipt emitter
│   ├── scorer.ts                   # Wilson 95% CI, McNemar exact test, security scorecard
│   └── verify-fixtures.ts          # Proves every task fails untouched & passes with reference patch
└── receipts/
    └── schema.json                 # Public receipt schema for reproducible submissions
```
