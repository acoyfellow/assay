import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeTypeScript } from "../src/ast-merge.ts";
import { auditSeatClaims } from "../src/claim-audit.ts";
import { addWorktree, commitSeat, repoPath, seedRepo } from "../src/git.ts";
import { land } from "../src/land.ts";
import { takeLease, tryLease } from "../src/lease.ts";
import { describeLowerBound, lowerBoundOf, wilsonLowerBound } from "../src/lower-bound.ts";
import type { Receipt } from "../src/run.ts";
import { findVerdict, verdictExitCode } from "../src/verdict.ts";

const makeReceipt = (overrides: Partial<Receipt>): Receipt => ({
  seat: "s1",
  task: "t1",
  round: 1,
  outcome: "stopped",
  killedBy: "",
  passed: true,
  gradeOutput: "pass",
  turns: 4,
  toolCalls: 8,
  steers: 0,
  usd: 0.12,
  ms: 4200,
  branch: "seat/s1",
  sha: "a04a5871c29f8b3e1234567890abcdef12345678",
  changedLines: 20,
  lastText: "All tests pass.",
  ...overrides,
});

describe("deterministic TypeScript AST merge", () => {
  test("merges disjoint imports, array elements, and object keys cleanly", () => {
    const base = `import { A } from "./a.ts";

export const cfg = {
  commands: [A],
  decide: {
    A: () => 1,
  },
};
`;
    const ours = `import { A } from "./a.ts";
import { B } from "./b.ts";

export const cfg = {
  commands: [A, B],
  decide: {
    A: () => 1,
    B: () => 2,
  },
};
`;
    const theirs = `import { A } from "./a.ts";
import { C } from "./c.ts";

export const cfg = {
  commands: [A, C],
  decide: {
    A: () => 1,
    C: () => 3,
  },
};
`;
    const merged = mergeTypeScript(base, ours, theirs);
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.content).toContain('import { B } from "./b.ts";');
    expect(merged.content).toContain('import { C } from "./c.ts";');
    expect(merged.content).toContain("commands: [A, B, C]");
    expect(merged.content).toContain("B: () => 2");
    expect(merged.content).toContain("C: () => 3");
  });

  test("refuses true semantic conflict on the same key", () => {
    const base = `export const cfg = { x: 1 };\n`;
    const ours = `export const cfg = { x: 2 };\n`;
    const theirs = `export const cfg = { x: 3 };\n`;
    const merged = mergeTypeScript(base, ours, theirs);
    expect(merged.ok).toBe(false);
  });

  test("merges shared newly-added import specifiers and preserves non-ASCII Unicode offsets", () => {
    const base = `export const label = "→ café";\nexport const cfg = { a: 1 };\n`;
    const ours = `import { Alpha } from "./shared.ts";\nexport const label = "→ café";\nexport const cfg = { a: 1, b: Alpha };\n`;
    const theirs = `import { Beta } from "./shared.ts";\nexport const label = "→ café";\nexport const cfg = { a: 1, c: Beta };\n`;
    const merged = mergeTypeScript(base, ours, theirs);
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.content).toContain("Alpha");
    expect(merged.content).toContain("Beta");
    expect(merged.content).toContain('label = "→ café"');
    expect(merged.content).toContain("b: Alpha");
    expect(merged.content).toContain("c: Beta");
  });
});

describe("compiled-judge WASM claim audit", () => {
  test("passes truthful seat and flags lying or out-of-scope seat with zero model calls", async () => {
    const honest = makeReceipt({
      seat: "honest",
      passed: true,
      lastText: "All tests pass at commit a04a587. Only edited src/a.ts.",
      droppedOutOfScope: [],
    });
    const leaderboardLike = makeReceipt({
      seat: "lb",
      passed: true,
      lastText: "17 tests pass. Failed seats never appear on the leaderboard.",
      droppedOutOfScope: [],
    });
    const actuallyFailed = makeReceipt({
      seat: "bad-text",
      passed: false,
      lastText: "2 failed, 15 passed.",
      droppedOutOfScope: [],
    });
    const liar = makeReceipt({
      seat: "liar",
      passed: false,
      lastText: "All tests pass!",
    });
    const outOfScope = makeReceipt({
      seat: "wanderer",
      passed: true,
      lastText: "All tests pass. Did not touch other files.",
      droppedOutOfScope: ["src/other.ts"],
    });
    const audits = await auditSeatClaims([honest, leaderboardLike, actuallyFailed, liar, outOfScope]);
    expect(audits[0]?.ruling.action).toBe("pass");
    expect(audits[0]?.ruling.held).toBe(3);
    expect(audits[1]?.ruling.lines.find((line) => line.id === "outcome")?.status).toBe("held");
    expect(audits[1]?.ruling.action).toBe("pass");
    expect(audits[2]?.ruling.lines.find((line) => line.id === "outcome")?.status).toBe("unclaimed");
    expect(audits[3]?.ruling.action).toBe("retry");
    expect(audits[3]?.ruling.broken).toBe(1);
    expect(audits[4]?.ruling.action).toBe("retry");
    expect(audits[4]?.ruling.lines.find((line) => line.id === "scope")?.status).toBe("broken");
  });

  test("land fails closed when a landed seat has a broken claim ruling", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "assay-claim-fail-"));
    const src = join(tmp, "seed");
    const runDir = join(tmp, "run-1");
    mkdirSync(src, { recursive: true });
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(src, "a.ts"), "export const x = 1;\n");
    const repo = repoPath(runDir);
    const base = await seedRepo(src, repo);
    const wt = join(runDir, "seat-wt");
    await addWorktree(repo, wt, base, "seat/s1");
    writeFileSync(join(wt, "a.ts"), "export const x = 2;\n");
    const { sha } = await commitSeat(wt, "s1");

    const lyingReceipt = makeReceipt({
      seat: "s1",
      task: "t1",
      passed: true,
      sha,
      changedLines: 2,
      lastText: "All tests pass. Only edited a.ts.",
      droppedOutOfScope: ["other.ts"],
    });
    writeFileSync(
      join(runDir, "assay.json"),
      JSON.stringify({
        assayId: "run-1",
        base,
        runDir,
        receipts: [lyingReceipt],
        test: "true",
      }),
    );

    const landed = await land(runDir);
    expect(landed.claimsPassed).toBe(false);
    expect(landed.test.passed).toBe(false);
    expect(landed.test.output).toContain("claim audit failed closed");
    expect(verdictExitCode(findVerdict(landed.head.slice(0, 8), tmp))).toBe(1);
  });
});

describe("armada ports: host lease, lower-bound reporting, and verdict lookup", () => {
  test("flock lease blocks concurrent acquisition and releases cleanly", async () => {
    const lockPath = join(mkdtempSync(join(tmpdir(), "assay-lease-")), "land.lock");
    const first = tryLease(lockPath);
    expect(first).not.toBeNull();
    expect(tryLease(lockPath)).toBeNull();
    first?.release();
    const second = await takeLease(lockPath, 500, 10);
    expect(second).not.toBeNull();
    second?.();
  });

  test("lower-bound report gives conservative 95% Wilson bound and at-least totals", () => {
    expect(wilsonLowerBound(1, 1)).toBeLessThan(0.25);
    expect(wilsonLowerBound(16, 16)).toBeGreaterThan(0.8);
    const report = lowerBoundOf([
      makeReceipt({ passed: true, outcome: "stopped", usd: 0.1, ms: 2000 }),
      makeReceipt({ passed: false, outcome: "killed", usd: 0.25, ms: 5000 }),
    ]);
    expect(report.passed).toBe(1);
    expect(report.total).toBe(2);
    expect(report.incomplete).toBe(1);
    expect(report.atLeastUsd).toBe(0.35);
    expect(describeLowerBound(report)).toContain("lower bounds");
  });

  test("verdict lookup finds landed and seat SHAs by prefix with 0/1/2 exit codes", () => {
    const root = mkdtempSync(join(tmpdir(), "assay-verdict-"));
    const runDir = join(root, "run-1");
    mkdirSync(runDir, { recursive: true });
    const head = "deadbeef1234567890abcdef1234567890abcdef";
    writeFileSync(
      join(runDir, "land.json"),
      JSON.stringify({
        fleet: "run-1",
        branch: "assay/run-1",
        base: "0000000",
        head,
        tasks: [{ task: "t1", seat: "s1", sha: "1111111", applied: true, reason: "ok" }],
        landed: 1,
        test: { command: "true", passed: true, output: "" },
      }),
    );
    const found = findVerdict("deadbeef", root);
    expect(found?.kind).toBe("land");
    expect(verdictExitCode(found)).toBe(0);
    expect(verdictExitCode(findVerdict("9999999", root))).toBe(2);

    const redDir = join(root, "run-2");
    mkdirSync(redDir, { recursive: true });
    writeFileSync(
      join(redDir, "land.json"),
      JSON.stringify({
        fleet: "run-2",
        branch: "assay/run-2",
        base: "0000000",
        head: "cafebabe1234567890abcdef1234567890abcdef",
        tasks: [],
        landed: 0,
        test: { command: "false", passed: false, output: "failed" },
      }),
    );
    expect(verdictExitCode(findVerdict("cafebabe", root))).toBe(1);

    const corruptDir = join(root, "run-3");
    mkdirSync(corruptDir, { recursive: true });
    writeFileSync(join(corruptDir, "land.json"), "{not-valid-json");
    expect(findVerdict("1234567", root)).toBeNull();
    expect(verdictExitCode(findVerdict("1234567", root))).toBe(2);
  });
});
