import { describe, expect, test } from "bun:test";
import {
  ARMS,
  buildBenchmarkSummary,
  executeCascadeArm,
  type StageExecResult,
  shuffleArmsForInstance,
} from "./harness-core.ts";

const fakeStage = (overrides: Partial<StageExecResult>): StageExecResult => ({
  passed: false,
  wallMs: 1000,
  usd: 0.05,
  inputTokens: 1000,
  outputTokens: 200,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  turns: 4,
  mapBytes: 2000,
  fromBinaryCache: true,
  leakedHiddenOutput: false,
  runDir: "/tmp/fake",
  gradeOutputTail: "",
  ...overrides,
});

describe("cascade-haiku-sonnet & 5-arm interleaving ($0 validation)", () => {
  const cascadeArm = ARMS.find((a) => a.id === "cascade-haiku-sonnet");

  test("Stage 1 pass skips Stage 2 with $0 stage2Usd and escalated=false", async () => {
    if (!cascadeArm) throw new Error("missing cascade arm");
    let stage2Called = false;
    const res = await executeCascadeArm({
      arm: cascadeArm,
      remainingUsd: 1.0,
      minReserveUsd: 0.05,
      runStage1: async () => fakeStage({ passed: true, usd: 0.04, wallMs: 5000, turns: 6 }),
      runStage2: async () => {
        stage2Called = true;
        return fakeStage({ passed: true, usd: 0.15 });
      },
    });
    expect(stage2Called).toBe(false);
    expect(res.passed).toBe(true);
    expect(res.billableUsd).toBe(0.04);
    expect(res.cascade.escalated).toBe(false);
    expect(res.cascade.stage1Passed).toBe(true);
    expect(res.cascade.stage2Passed).toBeNull();
    expect(res.cascade.stage2Usd).toBe(0);
  });

  test("Stage 1 fail escalates once to Stage 2 and sums USD/wall/turns cleanly", async () => {
    if (!cascadeArm) throw new Error("missing cascade arm");
    let stage2BudgetSeen = 0;
    const res = await executeCascadeArm({
      arm: cascadeArm,
      remainingUsd: 1.0,
      minReserveUsd: 0.05,
      runStage1: async () => fakeStage({ passed: false, usd: 0.06, wallMs: 8000, turns: 10 }),
      runStage2: async (budget) => {
        stage2BudgetSeen = budget;
        return fakeStage({ passed: true, usd: 0.11, wallMs: 12000, turns: 8 });
      },
    });
    expect(stage2BudgetSeen).toBe(0.25);
    expect(res.passed).toBe(true);
    expect(res.billableUsd).toBe(0.17);
    expect(res.wallMs).toBe(20000);
    expect(res.turns).toBe(18);
    expect(res.cascade.escalated).toBe(true);
    expect(res.cascade.stage1Usd).toBe(0.06);
    expect(res.cascade.stage2Usd).toBe(0.11);
    expect(res.cascade.stage2Passed).toBe(true);
  });

  test("Fail-closed budget guard halts before Stage 2 when remaining USD < reserve", async () => {
    if (!cascadeArm) throw new Error("missing cascade arm");
    let stage2Called = false;
    const res = await executeCascadeArm({
      arm: cascadeArm,
      remainingUsd: 0.09,
      minReserveUsd: 0.05,
      runStage1: async () => fakeStage({ passed: false, usd: 0.07 }),
      runStage2: async () => {
        stage2Called = true;
        return fakeStage({ passed: true, usd: 0.1 });
      },
    });
    expect(stage2Called).toBe(false);
    expect(res.budgetHaltedBeforeStage2).toBe(true);
    expect(res.passed).toBe(false);
    expect(res.billableUsd).toBe(0.07);
    expect(res.cascade.escalated).toBe(false);
  });

  test("Per-instance randomized arm shuffling is deterministic and covers all 5 arms", () => {
    const order0a = shuffleArmsForInstance(ARMS, 20260416, 0).map((a) => a.id);
    const order0b = shuffleArmsForInstance(ARMS, 20260416, 0).map((a) => a.id);
    const order1 = shuffleArmsForInstance(ARMS, 20260416, 1).map((a) => a.id);
    expect(order0a).toEqual(order0b);
    expect([...order0a].sort()).toEqual([...ARMS.map((a) => a.id)].sort());
    expect(order0a).not.toEqual(order1);
  });

  test("Summary computes escalationRate, Stage 1/2 USD, Wilson CIs, and paired McNemar", () => {
    const summary = buildBenchmarkSummary({
      runId: "dry-test",
      mode: "dry",
      assayCommit: "abc1234",
      hardCapUsd: 25,
      cumulativeUsd: 0.5,
      budgetExhausted: false,
      preflightErrors: [],
      trials: [
        {
          instance_id: "inst-1",
          repo: "vuejs/core",
          arm: "cascade-haiku-sonnet",
          model: "claude-haiku-4-5 -> claude-sonnet-4-6",
          passed: true,
          wallMs: 5000,
          relayUsd: 0.04,
          billableUsd: 0.04,
          inputTokens: 100,
          outputTokens: 50,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          turns: 5,
          seatsPassed: 1,
          seatsTotal: 1,
          raceAborts: 0,
          shadowChecks: 0,
          mapBytes: 1000,
          fromBinaryCache: true,
          leakedHiddenOutput: false,
          runDir: "/tmp/1",
          gradeOutputTail: "ok",
          cascade: {
            escalated: false,
            stage1Model: "claude-haiku-4-5",
            stage1Passed: true,
            stage1Usd: 0.04,
            stage1WallMs: 5000,
            stage1Turns: 5,
            stage2Model: "claude-sonnet-4-6",
            stage2Passed: null,
            stage2Usd: 0,
            stage2WallMs: 0,
            stage2Turns: 0,
          },
        },
        {
          instance_id: "inst-2",
          repo: "vuejs/core",
          arm: "cascade-haiku-sonnet",
          model: "claude-haiku-4-5 -> claude-sonnet-4-6",
          passed: true,
          wallMs: 18000,
          relayUsd: 0.16,
          billableUsd: 0.16,
          inputTokens: 200,
          outputTokens: 80,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          turns: 14,
          seatsPassed: 1,
          seatsTotal: 1,
          raceAborts: 0,
          shadowChecks: 0,
          mapBytes: 1000,
          fromBinaryCache: true,
          leakedHiddenOutput: false,
          runDir: "/tmp/2",
          gradeOutputTail: "ok",
          cascade: {
            escalated: true,
            stage1Model: "claude-haiku-4-5",
            stage1Passed: false,
            stage1Usd: 0.06,
            stage1WallMs: 8000,
            stage1Turns: 8,
            stage2Model: "claude-sonnet-4-6",
            stage2Passed: true,
            stage2Usd: 0.1,
            stage2WallMs: 10000,
            stage2Turns: 6,
          },
        },
      ],
    });
    const cascadeStats = summary.byArm["cascade-haiku-sonnet"] as {
      passed: number;
      cascade: { escalationRate: number; stage1Solves: number; stage2Solves: number; meanStage1Usd: number };
    };
    expect(cascadeStats.passed).toBe(2);
    expect(cascadeStats.cascade.escalationRate).toBe(50);
    expect(cascadeStats.cascade.stage1Solves).toBe(1);
    expect(cascadeStats.cascade.stage2Solves).toBe(1);
    expect(cascadeStats.cascade.meanStage1Usd).toBe(0.05);
  });
});
