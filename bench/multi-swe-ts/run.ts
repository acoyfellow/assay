import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { ensureRelayEnv } from "../../packages/runner/src/quick.ts";
import {
  ARMS,
  buildBenchmarkSummary,
  executeCascadeArm,
  type StageExecResult,
  shuffleArmsForInstance,
  type TrialReceipt,
} from "./harness-core.ts";

interface ManifestInstance {
  readonly instance_id: string;
  readonly org: string;
  readonly repo: string;
  readonly number: number;
  readonly base_sha: string;
  readonly title: string;
  readonly dataset_file: string;
  readonly fix_files: readonly string[];
  readonly test_files: readonly string[];
  readonly f2p_count: number;
  readonly p2p_count: number;
}

interface Manifest {
  readonly benchmark: string;
  readonly seed: number;
  readonly smokeInstanceIds: readonly string[];
  readonly instances: readonly ManifestInstance[];
}

interface RawRow {
  readonly org: string;
  readonly repo: string;
  readonly number: number;
  readonly instance_id?: string;
  readonly title: string;
  readonly body?: string;
  readonly base: { readonly sha: string };
  readonly resolved_issues?: ReadonlyArray<{
    readonly number?: number;
    readonly title?: string;
    readonly body?: string;
  }>;
  readonly fix_patch: string;
  readonly test_patch: string;
}

interface RelayLogEntry {
  readonly seat?: string;
  readonly status?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly usd?: number;
}

interface SeatReceipt {
  readonly seat: string;
  readonly task: string;
  readonly outcome: string;
  readonly killedBy?: string;
  readonly passed: boolean;
  readonly gradeOutput: string;
  readonly turns: number;
  readonly usd: number;
  readonly ms: number;
  readonly changedLines: number;
}

interface FleetReceipt {
  readonly assayId: string;
  readonly receipts: readonly SeatReceipt[];
  readonly imprint?: { readonly mapBytes?: number; readonly fromBinaryCache?: boolean };
  readonly race?: {
    readonly winners?: Record<string, string>;
    readonly abortedSeats?: readonly string[];
    readonly shadowChecks?: number;
    readonly leakedHiddenOutput?: boolean;
  };
}

const root = resolve(import.meta.dir, "../..");
const manifestPath = join(import.meta.dir, "manifest.json");
const datasetCacheDir = join(root, ".tmp", "multi-swe-ts-cache");
const reposCacheDir = join(root, ".tmp", "multi-swe-ts-repos");

const parseArg = (name: string, fallback: string): string => {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && process.argv[idx + 1] ? (process.argv[idx + 1] ?? fallback) : fallback;
};
const hasFlag = (name: string): boolean => process.argv.includes(name);

const mode = parseArg("--mode", "smoke");
const hardCapUsd = Number.parseFloat(parseArg("--hard-cap-usd", mode === "smoke" ? "1.5" : "25.0"));
const minutesPerSeat = Number.parseInt(parseArg("--minutes-per-seat", mode === "smoke" ? "4" : "5"), 10);
const preflightOnly = hasFlag("--preflight-only");
const resumeRun = hasFlag("--resume");
const dryRunCascade = hasFlag("--dry-run-cascade");
const runId = parseArg("--run-id", `${mode}-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}`);
const receiptsDir = join(import.meta.dir, "receipts", runId);
const trialsDir = join(receiptsDir, "trials");

const node20Bin = join(homedir(), ".nvm/versions/node/v20.19.0/bin");
const benchPath = existsSync(node20Bin) ? `${node20Bin}:${process.env.PATH ?? ""}` : (process.env.PATH ?? "");

const runCmd = async (
  cmd: readonly string[],
  cwd: string,
  envExtra: Record<string, string> = {},
  useNode20 = false,
  timeoutMs?: number,
): Promise<{ code: number; out: string; err: string }> => {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    ...(useNode20 ? { PATH: benchPath, CI: "true" } : {}),
    ...envExtra,
  };
  const proc = Bun.spawn([...cmd], {
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = timeoutMs
    ? setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {}
      }, timeoutMs)
    : null;
  try {
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, out, err };
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const loadRawRows = async (targets: readonly ManifestInstance[]): Promise<Map<string, RawRow>> => {
  const wanted = new Set(targets.map((t) => t.instance_id));
  const files = [...new Set(targets.map((t) => t.dataset_file))];
  const found = new Map<string, RawRow>();
  for (const file of files) {
    const localPath = join(datasetCacheDir, file.replaceAll("/", "__"));
    if (!existsSync(localPath)) {
      throw new Error(
        `dataset cache missing: ${localPath}; run bun bench/multi-swe-ts/select-manifest.ts first`,
      );
    }
    const rl = createInterface({
      input: createReadStream(localPath, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });
    for await (const line of rl) {
      if (!line.trim()) continue;
      const row = JSON.parse(line) as RawRow;
      const id = row.instance_id ?? `${row.org}__${row.repo}-${row.number}`;
      if (wanted.has(id)) found.set(id, row);
    }
  }
  return found;
};

const ensureRepoMirror = async (org: string, repo: string): Promise<string> => {
  mkdirSync(reposCacheDir, { recursive: true });
  const repoDir = join(reposCacheDir, `${org}__${repo}.git`);
  if (!existsSync(join(repoDir, "HEAD"))) {
    rmSync(repoDir, { recursive: true, force: true });
    console.log(`cloning https://github.com/${org}/${repo}.git (bare mirror)...`);
    const res = await runCmd(
      ["git", "clone", "--bare", `https://github.com/${org}/${repo}.git`, repoDir],
      reposCacheDir,
    );
    if (res.code !== 0) {
      throw new Error(`git clone ${org}/${repo} failed: ${res.err}`);
    }
  }
  return repoDir;
};

const buildTestCommand = (
  org: string,
  repo: string,
  testFiles: readonly string[],
  seedDir: string,
): string => {
  const quoted = testFiles.map((f) => JSON.stringify(f)).join(" ");
  let pkg: {
    scripts?: Record<string, string>;
    devDependencies?: Record<string, string>;
    dependencies?: Record<string, string>;
  } = {};
  try {
    pkg = JSON.parse(readFileSync(join(seedDir, "package.json"), "utf8")) as typeof pkg;
  } catch {}
  const hasVitest =
    existsSync(join(seedDir, "node_modules/.bin/vitest")) ||
    Boolean(pkg.devDependencies?.vitest) ||
    Boolean(pkg.dependencies?.vitest);
  const hasJest =
    existsSync(join(seedDir, "node_modules/.bin/jest")) ||
    Boolean(pkg.devDependencies?.jest) ||
    Boolean(pkg.dependencies?.jest);

  if (org === "vuejs" && repo === "core") {
    if (hasVitest) return `pnpm exec vitest run ${quoted}`;
    return `pnpm run test-unit --run ${quoted}`;
  }
  if (org === "darkreader" && repo === "darkreader") {
    if (pkg.scripts?.["test:unit"]) return `npm run test:unit -- --runInBand ${quoted}`;
    return `npm test -- --runInBand ${quoted}`;
  }
  if (hasVitest) {
    return existsSync(join(seedDir, "pnpm-lock.yaml"))
      ? `pnpm exec vitest run ${quoted}`
      : `npx vitest run ${quoted}`;
  }
  if (hasJest) {
    if (pkg.scripts?.["test:unit"]) return `npm run test:unit -- --runInBand ${quoted}`;
    return `npx jest --runInBand ${quoted}`;
  }
  return "npm test";
};

const prepareInstanceWorkdir = async (
  inst: ManifestInstance,
  row: RawRow,
): Promise<{
  readonly seedDir: string;
  readonly hiddenDir: string;
  readonly gradeScript: string;
  readonly testCmd: string;
}> => {
  const mirror = await ensureRepoMirror(inst.org, inst.repo);
  const instBase = join(root, ".tmp", "multi-swe-ts-work", `${inst.org}__${inst.repo}`);
  const seedDir = join(instBase, "seed");
  const hiddenDir = join(instBase, "hidden", inst.instance_id);
  mkdirSync(hiddenDir, { recursive: true });

  if (!existsSync(join(seedDir, ".git")) || !existsSync(join(seedDir, "package.json"))) {
    rmSync(seedDir, { recursive: true, force: true });
    const clone = await runCmd(["git", "clone", "-q", mirror, seedDir], instBase);
    if (clone.code !== 0) throw new Error(`local clone failed for ${inst.instance_id}: ${clone.err}`);
  }
  await runCmd(["git", "worktree", "prune"], seedDir);
  const reset = await runCmd(["git", "reset", "--hard", "HEAD"], seedDir);
  if (reset.code !== 0) throw new Error(`git reset failed: ${reset.err}`);
  await runCmd(["git", "clean", "-fdx", "-e", "node_modules", "-e", "**/node_modules"], seedDir);
  let co = await runCmd(["git", "checkout", "-q", inst.base_sha], seedDir);
  if (co.code !== 0) {
    await runCmd(["git", "fetch", `https://github.com/${inst.org}/${inst.repo}.git`, inst.base_sha], seedDir);
    co = await runCmd(["git", "checkout", "-q", inst.base_sha], seedDir);
    if (co.code !== 0) throw new Error(`git checkout ${inst.base_sha} failed: ${co.err}`);
  }
  if (!existsSync(join(seedDir, "package.json"))) {
    throw new Error(`package.json missing after checkout of ${inst.base_sha} in ${seedDir}`);
  }

  const marker = join(seedDir, "node_modules", ".assay-installed-lockhash");
  const lockFile = inst.org === "vuejs" ? "pnpm-lock.yaml" : "package-lock.json";
  const lockPath = join(seedDir, lockFile);
  const lockHash = existsSync(lockPath)
    ? createHash("sha256").update(readFileSync(lockPath)).digest("hex").slice(0, 16)
    : inst.base_sha.slice(0, 16);
  const installedHash = existsSync(marker) ? readFileSync(marker, "utf8").trim() : "";
  if (installedHash !== lockHash) {
    console.log(`[${inst.instance_id}] installing dependencies on Node 20 (${lockFile}:${lockHash})...`);
    const installCmd =
      inst.org === "vuejs"
        ? ["pnpm", "install", "--frozen-lockfile"]
        : ["npm", "ci", "--no-audit", "--no-fund"];
    let instRes = await runCmd(installCmd, seedDir, {}, true);
    if (instRes.code !== 0) {
      const fallback =
        inst.org === "vuejs"
          ? ["pnpm", "install", "--no-frozen-lockfile"]
          : ["npm", "install", "--no-audit", "--no-fund"];
      instRes = await runCmd(fallback, seedDir, {}, true);
    }
    if (instRes.code !== 0) {
      throw new Error(`dependency install failed for ${inst.instance_id}:\n${instRes.err.slice(-800)}`);
    }
    mkdirSync(join(seedDir, "node_modules"), { recursive: true });
    writeFileSync(marker, `${lockHash}\n`);
  }

  const testPatchPath = join(hiddenDir, "test.patch");
  const fixPatchPath = join(hiddenDir, "fix.patch");
  writeFileSync(testPatchPath, row.test_patch);
  writeFileSync(fixPatchPath, row.fix_patch);

  const testCmd = buildTestCommand(inst.org, inst.repo, inst.test_files, seedDir);
  const gradeScript = join(hiddenDir, "grade.sh");
  writeFileSync(
    gradeScript,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      `export PATH="${benchPath}"`,
      "export CI=true",
      `git apply --whitespace=nowarn "${testPatchPath}"`,
      testCmd,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );

  return { seedDir, hiddenDir, gradeScript, testCmd };
};

const verifyPreflight = async (
  inst: ManifestInstance,
  seedDir: string,
  hiddenDir: string,
  gradeScript: string,
): Promise<{ untouchedFailed: boolean; goldPassed: boolean; ms: number }> => {
  const t0 = performance.now();
  const checkRoot = join(tmpdir(), `assay-mswe-preflight-${inst.instance_id}-${Date.now().toString(36)}`);
  const wtUntouched = join(checkRoot, "untouched");
  const wtGold = join(checkRoot, "gold");
  mkdirSync(checkRoot, { recursive: true });
  try {
    await runCmd(["git", "worktree", "prune"], seedDir);
    const w1 = await runCmd(["git", "worktree", "add", "--detach", wtUntouched, inst.base_sha], seedDir);
    if (w1.code !== 0) throw new Error(`worktree add untouched failed: ${w1.err}`);
    await runCmd(["ln", "-s", join(seedDir, "node_modules"), join(wtUntouched, "node_modules")], wtUntouched);
    if (inst.org === "vuejs" && existsSync(join(seedDir, "packages"))) {
      for (const pkg of readdirSync(join(seedDir, "packages"))) {
        const srcNm = join(seedDir, "packages", pkg, "node_modules");
        const dstNm = join(wtUntouched, "packages", pkg, "node_modules");
        if (existsSync(srcNm) && !existsSync(dstNm)) {
          await runCmd(["ln", "-s", srcNm, dstNm], wtUntouched);
        }
      }
    }
    const rUntouched = await runCmd(["bash", gradeScript], wtUntouched, {}, true);

    const w2 = await runCmd(["git", "worktree", "add", "--detach", wtGold, inst.base_sha], seedDir);
    if (w2.code !== 0) throw new Error(`worktree add gold failed: ${w2.err}`);
    await runCmd(["ln", "-s", join(seedDir, "node_modules"), join(wtGold, "node_modules")], wtGold);
    if (inst.org === "vuejs" && existsSync(join(seedDir, "packages"))) {
      for (const pkg of readdirSync(join(seedDir, "packages"))) {
        const srcNm = join(seedDir, "packages", pkg, "node_modules");
        const dstNm = join(wtGold, "packages", pkg, "node_modules");
        if (existsSync(srcNm) && !existsSync(dstNm)) {
          await runCmd(["ln", "-s", srcNm, dstNm], wtGold);
        }
      }
    }
    const applyFix = await runCmd(
      ["git", "apply", "--whitespace=nowarn", join(hiddenDir, "fix.patch")],
      wtGold,
    );
    if (applyFix.code !== 0) throw new Error(`gold fix.patch apply failed: ${applyFix.err}`);
    const rGold = await runCmd(["bash", gradeScript], wtGold, {}, true);

    const untouchedFailed = rUntouched.code !== 0;
    const goldPassed = rGold.code === 0;
    if (!untouchedFailed) {
      throw new Error(`preflight FAILED for ${inst.instance_id}: untouched repo PASSED hidden grader`);
    }
    if (!goldPassed) {
      throw new Error(
        `preflight FAILED for ${inst.instance_id}: gold fix_patch FAILED hidden grader:\n${rGold.out.slice(-600)}\n${rGold.err.slice(-600)}`,
      );
    }
    return { untouchedFailed, goldPassed, ms: Math.round(performance.now() - t0) };
  } finally {
    await runCmd(["git", "worktree", "remove", "--force", wtUntouched], seedDir);
    await runCmd(["git", "worktree", "remove", "--force", wtGold], seedDir);
    rmSync(checkRoot, { recursive: true, force: true });
  }
};

const renderProblemPrompt = (inst: ManifestInstance, row: RawRow, testCmd: string): string => {
  const issues = (row.resolved_issues ?? [])
    .map((i) => `### Issue #${i.number ?? "?"}: ${i.title ?? ""}\n\n${(i.body ?? "").slice(0, 4000)}`)
    .join("\n\n");
  return [
    `# Repository: ${inst.org}/${inst.repo}`,
    `# Instance: ${inst.instance_id}`,
    `# Title: ${inst.title}`,
    "",
    "Fix the bug described below in the repository source files.",
    "Do not modify unrelated files. Run targeted unit tests to verify your fix before finishing.",
    `Targeted test command hint: \`${testCmd}\``,
    "",
    issues || `### PR Description\n\n${(row.body ?? inst.title).slice(0, 4000)}`,
    "",
  ].join("\n");
};

const findAssayJson = (dir: string): string | null => {
  const direct = join(dir, "assay.json");
  if (existsSync(direct)) return direct;
  if (!existsSync(dir)) return null;
  for (const entry of readdirSync(dir)) {
    const nested = join(dir, entry, "assay.json");
    if (existsSync(nested)) return nested;
  }
  return null;
};

const findRelayLog = (dir: string): string | null => {
  const direct = join(dir, "relay.jsonl");
  if (existsSync(direct)) return direct;
  if (!existsSync(dir)) return null;
  for (const entry of readdirSync(dir)) {
    const nested = join(dir, entry, "relay.jsonl");
    if (existsSync(nested)) return nested;
  }
  return null;
};

const readRelayTotals = (relayLogPath: string | null) => {
  let relayUsd = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  if (relayLogPath && existsSync(relayLogPath)) {
    for (const line of readFileSync(relayLogPath, "utf8").split("\n").filter(Boolean)) {
      try {
        const entry = JSON.parse(line) as RelayLogEntry;
        relayUsd += entry.usd ?? 0;
        inputTokens += entry.inputTokens ?? 0;
        outputTokens += entry.outputTokens ?? 0;
        cacheReadTokens += entry.cacheReadTokens ?? 0;
        cacheWriteTokens += entry.cacheWriteTokens ?? 0;
      } catch {}
    }
  }
  return {
    relayUsd: Number(relayUsd.toFixed(6)),
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
  };
};

const pruneHeavyRunDir = (outDir: string): void => {
  if (!existsSync(outDir)) return;
  for (const sub of readdirSync(outDir)) {
    const runSub = join(outDir, sub);
    for (const heavy of ["repo.git", "land", "apply-worktree"]) {
      rmSync(join(runSub, heavy), { recursive: true, force: true });
    }
    try {
      for (const entry of readdirSync(runSub)) {
        for (const subHeavy of ["repo", "grade", "shadow"]) {
          rmSync(join(runSub, entry, subHeavy), { recursive: true, force: true });
        }
      }
    } catch {}
  }
};

const runAssayPlanInvocation = async (params: {
  readonly inst: ManifestInstance;
  readonly prep: { seedDir: string; hiddenDir: string; gradeScript: string; testCmd: string; row: RawRow };
  readonly label: string;
  readonly model: string;
  readonly repeat: number;
  readonly parallel: number;
  readonly imprint: boolean;
  readonly raceToGreen: boolean;
  readonly graft: boolean;
  readonly seatCapUsd: number;
  readonly trialBudgetUsd: number;
  readonly usdPerMillion: { readonly input: number; readonly output: number };
}): Promise<
  StageExecResult & {
    readonly seatsPassed: number;
    readonly seatsTotal: number;
    readonly raceAborts: number;
    readonly shadowChecks: number;
    readonly seatSumUsd: number;
    readonly relayLogUsd: number;
  }
> => {
  const planRoot = join(
    tmpdir(),
    `assay-mswe-plan-${params.inst.instance_id}-${params.label}-${Date.now().toString(36)}`,
  );
  mkdirSync(planRoot, { recursive: true });
  const taskFile = join(planRoot, "task.md");
  writeFileSync(taskFile, renderProblemPrompt(params.inst, params.prep.row, params.prep.testCmd));
  const planFile = join(planRoot, "plan.json");
  const planObj = {
    name: `${params.inst.instance_id}-${params.label}`,
    repo: params.prep.seedDir,
    deps: params.prep.seedDir,
    model: params.model,
    parallel: params.parallel,
    minutesPerSeat,
    worstCaseUsdPerSeat: params.seatCapUsd,
    budgetUsd: params.trialBudgetUsd,
    repeat: params.repeat,
    hidden: [params.prep.hiddenDir],
    raceToGreen: params.raceToGreen,
    graft: params.graft,
    imprint: params.imprint ? { targetedSlice: true, slice: false, maxMapBytes: 1500 } : false,
    test: params.prep.testCmd,
    seats: [
      {
        id: "solve",
        task: taskFile,
        writable: ["*"],
        grade: `bash "${params.prep.gradeScript}"`,
      },
    ],
  };
  writeFileSync(planFile, `${JSON.stringify(planObj, null, 2)}\n`);

  let outDir = "";
  let wallMs = 0;
  let res: { code: number; out: string; err: string } = { code: 1, out: "", err: "" };
  let assayJsonPath: string | null = null;
  let relayTotals = readRelayTotals(null);
  const maxTokens = params.model.includes("sonnet") ? "3072" : "4096";

  for (let attempt = 1; attempt <= 2; attempt++) {
    outDir = join(
      tmpdir(),
      `assay-mswe-run-${params.inst.instance_id}-${params.label}-${Date.now().toString(36)}`,
    );
    const t0 = performance.now();
    res = await runCmd(
      ["bun", "run", join(root, "packages/runner/src/cli.ts"), "run", planFile, "--out", outDir],
      root,
      {
        ASSAY_USD_PER_M_INPUT: String(params.usdPerMillion.input),
        ASSAY_USD_PER_M_OUTPUT: String(params.usdPerMillion.output),
        ASSAY_MAX_TOKENS: maxTokens,
      },
      false,
      (minutesPerSeat + 3) * 60_000,
    );
    wallMs += Math.round(performance.now() - t0);
    assayJsonPath = findAssayJson(outDir);
    relayTotals = readRelayTotals(findRelayLog(outDir));
    if (assayJsonPath || res.code !== 0 || relayTotals.relayUsd > 0 || attempt === 2) break;
    pruneHeavyRunDir(outDir);
  }
  rmSync(planRoot, { recursive: true, force: true });

  if (res.code !== 0 || !assayJsonPath) {
    const errMsg = `cli exit=${res.code} missingAssayJson=${!assayJsonPath}: ${(res.err || res.out).slice(-400).trim()}`;
    pruneHeavyRunDir(outDir);
    return {
      passed: false,
      wallMs,
      usd: Number(relayTotals.relayUsd.toFixed(4)),
      seatSumUsd: 0,
      relayLogUsd: relayTotals.relayUsd,
      inputTokens: relayTotals.inputTokens,
      outputTokens: relayTotals.outputTokens,
      cacheReadTokens: relayTotals.cacheReadTokens,
      cacheWriteTokens: relayTotals.cacheWriteTokens,
      turns: 0,
      seatsPassed: 0,
      seatsTotal: params.repeat,
      raceAborts: 0,
      shadowChecks: 0,
      mapBytes: 0,
      fromBinaryCache: false,
      leakedHiddenOutput: false,
      runDir: outDir,
      gradeOutputTail: errMsg.slice(-300),
      harnessError: errMsg,
    };
  }

  const runSubDir = resolve(assayJsonPath, "..");
  const fleet = JSON.parse(readFileSync(assayJsonPath, "utf8")) as FleetReceipt;
  const seatSumUsd = Number(fleet.receipts.reduce((s, r) => s + r.usd, 0).toFixed(6));
  const billableUsd = Number(Math.max(seatSumUsd, relayTotals.relayUsd).toFixed(4));
  const passed = fleet.receipts.some((r) => r.passed);
  const winningSeat = fleet.receipts.find((r) => r.passed) ?? fleet.receipts[0];
  pruneHeavyRunDir(outDir);

  return {
    passed,
    wallMs,
    usd: billableUsd,
    seatSumUsd,
    relayLogUsd: relayTotals.relayUsd,
    inputTokens: relayTotals.inputTokens,
    outputTokens: relayTotals.outputTokens,
    cacheReadTokens: relayTotals.cacheReadTokens,
    cacheWriteTokens: relayTotals.cacheWriteTokens,
    turns: fleet.receipts.reduce((s, r) => s + r.turns, 0),
    seatsPassed: fleet.receipts.filter((r) => r.passed).length,
    seatsTotal: fleet.receipts.length,
    raceAborts: fleet.race?.abortedSeats?.length ?? 0,
    shadowChecks: fleet.race?.shadowChecks ?? 0,
    mapBytes: fleet.imprint?.mapBytes ?? 0,
    fromBinaryCache: Boolean(fleet.imprint?.fromBinaryCache),
    leakedHiddenOutput: Boolean(fleet.race?.leakedHiddenOutput),
    runDir: runSubDir,
    gradeOutputTail: (winningSeat?.gradeOutput ?? "").slice(-300),
  };
};

const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
const selectedInstances =
  mode === "smoke"
    ? manifest.instances.filter((i) => manifest.smokeInstanceIds.includes(i.instance_id))
    : manifest.instances;

console.log(
  `Multi-SWE-bench TS 5-arm harness | mode=${mode} | instances=${selectedInstances.length} | hardCap=$${hardCapUsd.toFixed(2)} | resume=${resumeRun} | preflightOnly=${preflightOnly} | dryRunCascade=${dryRunCascade}`,
);

if (dryRunCascade) {
  const cascadeArm = ARMS.find((a) => a.id === "cascade-haiku-sonnet");
  if (!cascadeArm) throw new Error("missing cascade-haiku-sonnet arm");
  const passStage1 = await executeCascadeArm({
    arm: cascadeArm,
    remainingUsd: 25,
    minReserveUsd: 0.05,
    runStage1: async () => ({
      passed: true,
      wallMs: 4200,
      usd: 0.045,
      inputTokens: 12000,
      outputTokens: 400,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      turns: 6,
      mapBytes: 38993,
      fromBinaryCache: true,
      leakedHiddenOutput: false,
      runDir: "/tmp/dry-s1-pass",
      gradeOutputTail: "dry-run pass",
    }),
    runStage2: async () => {
      throw new Error("Stage 2 must not execute when Stage 1 passes");
    },
  });
  const escalateStage2 = await executeCascadeArm({
    arm: cascadeArm,
    remainingUsd: 25,
    minReserveUsd: 0.05,
    runStage1: async () => ({
      passed: false,
      wallMs: 6100,
      usd: 0.075,
      inputTokens: 20000,
      outputTokens: 600,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      turns: 11,
      mapBytes: 114526,
      fromBinaryCache: true,
      leakedHiddenOutput: false,
      runDir: "/tmp/dry-s1-fail",
      gradeOutputTail: "dry-run fail",
    }),
    runStage2: async () => ({
      passed: true,
      wallMs: 9300,
      usd: 0.095,
      inputTokens: 18000,
      outputTokens: 900,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      turns: 9,
      mapBytes: 114526,
      fromBinaryCache: true,
      leakedHiddenOutput: false,
      runDir: "/tmp/dry-s2-pass",
      gradeOutputTail: "dry-run s2 pass",
    }),
  });
  console.log(
    JSON.stringify(
      {
        dryRunCascade: "PASS",
        apiSpendUsd: 0,
        sampleArmOrders: [0, 1, 2].map((i) =>
          shuffleArmsForInstance(ARMS, manifest.seed, i).map((a) => a.id),
        ),
        stage1PassCase: passStage1.cascade,
        stage1FailEscalateCase: escalateStage2.cascade,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

const rawRows = await loadRawRows(selectedInstances);

if (preflightOnly) {
  for (const inst of selectedInstances) {
    const row = rawRows.get(inst.instance_id);
    if (!row) throw new Error(`missing raw row for ${inst.instance_id}`);
    const env = await prepareInstanceWorkdir(inst, row);
    const pf = await verifyPreflight(inst, env.seedDir, env.hiddenDir, env.gradeScript);
    console.log(
      `[preflight PASS] ${inst.instance_id} untouched=FAIL gold=PASS (${(pf.ms / 1000).toFixed(1)}s)`,
    );
  }
  console.log("PREFLIGHT COMPLETE — $0.00 spent");
  process.exit(0);
}

ensureRelayEnv();
mkdirSync(trialsDir, { recursive: true });

const manifestSha = createHash("sha256").update(readFileSync(manifestPath)).digest("hex");
const assayCommit = (await runCmd(["git", "rev-parse", "--short", "HEAD"], root)).out.trim();
const configPath = join(receiptsDir, "config.json");
if (!resumeRun || !existsSync(configPath)) {
  writeFileSync(
    configPath,
    `${JSON.stringify(
      {
        runId,
        mode,
        startedAt: new Date().toISOString(),
        assayCommit,
        manifestSha256: manifestSha,
        hardCapUsd,
        minutesPerSeat,
        interleaving: "per-instance randomized arm order (Mulberry32)",
        instances: selectedInstances.map((i) => i.instance_id),
        arms: ARMS,
      },
      null,
      2,
    )}\n`,
  );
}

let cumulativeUsd = 0;
let budgetExhausted = false;
const ledgerRows: Array<Record<string, unknown>> = [];
const trials: TrialReceipt[] = [];
const preflightErrors: Array<{ instance_id: string; reason: string }> = [];
const preflightPath = join(receiptsDir, "preflight.json");
const preflightStatus: Record<string, { ok: boolean; ms?: number; reason?: string }> =
  resumeRun && existsSync(preflightPath)
    ? (JSON.parse(readFileSync(preflightPath, "utf8")) as Record<
        string,
        { ok: boolean; ms?: number; reason?: string }
      >)
    : {};

for (const [id, st] of Object.entries(preflightStatus)) {
  if (!st.ok) preflightErrors.push({ instance_id: id, reason: st.reason ?? "preflight failed" });
}

if (resumeRun && existsSync(join(receiptsDir, "ledger.json"))) {
  const prevLedger = JSON.parse(readFileSync(join(receiptsDir, "ledger.json"), "utf8")) as Array<
    Record<string, unknown>
  >;
  ledgerRows.push(...prevLedger);
  for (const row of prevLedger) {
    const c = Number(row.cumulativeUsd ?? 0);
    if (c > cumulativeUsd) cumulativeUsd = c;
  }
}

const flushSummary = () => {
  const summary = buildBenchmarkSummary({
    runId,
    mode,
    assayCommit,
    hardCapUsd,
    cumulativeUsd,
    budgetExhausted,
    trials,
    preflightErrors,
  });
  writeFileSync(join(receiptsDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
};

const MIN_RESERVE_USD = 0.05;
const MIN_NEW_INSTANCE_RESERVE_USD = 0.15;

for (let i = 0; i < selectedInstances.length; i++) {
  const inst = selectedInstances[i];
  if (!inst) continue;

  const armOrder = shuffleArmsForInstance(ARMS, manifest.seed, i);
  const existingForInstance = armOrder.filter((a) =>
    existsSync(join(trialsDir, `${inst.instance_id}__${a.id}.json`)),
  );
  if (resumeRun && existingForInstance.length === ARMS.length) {
    for (const arm of armOrder) {
      const prev = JSON.parse(
        readFileSync(join(trialsDir, `${inst.instance_id}__${arm.id}.json`), "utf8"),
      ) as TrialReceipt;
      trials.push(prev);
    }
    console.log(`[${i + 1}/${selectedInstances.length}] ${inst.instance_id} RESUMED (5/5 arms complete)`);
    continue;
  }

  const remainingBeforeInst = Number((hardCapUsd - cumulativeUsd).toFixed(6));
  if (
    (existingForInstance.length === 0 && remainingBeforeInst < MIN_NEW_INSTANCE_RESERVE_USD) ||
    remainingBeforeInst < MIN_RESERVE_USD
  ) {
    console.log(
      `[HARD SPEND GUARD] cumulative=$${cumulativeUsd.toFixed(4)} / $${hardCapUsd.toFixed(2)} (remaining $${remainingBeforeInst.toFixed(4)}) — halting fail-closed before ${inst.instance_id}`,
    );
    budgetExhausted = true;
    break;
  }

  const row = rawRows.get(inst.instance_id);
  if (!row) {
    preflightStatus[inst.instance_id] = { ok: false, reason: "missing raw row" };
    preflightErrors.push({ instance_id: inst.instance_id, reason: "missing raw row" });
    writeFileSync(preflightPath, `${JSON.stringify(preflightStatus, null, 2)}\n`);
    continue;
  }

  let prep: { seedDir: string; hiddenDir: string; gradeScript: string; testCmd: string; row: RawRow };
  try {
    const env = await prepareInstanceWorkdir(inst, row);
    if (!preflightStatus[inst.instance_id]?.ok) {
      const pf = await verifyPreflight(inst, env.seedDir, env.hiddenDir, env.gradeScript);
      preflightStatus[inst.instance_id] = { ok: true, ms: pf.ms };
      writeFileSync(preflightPath, `${JSON.stringify(preflightStatus, null, 2)}\n`);
      console.log(
        `[${i + 1}/${selectedInstances.length}] [preflight PASS] ${inst.instance_id} untouched=FAIL gold=PASS (${(pf.ms / 1000).toFixed(1)}s) | order=${armOrder.map((a) => a.id).join(",")}`,
      );
    }
    prep = { ...env, row };
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 400) : String(error);
    preflightStatus[inst.instance_id] = { ok: false, reason };
    preflightErrors.push({ instance_id: inst.instance_id, reason });
    writeFileSync(preflightPath, `${JSON.stringify(preflightStatus, null, 2)}\n`);
    console.log(
      `[${i + 1}/${selectedInstances.length}] [preflight ENV_ERROR] ${inst.instance_id}: ${reason}`,
    );
    flushSummary();
    continue;
  }

  for (const arm of armOrder) {
    const existingPath = join(trialsDir, `${inst.instance_id}__${arm.id}.json`);
    if (resumeRun && existsSync(existingPath)) {
      const prev = JSON.parse(readFileSync(existingPath, "utf8")) as TrialReceipt;
      trials.push(prev);
      console.log(
        `  [${inst.instance_id}] ${arm.id.padEnd(20)} RESUMED ${prev.passed ? "PASS" : "FAIL"} usd=$${prev.billableUsd.toFixed(4)}`,
      );
      continue;
    }

    const remaining = Number((hardCapUsd - cumulativeUsd).toFixed(6));
    if (remaining < MIN_RESERVE_USD) {
      console.log(
        `[HARD SPEND GUARD] cumulative=$${cumulativeUsd.toFixed(4)} >= cap=$${hardCapUsd.toFixed(2)} — halting fail-closed`,
      );
      budgetExhausted = true;
      break;
    }

    let receipt: TrialReceipt;
    if (arm.kind === "cascade") {
      const cascaded = await executeCascadeArm({
        arm,
        remainingUsd: remaining,
        minReserveUsd: MIN_RESERVE_USD,
        runStage1: (budgetUsd) =>
          runAssayPlanInvocation({
            inst,
            prep,
            label: "cascade-s1-haiku",
            model: arm.model,
            repeat: 1,
            parallel: 1,
            imprint: arm.imprint,
            raceToGreen: false,
            graft: false,
            seatCapUsd: budgetUsd,
            trialBudgetUsd: budgetUsd,
            usdPerMillion: arm.usdPerMillion,
          }),
        runStage2: (budgetUsd) =>
          runAssayPlanInvocation({
            inst,
            prep,
            label: "cascade-s2-sonnet",
            model: arm.stage2Model ?? "claude-sonnet-4-6",
            repeat: 1,
            parallel: 1,
            imprint: arm.imprint,
            raceToGreen: false,
            graft: false,
            seatCapUsd: budgetUsd,
            trialBudgetUsd: budgetUsd,
            usdPerMillion: arm.stage2UsdPerMillion ?? { input: 3, output: 15 },
          }),
      });
      cumulativeUsd = Number((cumulativeUsd + cascaded.billableUsd).toFixed(4));
      receipt = {
        instance_id: inst.instance_id,
        repo: `${inst.org}/${inst.repo}`,
        arm: arm.id,
        model: `${arm.model} -> ${arm.stage2Model ?? "claude-sonnet-4-6"}`,
        passed: cascaded.passed,
        wallMs: cascaded.wallMs,
        relayUsd: cascaded.billableUsd,
        billableUsd: cascaded.billableUsd,
        inputTokens: cascaded.inputTokens,
        outputTokens: cascaded.outputTokens,
        cacheReadTokens: cascaded.cacheReadTokens,
        cacheWriteTokens: cascaded.cacheWriteTokens,
        turns: cascaded.turns,
        seatsPassed: cascaded.passed ? 1 : 0,
        seatsTotal: cascaded.cascade.escalated ? 2 : 1,
        raceAborts: 0,
        shadowChecks: 0,
        mapBytes: cascaded.mapBytes,
        fromBinaryCache: cascaded.fromBinaryCache,
        leakedHiddenOutput: cascaded.leakedHiddenOutput,
        ...(cascaded.harnessError ? { harnessError: cascaded.harnessError } : {}),
        cascade: cascaded.cascade,
        runDir: cascaded.runDir,
        gradeOutputTail: cascaded.gradeOutputTail,
      };
      if (cascaded.budgetHaltedBeforeStage2) budgetExhausted = true;
    } else {
      const trialBudget = Number(Math.min(arm.trialCapUsd, remaining).toFixed(4));
      const seatCap = Number(Math.min(arm.perSeatCapUsd, trialBudget).toFixed(4));
      const res = await runAssayPlanInvocation({
        inst,
        prep,
        label: arm.id,
        model: arm.model,
        repeat: arm.repeat,
        parallel: arm.parallel,
        imprint: arm.imprint,
        raceToGreen: arm.raceToGreen,
        graft: arm.graft,
        seatCapUsd: seatCap,
        trialBudgetUsd: trialBudget,
        usdPerMillion: arm.usdPerMillion,
      });
      cumulativeUsd = Number((cumulativeUsd + res.usd).toFixed(4));
      receipt = {
        instance_id: inst.instance_id,
        repo: `${inst.org}/${inst.repo}`,
        arm: arm.id,
        model: arm.model,
        passed: res.passed,
        wallMs: res.wallMs,
        relayUsd: res.usd,
        billableUsd: res.usd,
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        cacheReadTokens: res.cacheReadTokens,
        cacheWriteTokens: res.cacheWriteTokens,
        turns: res.turns,
        seatsPassed: res.seatsPassed,
        seatsTotal: res.seatsTotal,
        raceAborts: res.raceAborts,
        shadowChecks: res.shadowChecks,
        mapBytes: res.mapBytes,
        fromBinaryCache: res.fromBinaryCache,
        leakedHiddenOutput: res.leakedHiddenOutput,
        ...(res.harnessError ? { harnessError: res.harnessError } : {}),
        runDir: res.runDir,
        gradeOutputTail: res.gradeOutputTail,
      };
    }

    trials.push(receipt);
    writeFileSync(existingPath, `${JSON.stringify(receipt, null, 2)}\n`);
    ledgerRows.push({
      at: new Date().toISOString(),
      instance_id: inst.instance_id,
      arm: arm.id,
      passed: receipt.passed,
      billableUsd: receipt.billableUsd,
      cumulativeUsd,
      remainingBudgetUsd: Number((hardCapUsd - cumulativeUsd).toFixed(4)),
      ...(receipt.cascade ? { cascade: receipt.cascade } : {}),
      ...(receipt.harnessError ? { harnessError: receipt.harnessError } : {}),
    });
    writeFileSync(join(receiptsDir, "ledger.json"), `${JSON.stringify(ledgerRows, null, 2)}\n`);
    flushSummary();

    const extra = receipt.cascade
      ? `escalated=${receipt.cascade.escalated} s1=$${receipt.cascade.stage1Usd.toFixed(4)} s2=$${receipt.cascade.stage2Usd.toFixed(4)}`
      : `aborts=${receipt.raceAborts} shadow=${receipt.shadowChecks}`;
    console.log(
      `  [${inst.instance_id}] ${arm.id.padEnd(20)} ${receipt.passed ? "PASS" : "FAIL"} wall=${(receipt.wallMs / 1000).toFixed(1)}s usd=$${receipt.billableUsd.toFixed(4)} cum=$${cumulativeUsd.toFixed(4)}/$${hardCapUsd.toFixed(2)} turns=${receipt.turns} ${extra}`,
    );

    if (budgetExhausted || cumulativeUsd >= hardCapUsd) {
      budgetExhausted = true;
      break;
    }
  }
  if (budgetExhausted) break;
}

const finalSummary = flushSummary();
console.log("\n=== MULTI-SWE-BENCH TS 5-ARM FINAL SUMMARY ===");
console.log(JSON.stringify(finalSummary, null, 2));
