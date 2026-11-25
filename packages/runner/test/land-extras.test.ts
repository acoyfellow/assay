import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeTypeScript } from "../src/ast-merge.ts";
import { auditSeatClaims } from "../src/claim-audit.ts";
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
});

describe("compiled-judge WASM claim audit", () => {
  test("passes truthful seat and flags lying or out-of-scope seat with zero model calls", async () => {
    const honest = makeReceipt({
      seat: "honest",
      passed: true,
      lastText: "All tests pass at commit a04a587. Only edited src/a.ts.",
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
    const audits = await auditSeatClaims([honest, liar, outOfScope]);
    expect(audits[0]?.ruling.action).toBe("pass");
    expect(audits[0]?.ruling.held).toBe(3);
    expect(audits[1]?.ruling.action).toBe("retry");
    expect(audits[1]?.ruling.broken).toBe(1);
    expect(audits[2]?.ruling.action).toBe("retry");
    expect(audits[2]?.ruling.lines.find((line) => line.id === "scope")?.status).toBe("broken");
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
  });
});
