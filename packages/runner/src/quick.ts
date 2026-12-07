import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { type AccreteRunReceipt, runAccreteTask } from "./accrete.ts";
import { git, repoPath } from "./git.ts";
import { type LandReceipt, land } from "./land.ts";
import { type FleetSummary, runFleet } from "./run.ts";

export type QuickAssayOptions = {
  readonly cwd?: string;
  readonly attempts?: number;
  readonly budgetUsd?: number;
  readonly model?: string;
  readonly test?: string;
  readonly scope?: ReadonlyArray<string>;
  readonly branch?: string;
  readonly noLand?: boolean;
};

export type InferredRepo = {
  readonly root: string;
  readonly isGit: boolean;
  readonly name: string;
  readonly testCommand: string;
  readonly hasNodeModules: boolean;
  readonly hasStandaloneWorker: boolean;
  readonly hasStandaloneTsconfig: boolean;
};

export type SeatNote = {
  readonly seat: string;
  readonly passed: boolean;
  readonly changedLines: number;
  readonly text: string;
};

export type QuickAssayResult = {
  readonly ok: boolean;
  readonly repoRoot: string;
  readonly repoName: string;
  readonly runDir: string;
  readonly branch: string | null;
  readonly commit: string | null;
  readonly diffStat: string;
  readonly usd: number;
  readonly attempts: number;
  readonly passed: number;
  readonly wardenBlocked: number;
  readonly previewUrl: string | null;
  readonly accrete: AccreteRunReceipt | null;
  readonly notes: ReadonlyArray<SeatNote>;
  readonly summary: FleetSummary;
  readonly landReceipt: LandReceipt | null;
};

export const slugifyPrompt = (prompt: string): string => {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
    .replace(/-+$/, "");
  return words || "task";
};

const detectTestCommand = (root: string): string => {
  const pkgPath = join(root, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        scripts?: Record<string, string>;
      };
      const testScript = pkg.scripts?.test?.trim() ?? "";
      if (testScript && !testScript.includes("no test specified")) {
        const useBun = existsSync(join(root, "bun.lock")) || existsSync(join(root, "bun.lockb"));
        return useBun ? "bun test" : "npm test";
      }
    } catch {}
  }
  if (existsSync(join(root, "Cargo.toml"))) return "cargo test";
  if (existsSync(join(root, "go.mod"))) return "go test ./...";
  if (existsSync(join(root, "pyproject.toml")) || existsSync(join(root, "pytest.ini"))) return "pytest";
  return "true";
};

const isStandaloneTsconfig = (root: string): boolean => {
  const tsPath = join(root, "tsconfig.json");
  if (!existsSync(tsPath)) return false;
  const pkgPath = join(root, "package.json");
  if (!existsSync(pkgPath)) return true;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    const allowed = new Set(["typescript", "@cloudflare/workers-types", "@cloudflare/containers"]);
    return Object.keys(deps).every((name) => allowed.has(name));
  } catch {
    return false;
  }
};

export const inferRepo = async (cwd: string): Promise<InferredRepo> => {
  const start = resolve(cwd);
  const top = await git(start, ["rev-parse", "--show-toplevel"]);
  const isGit = top.code === 0 && top.out.length > 0;
  const root = isGit ? resolve(top.out) : start;
  const hasNodeModules = existsSync(join(root, "node_modules"));
  const hasStandaloneWorker = existsSync(join(root, "worker.js")) && !hasNodeModules;
  return {
    root,
    isGit,
    name: basename(root) || "repo",
    testCommand: detectTestCommand(root),
    hasNodeModules,
    hasStandaloneWorker,
    hasStandaloneTsconfig: isStandaloneTsconfig(root),
  };
};

export const ensureRelayEnv = (env: NodeJS.ProcessEnv = process.env): { source: string } => {
  if (env.ASSAY_UPSTREAM_URL) return { source: "env" };
  const relayConfig = join(homedir(), ".assay", "relay.json");
  if (existsSync(relayConfig)) {
    try {
      const cfg = JSON.parse(readFileSync(relayConfig, "utf8")) as {
        url?: string;
        header?: string;
        extraHeaders?: string;
        tokenCommand?: string;
        tokenEnv?: string;
      };
      if (cfg.url) {
        env.ASSAY_UPSTREAM_URL = cfg.url;
        if (cfg.header) env.ASSAY_UPSTREAM_HEADER = cfg.header;
        if (cfg.extraHeaders) env.ASSAY_UPSTREAM_EXTRA_HEADERS = cfg.extraHeaders;
        if (cfg.tokenCommand) env.ASSAY_UPSTREAM_TOKEN_COMMAND = cfg.tokenCommand;
        if (cfg.tokenEnv) env.ASSAY_UPSTREAM_TOKEN_ENV = cfg.tokenEnv;
        return { source: "assay-config" };
      }
    } catch {}
  }
  if (env.ANTHROPIC_API_KEY) {
    env.ASSAY_UPSTREAM_URL = "https://api.anthropic.com";
    env.ASSAY_UPSTREAM_HEADER = "x-api-key";
    env.ASSAY_UPSTREAM_TOKEN_ENV = "ANTHROPIC_API_KEY";
    return { source: "anthropic-key" };
  }
  throw new Error(
    "no model auth found. Set ANTHROPIC_API_KEY, set ASSAY_UPSTREAM_URL, or configure ~/.assay/relay.json.",
  );
};

const readAccreteToken = (): string => {
  if (process.env.ACCRETE_TOKEN) return process.env.ACCRETE_TOKEN.trim();
  const tokenPath = join(homedir(), ".accrete", "token");
  if (existsSync(tokenPath)) return readFileSync(tokenPath, "utf8").trim();
  return "";
};

const runOptionalAccreteTsc = async (
  landDir: string,
  inferred: InferredRepo,
): Promise<AccreteRunReceipt | null> => {
  if (!inferred.hasStandaloneTsconfig) return null;
  const token = readAccreteToken();
  if (!token) return null;
  const tsconfigPath = join(landDir, "tsconfig.json");
  if (!existsSync(tsconfigPath)) return null;
  const seed: Record<string, string> = { "tsconfig.json": readFileSync(tsconfigPath, "utf8") };
  const inputs = ["tsconfig.json"];
  for (const name of ["cart.js", "worker.js", "index.js", "index.ts", "src/index.ts"]) {
    const full = join(landDir, name);
    if (existsSync(full)) {
      seed[name] = readFileSync(full, "utf8");
      inputs.push(name);
    }
  }
  if (inputs.length < 2) return null;
  try {
    return await runAccreteTask({
      url: process.env.ACCRETE_URL ?? "https://accrete.customer0.dev",
      token,
      workspace: `assay-quick-${Date.now().toString(36)}`,
      seed,
      steps: [
        {
          op: "tool",
          name: "tsc",
          args: ["-p", "tsconfig.json"],
          inputs,
          stdoutTo: "reports/tsc.txt",
        },
      ],
    });
  } catch {
    return null;
  }
};

const applyPatchToLocalBranch = async (
  repoRoot: string,
  runDir: string,
  landReceipt: LandReceipt,
  branchName: string,
): Promise<{ branch: string; commit: string; diffStat: string } | null> => {
  const bare = repoPath(runDir);
  const patchFile = join(runDir, "land.patch");
  const patchRes = await git(bare, [
    "diff",
    "--binary",
    `--output=${patchFile}`,
    `${landReceipt.base}..${landReceipt.head}`,
  ]);
  if (patchRes.code !== 0 || !existsSync(patchFile) || readFileSync(patchFile, "utf8").trim().length === 0) {
    return null;
  }

  const tmpTree = join(runDir, "apply-worktree");
  rmSync(tmpTree, { recursive: true, force: true });

  const existing = await git(repoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${branchName}`]);
  const finalBranch = existing.code === 0 ? `${branchName}-${Date.now().toString(36).slice(-4)}` : branchName;

  const headRes = await git(repoRoot, ["rev-parse", "HEAD"]);
  if (headRes.code !== 0) return null;

  const add = await git(repoRoot, ["worktree", "add", "-q", "-b", finalBranch, tmpTree, headRes.out]);
  if (add.code !== 0) return null;

  try {
    const apply = await git(tmpTree, ["apply", "--index", patchFile]);
    if (apply.code !== 0) return null;
    const commit = await git(tmpTree, [
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-q",
      "-m",
      `assay: ${finalBranch}`,
    ]);
    if (commit.code !== 0) return null;
    const sha = (await git(tmpTree, ["rev-parse", "HEAD"])).out;
    const stat = (await git(tmpTree, ["diff", "--stat", `${headRes.out}..${sha}`])).out;
    return { branch: finalBranch, commit: sha, diffStat: stat };
  } finally {
    await git(repoRoot, ["worktree", "remove", "--force", tmpTree]);
    rmSync(tmpTree, { recursive: true, force: true });
  }
};

export const readSeatFinalText = (runDir: string, seat: string): string => {
  const file = join(runDir, seat, "events.jsonl");
  if (!existsSync(file)) return "";
  let last = "";
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    try {
      const event = JSON.parse(line) as {
        type?: string;
        message?: { role?: string; content?: Array<{ type?: string; text?: string }> };
      };
      if (event.type === "message_end" && event.message?.role === "assistant") {
        const text = (event.message.content ?? [])
          .filter((part) => part.type === "text" && typeof part.text === "string")
          .map((part) => part.text ?? "")
          .join("\n")
          .trim();
        if (text) last = text;
      }
    } catch {}
  }
  return last;
};

export const pruneAssayRuns = (
  workRoot: string,
  options: { readonly keepDirs?: number; readonly pruneWorktreesIn?: string } = {},
): { readonly removedWorktrees: number; readonly removedRuns: number } => {
  let removedWorktrees = 0;
  let removedRuns = 0;
  const runDir = options.pruneWorktreesIn;
  if (runDir && existsSync(runDir)) {
    for (const heavy of ["repo.git", "land", "apply-worktree"]) {
      const target = join(runDir, heavy);
      if (existsSync(target)) {
        rmSync(target, { recursive: true, force: true });
        removedWorktrees += 1;
      }
    }
    for (const entry of readdirSync(runDir)) {
      const seatRepo = join(runDir, entry, "repo");
      if (existsSync(seatRepo)) {
        rmSync(seatRepo, { recursive: true, force: true });
        removedWorktrees += 1;
      }
    }
  }
  const keepDirs = Math.max(1, options.keepDirs ?? 5);
  if (existsSync(workRoot)) {
    const entries = readdirSync(workRoot)
      .map((name) => {
        const full = join(workRoot, name);
        try {
          return { full, mtimeMs: statSync(full).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((item): item is { full: string; mtimeMs: number } => item !== null)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of entries.slice(keepDirs)) {
      rmSync(stale.full, { recursive: true, force: true });
      removedRuns += 1;
    }
  }
  return { removedWorktrees, removedRuns };
};

export const runQuickAssay = async (
  prompt: string,
  options: QuickAssayOptions = {},
): Promise<QuickAssayResult> => {
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt) throw new Error('provide a task prompt, e.g. assay "fix the retry bug"');

  ensureRelayEnv();
  const inferred = await inferRepo(options.cwd ?? process.cwd());
  const testCmd = options.test ?? inferred.testCommand;
  console.log(`target  ${inferred.name} (${inferred.root}) · test: ${testCmd}`);
  const slug = slugifyPrompt(cleanPrompt);
  const runStamp = Date.now().toString(36);
  const workRoot = join(tmpdir(), "assay-runs", inferred.name);
  const planDir = join(workRoot, `plan-${slug}-${runStamp}`);
  mkdirSync(planDir, { recursive: true });

  const taskFile = join(planDir, "task.md");
  writeFileSync(
    taskFile,
    `${cleanPrompt}\n\nKeep changes minimal and focused. Verify with \`${testCmd}\` before finishing.\n`,
  );

  const attempts = Math.max(1, Math.min(6, options.attempts ?? 2));
  const budgetUsd = options.budgetUsd ?? 0.5;
  const worstCaseUsdPerSeat = Number(Math.max(0.05, budgetUsd / attempts).toFixed(2));
  const model = options.model ?? process.env.ASSAY_MODEL ?? "claude-haiku-4-5";
  const writable = options.scope && options.scope.length > 0 ? [...options.scope] : ["*"];

  const plan = {
    name: slug,
    repo: inferred.root,
    model,
    parallel: attempts,
    minutesPerSeat: 6,
    worstCaseUsdPerSeat,
    budgetUsd,
    repeat: attempts,
    ...(inferred.hasNodeModules ? { deps: inferred.root } : {}),
    imprint: { maxMapBytes: 4096, maxSliceBytes: 8192 },
    warden: { maxSteps: 128, mode: "enforce" as const },
    lessons: true,
    test: testCmd,
    seats: [
      {
        id: slug,
        task: "task.md",
        writable,
        grade: testCmd,
      },
    ],
  };

  const planPath = join(planDir, "plan.json");
  writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);

  const summary = await runFleet(planPath, workRoot);
  const passedCount = summary.receipts.filter((r) => r.passed).length;
  const totalUsd = summary.receipts.reduce((sum, r) => sum + r.usd, 0);
  const wardenBlocked = summary.receipts.reduce((sum, r) => sum + (r.warden?.blocked ?? 0), 0);

  let landReceipt: LandReceipt | null = null;
  let branch: string | null = null;
  let commit: string | null = null;
  let diffStat = "";
  let previewUrl: string | null = null;
  let accrete: AccreteRunReceipt | null = null;

  if (!options.noLand && passedCount > 0) {
    const prevRailUrl = process.env.ASSAY_SPORE_RAIL_URL;
    const prevRailBox = process.env.ASSAY_SPORE_RAIL_BOX;
    if (inferred.hasStandaloneWorker && !prevRailUrl) {
      process.env.ASSAY_SPORE_RAIL_URL = process.env.SPORE_URL ?? "https://spore.customer0.dev";
      process.env.ASSAY_SPORE_RAIL_BOX = `assay-${slug.slice(0, 18)}-${runStamp}`;
    }
    try {
      landReceipt = await land(summary.runDir);
    } finally {
      if (prevRailUrl === undefined) delete process.env.ASSAY_SPORE_RAIL_URL;
      else process.env.ASSAY_SPORE_RAIL_URL = prevRailUrl;
      if (prevRailBox === undefined) delete process.env.ASSAY_SPORE_RAIL_BOX;
      else process.env.ASSAY_SPORE_RAIL_BOX = prevRailBox;
    }

    if (landReceipt.railProof?.promoted && landReceipt.railProof.previewUrl) {
      previewUrl = landReceipt.railProof.previewUrl;
    }

    accrete = await runOptionalAccreteTsc(join(summary.runDir, "land"), inferred);

    if (inferred.isGit && landReceipt.landed > 0) {
      const targetBranch = options.branch ?? `assay/${slug}`;
      const applied = await applyPatchToLocalBranch(inferred.root, summary.runDir, landReceipt, targetBranch);
      if (applied) {
        branch = applied.branch;
        commit = applied.commit;
        diffStat = applied.diffStat;
      }
    }
  }

  const notes: SeatNote[] = summary.receipts.map((r) => ({
    seat: r.seat,
    passed: r.passed,
    changedLines: r.changedLines,
    text: readSeatFinalText(summary.runDir, r.seat),
  }));

  pruneAssayRuns(workRoot, { keepDirs: 5, pruneWorktreesIn: summary.runDir });

  return {
    ok: passedCount > 0 && (!landReceipt || landReceipt.test.passed),
    repoRoot: inferred.root,
    repoName: inferred.name,
    runDir: summary.runDir,
    branch,
    commit,
    diffStat,
    usd: totalUsd,
    attempts: summary.receipts.length,
    passed: passedCount,
    wardenBlocked,
    previewUrl,
    accrete,
    notes,
    summary,
    landReceipt,
  };
};
