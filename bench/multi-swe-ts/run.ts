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
import { mcnemarExact, pairedBootstrapDeltaCI, percentile, wilson95 } from "./stats.ts";

type ArmId = "1x-haiku" | "1x-sonnet" | "3x-haiku-naive" | "3x-haiku-bytecode";

interface ArmConfig {
  readonly id: ArmId;
  readonly model: string;
  readonly repeat: number;
  readonly parallel: number;
  readonly imprint: boolean;
  readonly raceToGreen: boolean;
  readonly graft: boolean;
  readonly perSeatCapUsd: number;
  readonly trialCapUsd: number;
  readonly usdPerMillion: { readonly input: number; readonly output: number };
}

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

interface TrialReceipt {
  readonly instance_id: string;
  readonly repo: string;
  readonly arm: ArmId;
  readonly model: string;
  readonly passed: boolean;
  readonly wallMs: number;
  readonly relayUsd: number;
  readonly billableUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly turns: number;
  readonly seatsPassed: number;
  readonly seatsTotal: number;
  readonly raceAborts: number;
  readonly shadowChecks: number;
  readonly mapBytes: number;
  readonly fromBinaryCache: boolean;
  readonly leakedHiddenOutput: boolean;
  readonly runDir: string;
  readonly gradeOutputTail: string;
}

const ARMS: readonly ArmConfig[] = [
  {
    id: "1x-haiku",
    model: "claude-haiku-4-5",
    repeat: 1,
    parallel: 1,
    imprint: false,
    raceToGreen: false,
    graft: false,
    perSeatCapUsd: 0.2,
    trialCapUsd: 0.2,
    usdPerMillion: { input: 1, output: 5 },
  },
  {
    id: "1x-sonnet",
    model: "claude-sonnet-4-6",
    repeat: 1,
    parallel: 1,
    imprint: false,
    raceToGreen: false,
    graft: false,
    perSeatCapUsd: 0.35,
    trialCapUsd: 0.35,
    usdPerMillion: { input: 3, output: 15 },
  },
  {
    id: "3x-haiku-naive",
    model: "claude-haiku-4-5",
    repeat: 3,
    parallel: 3,
    imprint: false,
    raceToGreen: false,
    graft: false,
    perSeatCapUsd: 0.15,
    trialCapUsd: 0.45,
    usdPerMillion: { input: 1, output: 5 },
  },
  {
    id: "3x-haiku-bytecode",
    model: "claude-haiku-4-5",
    repeat: 3,
    parallel: 3,
    imprint: true,
    raceToGreen: true,
    graft: true,
    perSeatCapUsd: 0.15,
    trialCapUsd: 0.45,
    usdPerMillion: { input: 1, output: 5 },
  },
];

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
const hardCapUsd = Number.parseFloat(parseArg("--hard-cap-usd", mode === "smoke" ? "2.0" : "25.0"));
const minutesPerSeat = Number.parseInt(parseArg("--minutes-per-seat", mode === "smoke" ? "4" : "6"), 10);
const preflightOnly = hasFlag("--preflight-only");
const resumeRun = hasFlag("--resume");
const runId = parseArg("--run-id", `${mode}-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}`);
const receiptsDir = join(import.meta.dir, "receipts", runId);
const trialsDir = join(receiptsDir, "trials");

const node20Bin = join(homedir(), ".nvm/versions/node/v20.19.0/bin");
const benchPath = existsSync(node20Bin) ? `${node20Bin}:${process.env.PATH ?? ""}` : (process.env.PATH ?? "");
const benchEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
  ...(process.env as Record<string, string>),
  PATH: benchPath,
  CI: "true",
  ...extra,
});

const runCmd = async (
  cmd: readonly string[],
  cwd: string,
  envExtra: Record<string, string> = {},
  useNode20 = false,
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
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out, err };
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
  const instBase = join(root, ".tmp", "multi-swe-ts-work", inst.instance_id);
  const seedDir = join(instBase, "seed");
  const hiddenDir = join(instBase, "hidden");
  mkdirSync(hiddenDir, { recursive: true });

  if (!existsSync(join(seedDir, ".git")) || !existsSync(join(seedDir, "package.json"))) {
    rmSync(seedDir, { recursive: true, force: true });
    const clone = await runCmd(["git", "clone", "-q", mirror, seedDir], instBase);
    if (clone.code !== 0) throw new Error(`local clone failed for ${inst.instance_id}: ${clone.err}`);
  }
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

  const marker = join(seedDir, "node_modules", ".assay-installed-sha");
  const installedSha = existsSync(marker) ? readFileSync(marker, "utf8").trim() : "";
  if (installedSha !== inst.base_sha) {
    console.log(`[${inst.instance_id}] installing dependencies on Node 20...`);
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
    writeFileSync(marker, `${inst.base_sha}\n`);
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
    if (inst.org === "vuejs") {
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
    if (inst.org === "vuejs") {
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
      throw new Error(`preflight FAILED for ${inst.instance_id}: untouched repo PASSED hidden grader!`);
    }
    if (!goldPassed) {
      throw new Error(
        `preflight FAILED for ${inst.instance_id}: gold fix_patch FAILED hidden grader:\n${rGold.out.slice(-800)}\n${rGold.err.slice(-800)}`,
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

const findAssayJson = (dir: string): string => {
  const direct = join(dir, "assay.json");
  if (existsSync(direct)) return direct;
  for (const entry of readdirSync(dir)) {
    const nested = join(dir, entry, "assay.json");
    if (existsSync(nested)) return nested;
  }
  throw new Error(`missing assay.json under ${dir}`);
};

const readRelayTotals = (
  relayLogPath: string,
  usdPerMillion: { readonly input: number; readonly output: number },
): {
  readonly relayUsd: number;
  readonly listPriceUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
} => {
  let relayUsd = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  if (existsSync(relayLogPath)) {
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
  const listPriceUsd =
    (inputTokens * usdPerMillion.input +
      outputTokens * usdPerMillion.output +
      cacheReadTokens * (usdPerMillion.input * 0.1) +
      cacheWriteTokens * (usdPerMillion.input * 1.25)) /
    1_000_000;
  return {
    relayUsd: Number(relayUsd.toFixed(6)),
    listPriceUsd: Number(listPriceUsd.toFixed(6)),
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
  };
};

const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
const selectedInstances =
  mode === "smoke"
    ? manifest.instances.filter((i) => manifest.smokeInstanceIds.includes(i.instance_id))
    : manifest.instances;

console.log(
  `Multi-SWE-bench TS harness | mode=${mode} | instances=${selectedInstances.length} | hardCap=$${hardCapUsd.toFixed(2)} | preflightOnly=${preflightOnly}`,
);

const rawRows = await loadRawRows(selectedInstances);
const prepared = new Map<
  string,
  { seedDir: string; hiddenDir: string; gradeScript: string; testCmd: string; row: RawRow }
>();

for (const inst of selectedInstances) {
  const row = rawRows.get(inst.instance_id);
  if (!row) throw new Error(`missing raw row for ${inst.instance_id}`);
  const env = await prepareInstanceWorkdir(inst, row);
  const pf = await verifyPreflight(inst, env.seedDir, env.hiddenDir, env.gradeScript);
  console.log(
    `[preflight PASS] ${inst.instance_id} untouched=FAIL gold=PASS (${(pf.ms / 1000).toFixed(1)}s)`,
  );
  prepared.set(inst.instance_id, { ...env, row });
}

if (preflightOnly) {
  console.log("PREFLIGHT COMPLETE — $0.00 spent");
  process.exit(0);
}

ensureRelayEnv();
mkdirSync(trialsDir, { recursive: true });

const manifestSha = createHash("sha256").update(readFileSync(manifestPath)).digest("hex");
const assayCommit = (await runCmd(["git", "rev-parse", "--short", "HEAD"], root)).out.trim();
writeFileSync(
  join(receiptsDir, "config.json"),
  `${JSON.stringify(
    {
      runId,
      mode,
      startedAt: new Date().toISOString(),
      assayCommit,
      manifestSha256: manifestSha,
      hardCapUsd,
      minutesPerSeat,
      instances: selectedInstances.map((i) => i.instance_id),
      arms: ARMS,
    },
    null,
    2,
  )}\n`,
);

let cumulativeUsd = 0;
let budgetExhausted = false;
const ledgerRows: Array<Record<string, unknown>> = [];
const trials: TrialReceipt[] = [];
const MIN_RESERVE_USD = 0.05;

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

for (let i = 0; i < selectedInstances.length; i++) {
  const inst = selectedInstances[i];
  if (!inst) continue;
  const prep = prepared.get(inst.instance_id);
  if (!prep) continue;
  const rotatedArms = [...ARMS.slice(i % ARMS.length), ...ARMS.slice(0, i % ARMS.length)];

  for (const arm of rotatedArms) {
    const existingTrialPath = join(trialsDir, `${inst.instance_id}__${arm.id}.json`);
    if (resumeRun && existsSync(existingTrialPath)) {
      const prevTrial = JSON.parse(readFileSync(existingTrialPath, "utf8")) as TrialReceipt;
      trials.push(prevTrial);
      console.log(
        `[${inst.instance_id}] ${arm.id.padEnd(18)} RESUMED ${prevTrial.passed ? "PASS" : "FAIL"} usd=$${prevTrial.billableUsd.toFixed(4)}`,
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

    const trialBudget = Number(Math.min(arm.trialCapUsd, remaining).toFixed(4));
    const seatCap = Number(Math.min(arm.perSeatCapUsd, trialBudget).toFixed(4));
    const planRoot = join(
      tmpdir(),
      `assay-mswe-plan-${inst.instance_id}-${arm.id}-${Date.now().toString(36)}`,
    );
    mkdirSync(planRoot, { recursive: true });
    const taskFile = join(planRoot, "task.md");
    writeFileSync(taskFile, renderProblemPrompt(inst, prep.row, prep.testCmd));
    const planFile = join(planRoot, "plan.json");
    const planObj = {
      name: `${inst.instance_id}-${arm.id}`,
      repo: prep.seedDir,
      deps: prep.seedDir,
      model: arm.model,
      parallel: arm.parallel,
      minutesPerSeat,
      worstCaseUsdPerSeat: seatCap,
      budgetUsd: trialBudget,
      repeat: arm.repeat,
      hidden: [prep.hiddenDir],
      raceToGreen: arm.raceToGreen,
      graft: arm.graft,
      imprint: arm.imprint ? { targetedSlice: true, slice: false, maxMapBytes: 1500 } : false,
      test: prep.testCmd,
      seats: [
        {
          id: "solve",
          task: taskFile,
          writable: ["*"],
          grade: `bash "${prep.gradeScript}"`,
        },
      ],
    };
    writeFileSync(planFile, `${JSON.stringify(planObj, null, 2)}\n`);

    const outDir = join(tmpdir(), `assay-mswe-run-${inst.instance_id}-${arm.id}-${Date.now().toString(36)}`);
    const t0 = performance.now();
    const res = await runCmd(
      ["bun", "run", join(root, "packages/runner/src/cli.ts"), "run", planFile, "--out", outDir],
      root,
      {
        ASSAY_USD_PER_M_INPUT: String(arm.usdPerMillion.input),
        ASSAY_USD_PER_M_OUTPUT: String(arm.usdPerMillion.output),
      },
    );
    const wallMs = Math.round(performance.now() - t0);
    rmSync(planRoot, { recursive: true, force: true });

    let receipt: TrialReceipt;
    if (res.code !== 0) {
      throw new Error(
        `trial ${inst.instance_id} [${arm.id}] exited ${res.code}:\n${res.err.slice(-1000)}\n${res.out.slice(-1000)}`,
      );
    }
    let assayJsonPath: string;
    try {
      assayJsonPath = findAssayJson(outDir);
    } catch (e) {
      throw new Error(`${String(e)}\nstdout:\n${res.out.slice(-1000)}\nstderr:\n${res.err.slice(-1000)}`);
    }
    const runSubDir = resolve(assayJsonPath, "..");
    const fleet = JSON.parse(readFileSync(assayJsonPath, "utf8")) as FleetReceipt;
    const relayTotals = readRelayTotals(join(runSubDir, "relay.jsonl"), arm.usdPerMillion);
    const seatSumUsd = Number(fleet.receipts.reduce((s, r) => s + r.usd, 0).toFixed(6));
    const billableUsd = Number(Math.max(seatSumUsd, relayTotals.relayUsd).toFixed(4));
    cumulativeUsd = Number((cumulativeUsd + billableUsd).toFixed(4));

    const passed = fleet.receipts.some((r) => r.passed);
    const winningSeat = fleet.receipts.find((r) => r.passed) ?? fleet.receipts[0];
    receipt = {
      instance_id: inst.instance_id,
      repo: `${inst.org}/${inst.repo}`,
      arm: arm.id,
      model: arm.model,
      passed,
      wallMs,
      relayUsd: seatSumUsd,
      billableUsd,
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
    trials.push(receipt);
    writeFileSync(
      join(trialsDir, `${inst.instance_id}__${arm.id}.json`),
      `${JSON.stringify(receipt, null, 2)}\n`,
    );
    ledgerRows.push({
      at: new Date().toISOString(),
      instance_id: inst.instance_id,
      arm: arm.id,
      passed,
      billableUsd,
      seatSumUsd,
      relayLogUsd: relayTotals.relayUsd,
      listPriceUsd: relayTotals.listPriceUsd,
      cumulativeUsd,
      remainingBudgetUsd: Number((hardCapUsd - cumulativeUsd).toFixed(4)),
    });
    writeFileSync(join(receiptsDir, "ledger.json"), `${JSON.stringify(ledgerRows, null, 2)}\n`);

    console.log(
      `[${inst.instance_id}] ${arm.id.padEnd(18)} ${passed ? "PASS" : "FAIL"} wall=${(wallMs / 1000).toFixed(1)}s usd=$${billableUsd.toFixed(4)} cum=$${cumulativeUsd.toFixed(4)}/$${hardCapUsd.toFixed(2)} turns=${receipt.turns} aborts=${receipt.raceAborts}`,
    );
  }
  if (budgetExhausted) break;
}

const byArm: Record<string, unknown> = {};
for (const arm of ARMS) {
  const rows = trials.filter((t) => t.arm === arm.id);
  const solved = rows.filter((r) => r.passed);
  const totalUsd = Number(rows.reduce((s, r) => s + r.billableUsd, 0).toFixed(4));
  const wallsAll = rows.map((r) => r.wallMs);
  const wallsSolved = solved.map((r) => r.wallMs);
  byArm[arm.id] = {
    model: arm.model,
    trials: rows.length,
    passed: solved.length,
    wilson95: wilson95(solved.length, rows.length),
    totalUsd,
    meanUsdPerTrial: rows.length > 0 ? Number((totalUsd / rows.length).toFixed(4)) : 0,
    usdPerSolvedPr: solved.length > 0 ? Number((totalUsd / solved.length).toFixed(4)) : null,
    meanWallMs: rows.length > 0 ? Math.round(wallsAll.reduce((a, b) => a + b, 0) / rows.length) : 0,
    p50WallMs: percentile(wallsAll, 50),
    p90WallMs: percentile(wallsAll, 90),
    solvedP50WallMs: percentile(wallsSolved, 50),
    solvedP90WallMs: percentile(wallsSolved, 90),
    totalTurns: rows.reduce((s, r) => s + r.turns, 0),
    totalRaceAborts: rows.reduce((s, r) => s + r.raceAborts, 0),
    totalShadowChecks: rows.reduce((s, r) => s + r.shadowChecks, 0),
    meanMapBytes: rows.length > 0 ? Math.round(rows.reduce((s, r) => s + r.mapBytes, 0) / rows.length) : 0,
  };
}

const pairCompare = (armA: ArmId, armB: ArmId) => {
  const mapA = new Map(trials.filter((t) => t.arm === armA).map((t) => [t.instance_id, t]));
  const mapB = new Map(trials.filter((t) => t.arm === armB).map((t) => [t.instance_id, t]));
  const shared = [...mapA.keys()].filter((id) => mapB.has(id));
  const pairs = shared.map((id) => ({
    first: Boolean(mapA.get(id)?.passed),
    second: Boolean(mapB.get(id)?.passed),
  }));
  const usdDeltas = shared.map((id) => (mapB.get(id)?.billableUsd ?? 0) - (mapA.get(id)?.billableUsd ?? 0));
  const wallDeltas = shared.map((id) => (mapB.get(id)?.wallMs ?? 0) - (mapA.get(id)?.wallMs ?? 0));
  return {
    pairedInstances: shared.length,
    mcnemar: mcnemarExact(pairs),
    usdDeltaCI: pairedBootstrapDeltaCI(usdDeltas),
    wallMsDeltaCI: pairedBootstrapDeltaCI(wallDeltas),
  };
};

const summary = {
  runId,
  mode,
  finishedAt: new Date().toISOString(),
  assayCommit,
  hardCapUsd,
  cumulativeUsd,
  budgetExhausted,
  byArm,
  comparisons: {
    "3x-haiku-bytecode_vs_3x-haiku-naive": pairCompare("3x-haiku-naive", "3x-haiku-bytecode"),
    "3x-haiku-bytecode_vs_1x-sonnet": pairCompare("1x-sonnet", "3x-haiku-bytecode"),
    "3x-haiku-bytecode_vs_1x-haiku": pairCompare("1x-haiku", "3x-haiku-bytecode"),
  },
};

writeFileSync(join(receiptsDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
console.log("\n=== MULTI-SWE-BENCH TS SUMMARY ===");
console.log(JSON.stringify(summary, null, 2));
