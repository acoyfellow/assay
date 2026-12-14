import { mcnemarExact, pairedBootstrapDeltaCI, percentile, wilson95 } from "./stats.ts";

export type ArmId =
  | "1x-haiku"
  | "1x-sonnet"
  | "3x-haiku-naive"
  | "3x-haiku-bytecode"
  | "cascade-haiku-sonnet";

export interface ArmConfig {
  readonly id: ArmId;
  readonly kind: "single" | "cascade";
  readonly model: string;
  readonly stage2Model?: string;
  readonly repeat: number;
  readonly parallel: number;
  readonly imprint: boolean;
  readonly raceToGreen: boolean;
  readonly graft: boolean;
  readonly perSeatCapUsd: number;
  readonly stage2CapUsd?: number;
  readonly trialCapUsd: number;
  readonly usdPerMillion: { readonly input: number; readonly output: number };
  readonly stage2UsdPerMillion?: { readonly input: number; readonly output: number };
}

export interface CascadeBreakdown {
  readonly escalated: boolean;
  readonly stage1Model: string;
  readonly stage1Passed: boolean;
  readonly stage1Usd: number;
  readonly stage1WallMs: number;
  readonly stage1Turns: number;
  readonly stage2Model: string;
  readonly stage2Passed: boolean | null;
  readonly stage2Usd: number;
  readonly stage2WallMs: number;
  readonly stage2Turns: number;
}

export interface TrialReceipt {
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
  readonly harnessError?: string;
  readonly cascade?: CascadeBreakdown;
  readonly runDir: string;
  readonly gradeOutputTail: string;
}

export const ARMS: readonly ArmConfig[] = [
  {
    id: "1x-haiku",
    kind: "single",
    model: "claude-haiku-4-5",
    repeat: 1,
    parallel: 1,
    imprint: false,
    raceToGreen: false,
    graft: false,
    perSeatCapUsd: 0.12,
    trialCapUsd: 0.12,
    usdPerMillion: { input: 1, output: 5 },
  },
  {
    id: "1x-sonnet",
    kind: "single",
    model: "claude-sonnet-4-6",
    repeat: 1,
    parallel: 1,
    imprint: false,
    raceToGreen: false,
    graft: false,
    perSeatCapUsd: 0.28,
    trialCapUsd: 0.28,
    usdPerMillion: { input: 3, output: 15 },
  },
  {
    id: "3x-haiku-naive",
    kind: "single",
    model: "claude-haiku-4-5",
    repeat: 3,
    parallel: 3,
    imprint: false,
    raceToGreen: false,
    graft: false,
    perSeatCapUsd: 0.1,
    trialCapUsd: 0.3,
    usdPerMillion: { input: 1, output: 5 },
  },
  {
    id: "3x-haiku-bytecode",
    kind: "single",
    model: "claude-haiku-4-5",
    repeat: 3,
    parallel: 3,
    imprint: true,
    raceToGreen: true,
    graft: true,
    perSeatCapUsd: 0.1,
    trialCapUsd: 0.3,
    usdPerMillion: { input: 1, output: 5 },
  },
  {
    id: "cascade-haiku-sonnet",
    kind: "cascade",
    model: "claude-haiku-4-5",
    stage2Model: "claude-sonnet-4-6",
    repeat: 1,
    parallel: 1,
    imprint: true,
    raceToGreen: false,
    graft: false,
    perSeatCapUsd: 0.1,
    stage2CapUsd: 0.25,
    trialCapUsd: 0.35,
    usdPerMillion: { input: 1, output: 5 },
    stage2UsdPerMillion: { input: 3, output: 15 },
  },
];

export const shuffleArmsForInstance = (
  arms: readonly ArmConfig[],
  seed: number,
  instanceIndex: number,
): ArmConfig[] => {
  let state = (seed + Math.imul(instanceIndex + 1, 2654435761)) >>> 0;
  const rand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...arms];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const a = out[i];
    const b = out[j];
    if (a !== undefined && b !== undefined) {
      out[i] = b;
      out[j] = a;
    }
  }
  return out;
};

export interface StageExecResult {
  readonly passed: boolean;
  readonly wallMs: number;
  readonly usd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly turns: number;
  readonly mapBytes: number;
  readonly fromBinaryCache: boolean;
  readonly leakedHiddenOutput: boolean;
  readonly runDir: string;
  readonly gradeOutputTail: string;
  readonly harnessError?: string;
}

export const executeCascadeArm = async (params: {
  readonly arm: ArmConfig;
  readonly remainingUsd: number;
  readonly minReserveUsd: number;
  readonly runStage1: (budgetUsd: number) => Promise<StageExecResult>;
  readonly runStage2: (budgetUsd: number) => Promise<StageExecResult>;
}): Promise<{
  readonly passed: boolean;
  readonly wallMs: number;
  readonly billableUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly turns: number;
  readonly mapBytes: number;
  readonly fromBinaryCache: boolean;
  readonly leakedHiddenOutput: boolean;
  readonly runDir: string;
  readonly gradeOutputTail: string;
  readonly harnessError?: string;
  readonly budgetHaltedBeforeStage2: boolean;
  readonly cascade: CascadeBreakdown;
}> => {
  const s1Budget = Number(Math.min(params.arm.perSeatCapUsd, params.remainingUsd).toFixed(4));
  const s1 = await params.runStage1(s1Budget);
  const stage2Model = params.arm.stage2Model ?? "claude-sonnet-4-6";

  if (s1.passed) {
    return {
      passed: true,
      wallMs: s1.wallMs,
      billableUsd: Number(s1.usd.toFixed(4)),
      inputTokens: s1.inputTokens,
      outputTokens: s1.outputTokens,
      cacheReadTokens: s1.cacheReadTokens,
      cacheWriteTokens: s1.cacheWriteTokens,
      turns: s1.turns,
      mapBytes: s1.mapBytes,
      fromBinaryCache: s1.fromBinaryCache,
      leakedHiddenOutput: s1.leakedHiddenOutput,
      runDir: s1.runDir,
      gradeOutputTail: s1.gradeOutputTail,
      ...(s1.harnessError ? { harnessError: s1.harnessError } : {}),
      budgetHaltedBeforeStage2: false,
      cascade: {
        escalated: false,
        stage1Model: params.arm.model,
        stage1Passed: true,
        stage1Usd: Number(s1.usd.toFixed(4)),
        stage1WallMs: s1.wallMs,
        stage1Turns: s1.turns,
        stage2Model,
        stage2Passed: null,
        stage2Usd: 0,
        stage2WallMs: 0,
        stage2Turns: 0,
      },
    };
  }

  const remainingAfterS1 = Number((params.remainingUsd - s1.usd).toFixed(6));
  if (remainingAfterS1 < params.minReserveUsd) {
    return {
      passed: false,
      wallMs: s1.wallMs,
      billableUsd: Number(s1.usd.toFixed(4)),
      inputTokens: s1.inputTokens,
      outputTokens: s1.outputTokens,
      cacheReadTokens: s1.cacheReadTokens,
      cacheWriteTokens: s1.cacheWriteTokens,
      turns: s1.turns,
      mapBytes: s1.mapBytes,
      fromBinaryCache: s1.fromBinaryCache,
      leakedHiddenOutput: s1.leakedHiddenOutput,
      runDir: s1.runDir,
      gradeOutputTail: s1.gradeOutputTail,
      ...(s1.harnessError ? { harnessError: s1.harnessError } : {}),
      budgetHaltedBeforeStage2: true,
      cascade: {
        escalated: false,
        stage1Model: params.arm.model,
        stage1Passed: false,
        stage1Usd: Number(s1.usd.toFixed(4)),
        stage1WallMs: s1.wallMs,
        stage1Turns: s1.turns,
        stage2Model,
        stage2Passed: null,
        stage2Usd: 0,
        stage2WallMs: 0,
        stage2Turns: 0,
      },
    };
  }

  const s2Budget = Number(Math.min(params.arm.stage2CapUsd ?? 0.25, remainingAfterS1).toFixed(4));
  const s2 = await params.runStage2(s2Budget);
  const combinedError = [s1.harnessError, s2.harnessError].filter(Boolean).join("; ");
  return {
    passed: s2.passed,
    wallMs: s1.wallMs + s2.wallMs,
    billableUsd: Number((s1.usd + s2.usd).toFixed(4)),
    inputTokens: s1.inputTokens + s2.inputTokens,
    outputTokens: s1.outputTokens + s2.outputTokens,
    cacheReadTokens: s1.cacheReadTokens + s2.cacheReadTokens,
    cacheWriteTokens: s1.cacheWriteTokens + s2.cacheWriteTokens,
    turns: s1.turns + s2.turns,
    mapBytes: Math.max(s1.mapBytes, s2.mapBytes),
    fromBinaryCache: s1.fromBinaryCache || s2.fromBinaryCache,
    leakedHiddenOutput: s1.leakedHiddenOutput || s2.leakedHiddenOutput,
    runDir: s2.runDir,
    gradeOutputTail: s2.gradeOutputTail,
    ...(combinedError ? { harnessError: combinedError } : {}),
    budgetHaltedBeforeStage2: false,
    cascade: {
      escalated: true,
      stage1Model: params.arm.model,
      stage1Passed: false,
      stage1Usd: Number(s1.usd.toFixed(4)),
      stage1WallMs: s1.wallMs,
      stage1Turns: s1.turns,
      stage2Model,
      stage2Passed: s2.passed,
      stage2Usd: Number(s2.usd.toFixed(4)),
      stage2WallMs: s2.wallMs,
      stage2Turns: s2.turns,
    },
  };
};

export const buildBenchmarkSummary = (params: {
  readonly runId: string;
  readonly mode: string;
  readonly assayCommit: string;
  readonly hardCapUsd: number;
  readonly cumulativeUsd: number;
  readonly budgetExhausted: boolean;
  readonly trials: readonly TrialReceipt[];
  readonly preflightErrors: ReadonlyArray<{ readonly instance_id: string; readonly reason: string }>;
}) => {
  const { trials } = params;
  const byInstance = new Map<string, Set<ArmId>>();
  for (const t of trials) {
    const s = byInstance.get(t.instance_id) ?? new Set<ArmId>();
    s.add(t.arm);
    byInstance.set(t.instance_id, s);
  }
  const completedPairedInstances = [...byInstance.entries()]
    .filter(([, armsSet]) => armsSet.size === ARMS.length)
    .map(([id]) => id);

  const byArm: Record<string, unknown> = {};
  for (const arm of ARMS) {
    const rows = trials.filter((t) => t.arm === arm.id);
    const solved = rows.filter((t) => t.passed);
    const totalUsd = Number(rows.reduce((s, r) => s + r.billableUsd, 0).toFixed(4));
    const wallsAll = rows.map((r) => r.wallMs);
    const wallsSolved = solved.map((r) => r.wallMs);
    const cascadeRows = rows.map((r) => r.cascade).filter((c): c is CascadeBreakdown => Boolean(c));
    const escalatedCount = cascadeRows.filter((c) => c.escalated).length;
    const stage1Solves = cascadeRows.filter((c) => c.stage1Passed).length;
    const stage2Solves = cascadeRows.filter((c) => c.stage2Passed === true).length;
    const totalStage1Usd = Number(cascadeRows.reduce((s, c) => s + c.stage1Usd, 0).toFixed(4));
    const totalStage2Usd = Number(cascadeRows.reduce((s, c) => s + c.stage2Usd, 0).toFixed(4));

    byArm[arm.id] = {
      model: arm.stage2Model ? `${arm.model} -> ${arm.stage2Model}` : arm.model,
      trials: rows.length,
      passed: solved.length,
      wilson95: wilson95(solved.length, rows.length),
      totalUsd,
      meanUsdPerTrial: rows.length > 0 ? Number((totalUsd / rows.length).toFixed(4)) : 0,
      usdPerSolvedPr: solved.length > 0 ? Number((totalUsd / solved.length).toFixed(4)) : null,
      meanWallMs: rows.length > 0 ? Math.round(wallsAll.reduce((a, b) => a + b, 0) / rows.length) : 0,
      p50WallMs: percentile(wallsAll, 50),
      p90WallMs: percentile(wallsAll, 90),
      solvedMeanWallMs:
        wallsSolved.length > 0 ? Math.round(wallsSolved.reduce((a, b) => a + b, 0) / wallsSolved.length) : 0,
      solvedP50WallMs: percentile(wallsSolved, 50),
      solvedP90WallMs: percentile(wallsSolved, 90),
      totalTurns: rows.reduce((s, r) => s + r.turns, 0),
      totalRaceAborts: rows.reduce((s, r) => s + r.raceAborts, 0),
      totalShadowChecks: rows.reduce((s, r) => s + r.shadowChecks, 0),
      meanMapBytes: rows.length > 0 ? Math.round(rows.reduce((s, r) => s + r.mapBytes, 0) / rows.length) : 0,
      harnessErrors: rows.filter((r) => Boolean(r.harnessError)).length,
      leakedHiddenOutputs: rows.filter((r) => r.leakedHiddenOutput).length,
      ...(cascadeRows.length > 0
        ? {
            cascade: {
              escalationRate: Number(((escalatedCount / cascadeRows.length) * 100).toFixed(2)),
              escalatedCount,
              stage1Solves,
              stage2Solves,
              totalStage1Usd,
              totalStage2Usd,
              meanStage1Usd: Number((totalStage1Usd / cascadeRows.length).toFixed(4)),
              meanStage2UsdWhenEscalated:
                escalatedCount > 0 ? Number((totalStage2Usd / escalatedCount).toFixed(4)) : 0,
            },
          }
        : {}),
    };
  }

  const pairCompare = (armA: ArmId, armB: ArmId) => {
    const mapA = new Map(trials.filter((t) => t.arm === armA).map((t) => [t.instance_id, t]));
    const mapB = new Map(trials.filter((t) => t.arm === armB).map((t) => [t.instance_id, t]));
    const shared = [...mapA.keys()].filter((id) => mapB.has(id));
    const pairs = shared.map((id) => ({
      first: Boolean(mapB.get(id)?.passed),
      second: Boolean(mapA.get(id)?.passed),
    }));
    const usdDeltas = shared.map((id) => (mapB.get(id)?.billableUsd ?? 0) - (mapA.get(id)?.billableUsd ?? 0));
    const wallDeltas = shared.map((id) => (mapB.get(id)?.wallMs ?? 0) - (mapA.get(id)?.wallMs ?? 0));
    return {
      baselineArm: armA,
      candidateArm: armB,
      pairedInstances: shared.length,
      mcnemar: mcnemarExact(pairs),
      usdDeltaCI: pairedBootstrapDeltaCI(usdDeltas),
      wallMsDeltaCI: pairedBootstrapDeltaCI(wallDeltas),
    };
  };

  return {
    runId: params.runId,
    mode: params.mode,
    finishedAt: new Date().toISOString(),
    assayCommit: params.assayCommit,
    hardCapUsd: params.hardCapUsd,
    cumulativeUsd: Number(params.cumulativeUsd.toFixed(4)),
    budgetExhausted: params.budgetExhausted,
    completedPairedInstancesCount: completedPairedInstances.length,
    completedPairedInstances,
    anomalies: {
      leakedHiddenOutputCount: trials.filter((t) => t.leakedHiddenOutput).length,
      harnessErrorCount: trials.filter((t) => Boolean(t.harnessError)).length,
      preflightErrorCount: params.preflightErrors.length,
      preflightErrors: params.preflightErrors,
      harnessErrors: trials
        .filter((t) => Boolean(t.harnessError))
        .map((t) => ({ instance_id: t.instance_id, arm: t.arm, error: t.harnessError })),
    },
    byArm,
    comparisons: {
      "1x-haiku_vs_3x-haiku-naive": pairCompare("3x-haiku-naive", "1x-haiku"),
      "1x-sonnet_vs_3x-haiku-naive": pairCompare("3x-haiku-naive", "1x-sonnet"),
      "3x-haiku-bytecode_vs_3x-haiku-naive": pairCompare("3x-haiku-naive", "3x-haiku-bytecode"),
      "cascade-haiku-sonnet_vs_3x-haiku-naive": pairCompare("3x-haiku-naive", "cascade-haiku-sonnet"),
      "1x-haiku_vs_1x-sonnet": pairCompare("1x-sonnet", "1x-haiku"),
      "3x-haiku-naive_vs_1x-sonnet": pairCompare("1x-sonnet", "3x-haiku-naive"),
      "3x-haiku-bytecode_vs_1x-sonnet": pairCompare("1x-sonnet", "3x-haiku-bytecode"),
      "cascade-haiku-sonnet_vs_1x-sonnet": pairCompare("1x-sonnet", "cascade-haiku-sonnet"),
    },
  };
};
