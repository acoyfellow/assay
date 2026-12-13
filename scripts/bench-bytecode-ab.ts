import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ensureRelayEnv } from "../packages/runner/src/quick.ts";

type Arm = "baseline" | "bytecode";

interface SeatReceipt {
  readonly task: string;
  readonly seat: string;
  readonly passed: boolean;
  readonly outcome: string;
  readonly killedBy?: string | null;
  readonly usd: number;
  readonly turns: number;
  readonly ms: number;
}

interface FleetReceipt {
  readonly assayId: string;
  readonly receipts: readonly SeatReceipt[];
  readonly imprint?: {
    readonly mapBytes?: number;
    readonly fromBinaryCache?: boolean;
  };
  readonly race?: {
    readonly winners?: Record<string, string>;
    readonly abortedSeats?: readonly string[];
    readonly shadowChecks?: number;
    readonly leakedHiddenOutput?: boolean;
  };
}

interface TaskBreakdown {
  readonly passed: boolean;
  readonly usd: number;
  readonly turns: number;
  readonly maxWallMs: number;
  readonly winner: string | null;
}

interface Trial {
  readonly round: number;
  readonly arm: Arm;
  readonly runDir: string;
  readonly wallMs: number;
  readonly usd: number;
  readonly turns: number;
  readonly seatsPassed: number;
  readonly seatsTotal: number;
  readonly tasksPassed: number;
  readonly tasksTotal: number;
  readonly mapBytes: number;
  readonly fromBinaryCache: boolean;
  readonly raceAborts: number;
  readonly shadowChecks: number;
  readonly leakedHiddenOutput: boolean;
  readonly winners: Record<string, string>;
  readonly byTask: Record<string, TaskBreakdown>;
}

const root = resolve(import.meta.dir, "..");
const findReceipt = (dir: string): string => {
  const direct = join(dir, "assay.json");
  if (existsSync(direct)) return direct;
  if (existsSync(dir)) {
    for (const entry of readdirSync(dir)) {
      const nested = join(dir, entry, "assay.json");
      if (existsSync(nested)) return nested;
    }
  }
  throw new Error(`missing assay.json under ${dir}`);
};

const parseTrialFromReceipt = (round: number, arm: Arm, runDir: string, wallMsOverride?: number): Trial => {
  const receiptFile = findReceipt(runDir);
  const fleet = JSON.parse(readFileSync(receiptFile, "utf8")) as FleetReceipt;
  const mapBytes = fleet.imprint?.mapBytes ?? 0;
  if (arm === "bytecode" && mapBytes <= 0) {
    throw new Error(`bytecode arm reported mapBytes=${mapBytes} in ${receiptFile}`);
  }
  const byTask: Record<string, TaskBreakdown> = {};
  const taskNames = [...new Set(fleet.receipts.map((r) => r.task))];
  for (const task of taskNames) {
    const group = fleet.receipts.filter((r) => r.task === task);
    const winningSeat = group.find((r) => r.passed)?.seat ?? null;
    byTask[task] = {
      passed: Boolean(winningSeat),
      usd: Number(group.reduce((s, r) => s + r.usd, 0).toFixed(4)),
      turns: group.reduce((s, r) => s + r.turns, 0),
      maxWallMs: Math.max(0, ...group.map((r) => r.ms)),
      winner: winningSeat,
    };
  }
  const tasksPassed = Object.values(byTask).filter((t) => t.passed).length;
  const usd = Number(fleet.receipts.reduce((s, r) => s + r.usd, 0).toFixed(4));
  const turns = fleet.receipts.reduce((s, r) => s + r.turns, 0);
  const seatsPassed = fleet.receipts.filter((r) => r.passed).length;
  const seatsTotal = fleet.receipts.length;
  const wallMs = wallMsOverride ?? Math.max(0, ...fleet.receipts.map((r) => r.ms));
  return {
    round,
    arm,
    runDir,
    wallMs,
    usd,
    turns,
    seatsPassed,
    seatsTotal,
    tasksPassed,
    tasksTotal: taskNames.length,
    mapBytes,
    fromBinaryCache: Boolean(fleet.imprint?.fromBinaryCache),
    raceAborts: fleet.race?.abortedSeats?.length ?? 0,
    shadowChecks: fleet.race?.shadowChecks ?? 0,
    leakedHiddenOutput: Boolean(fleet.race?.leakedHiddenOutput),
    winners: fleet.race?.winners ?? {},
    byTask,
  };
};

const mean = (xs: readonly number[]) =>
  xs.length === 0 ? 0 : Number((xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(4));

const basePlanPath = resolve(root, process.argv[2] ?? "examples/tally/plan-real.json");
const roundsArg = process.argv[3] ?? "2";
const outPath = resolve(root, process.argv[4] ?? "examples/tally/receipts/bytecode-ab.json");
const model = process.env.ASSAY_BENCH_MODEL ?? "claude-haiku-4-5";

let trials: Trial[] = [];
let rounds = Number.parseInt(roundsArg, 10);

if (roundsArg === "--recompute" && existsSync(outPath)) {
  const prev = JSON.parse(readFileSync(outPath, "utf8")) as {
    readonly rounds: number;
    readonly trials: ReadonlyArray<{
      readonly round: number;
      readonly arm: Arm;
      readonly runDir: string;
      readonly wallMs: number;
    }>;
  };
  rounds = prev.rounds;
  trials = prev.trials.map((t) => parseTrialFromReceipt(t.round, t.arm, t.runDir, t.wallMs));
} else {
  ensureRelayEnv();
  const basePlan = JSON.parse(readFileSync(basePlanPath, "utf8")) as Record<string, unknown>;
  const planDir = dirname(basePlanPath);
  const writeArmPlan = (arm: Arm, round: number): string => {
    const armPlanPath = join(planDir, `.bench-${arm}-r${round}-${process.pid}.json`);
    const payload =
      arm === "bytecode"
        ? {
            ...basePlan,
            model,
            raceToGreen: true,
            graft: true,
            imprint: { enabled: true, targetedSlice: true, slice: false, maxMapBytes: 1500 },
          }
        : {
            ...basePlan,
            model,
            raceToGreen: false,
            graft: false,
            imprint: { enabled: false },
          };
    writeFileSync(armPlanPath, `${JSON.stringify(payload, null, 2)}\n`);
    return armPlanPath;
  };
  for (let r = 1; r <= rounds; r++) {
    const order: readonly Arm[] = r % 2 === 1 ? ["baseline", "bytecode"] : ["bytecode", "baseline"];
    for (const arm of order) {
      const armPlanPath = writeArmPlan(arm, r);
      const runDir = join(tmpdir(), `assay-bytecode-ab-${arm}-r${r}-${Date.now().toString(36)}`);
      const t0 = performance.now();
      try {
        const proc = Bun.spawn(
          ["bun", "run", join(root, "packages/runner/src/cli.ts"), "run", armPlanPath, "--out", runDir],
          { cwd: root, env: process.env as Record<string, string>, stdout: "pipe", stderr: "pipe" },
        );
        const [stdout, stderr, code] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        const wallMs = Math.round(performance.now() - t0);
        if (code !== 0) {
          throw new Error(
            `trial ${arm} r${r} exited ${code}:\n${stderr.slice(-800)}\n${stdout.slice(-800)}`,
          );
        }
        const trial = parseTrialFromReceipt(r, arm, runDir, wallMs);
        console.log(
          `[round ${r}/${rounds}] ${arm.padEnd(8)} tasks=${trial.tasksPassed}/${trial.tasksTotal} wall=${(trial.wallMs / 1000).toFixed(1)}s usd=$${trial.usd.toFixed(4)} turns=${trial.turns} aborts=${trial.raceAborts} shadowChecks=${trial.shadowChecks}`,
        );
        trials.push(trial);
      } finally {
        rmSync(armPlanPath, { force: true });
      }
    }
  }
}

const summarize = (arm: Arm) => {
  const rows = trials.filter((t) => t.arm === arm);
  const solvedTasks = rows.flatMap((r) => Object.entries(r.byTask).filter(([, v]) => v.passed));
  const byTaskAvg: Record<
    string,
    {
      readonly passed: number;
      readonly total: number;
      readonly meanUsd: number;
      readonly meanTurns: number;
      readonly meanWallMs: number;
    }
  > = {};
  const taskKeys = [...new Set(rows.flatMap((r) => Object.keys(r.byTask)))];
  for (const key of taskKeys) {
    const entries = rows.map((r) => r.byTask[key]).filter((v): v is TaskBreakdown => Boolean(v));
    byTaskAvg[key] = {
      passed: entries.filter((e) => e.passed).length,
      total: entries.length,
      meanUsd: mean(entries.map((e) => e.usd)),
      meanTurns: mean(entries.map((e) => e.turns)),
      meanWallMs: Math.round(mean(entries.map((e) => e.maxWallMs))),
    };
  }
  return {
    trials: rows.length,
    totalSeats: rows.reduce((s, r) => s + r.seatsTotal, 0),
    seatsPassed: rows.reduce((s, r) => s + r.seatsPassed, 0),
    tasksPassed: rows.reduce((s, r) => s + r.tasksPassed, 0),
    tasksTotal: rows.reduce((s, r) => s + r.tasksTotal, 0),
    totalUsd: Number(rows.reduce((s, r) => s + r.usd, 0).toFixed(4)),
    meanUsdPerTrial: mean(rows.map((r) => r.usd)),
    meanTurnsPerTrial: mean(rows.map((r) => r.turns)),
    meanWallMs: Math.round(mean(rows.map((r) => r.wallMs))),
    meanSolvedTaskUsd: mean(solvedTasks.map(([, v]) => v.usd)),
    meanSolvedTaskWallMs: Math.round(mean(solvedTasks.map(([, v]) => v.maxWallMs))),
    meanMapBytes: Math.round(mean(rows.map((r) => r.mapBytes))),
    totalRaceAborts: rows.reduce((s, r) => s + r.raceAborts, 0),
    totalShadowChecks: rows.reduce((s, r) => s + r.shadowChecks, 0),
    leakedHiddenOutput: rows.some((r) => r.leakedHiddenOutput),
    byTask: byTaskAvg,
  };
};

const baseSum = summarize("baseline");
const bcSum = summarize("bytecode");
const pct = (b: number, a: number) => (b > 0 ? Number((((a - b) / b) * 100).toFixed(1)) : 0);

const report = {
  measuredAt: new Date().toISOString(),
  model,
  plan: basePlanPath.replace(`${root}/`, ""),
  rounds,
  interleavedOrder: trials.map((t) => `${t.arm}:r${t.round}`),
  summary: {
    baseline: baseSum,
    bytecode: bcSum,
    deltaUsdPct: pct(baseSum.meanUsdPerTrial, bcSum.meanUsdPerTrial),
    deltaTurnsPct: pct(baseSum.meanTurnsPerTrial, bcSum.meanTurnsPerTrial),
    deltaWallPct: pct(baseSum.meanWallMs, bcSum.meanWallMs),
    deltaSolvedTaskUsdPct: pct(baseSum.meanSolvedTaskUsd, bcSum.meanSolvedTaskUsd),
    deltaSolvedTaskWallPct: pct(baseSum.meanSolvedTaskWallMs, bcSum.meanSolvedTaskWallMs),
  },
  trials,
};

mkdirSync(resolve(outPath, ".."), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report.summary, null, 2));
