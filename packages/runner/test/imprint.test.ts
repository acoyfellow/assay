import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addWorktree, commitSeat, repoPath, seedRepo } from "../src/git.ts";
import { imprintLand, prepareBaseImprint } from "../src/imprint.ts";
import { land } from "../src/land.ts";
import { decodePlan } from "../src/Plan.ts";
import type { Receipt } from "../src/run.ts";
import { findVerdict, verdictExitCode } from "../src/verdict.ts";

describe("@acoyfellow/imprint integration in @assay/runner", () => {
  test("Plan accepts imprint boolean and object configs", () => {
    const basePlan = {
      name: "demo",
      repo: ".",
      model: "claude-sonnet-4-6",
      worstCaseUsdPerSeat: 0.25,
      budgetUsd: 1,
      seats: [{ id: "s1", task: "t.md", writable: ["src/a.ts"], grade: "true" }],
    };
    expect(decodePlan({ ...basePlan, imprint: true }).imprint).toBe(true);
    expect(
      decodePlan({ ...basePlan, imprint: { map: true, slice: true, depth: 2, maxSliceBytes: 12000 } })
        .imprint,
    ).toEqual({
      map: true,
      slice: true,
      depth: 2,
      maxSliceBytes: 12000,
    });
  });

  test("prepareBaseImprint primes seat with AST map and 1-hop deps while redacting hidden paths", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "assay-imprint-base-"));
    const src = join(tmp, "src-repo");
    const runDir = join(tmp, "run");
    mkdirSync(join(src, "src"), { recursive: true });
    mkdirSync(join(src, "secret-graders"), { recursive: true });
    writeFileSync(join(src, "src/helper.ts"), "export function computeTax(n: number) { return n * 0.1; }\n");
    writeFileSync(
      join(src, "src/cart.ts"),
      'import { computeTax } from "./helper.ts";\nexport function total(n: number) { return n + computeTax(n); }\n',
    );
    writeFileSync(
      join(src, "secret-graders/hidden.test.ts"),
      'export const SECRET_ANSWER = "DO_NOT_LEAK_42";\n',
    );

    const repo = repoPath(runDir);
    const base = await seedRepo(src, repo);
    const prepared = await prepareBaseImprint(repo, base, src, [join(src, "secret-graders")]);

    expect(prepared.summary.verified).toBe(true);
    expect(prepared.summary.contentSha256).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(prepared.summary.trackedFiles).toBe(3);

    const prompt = await prepared.promptForSeat(["src/cart.ts"], { depth: 1 });
    expect(prompt).toContain("Repo AST map at base commit");
    expect(prompt).toContain("src/cart.ts");
    expect(prompt).toContain("src/helper.ts");
    expect(prompt).toContain("computeTax");
    expect(prompt).not.toContain("secret-graders");
    expect(prompt).not.toContain("DO_NOT_LEAK_42");
  });

  test("land imprints landed head with contentSha256 and findVerdict resolves by sha256 digest", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "assay-imprint-land-"));
    const src = join(tmp, "src-repo");
    const runDir = join(tmp, "run");
    mkdirSync(join(src, "src"), { recursive: true });
    writeFileSync(join(src, "src/a.ts"), "export const answer = 1;\n");

    const repo = repoPath(runDir);
    const base = await seedRepo(src, repo);
    const wt = join(tmp, "wt-a");
    await addWorktree(repo, wt, base, "seat/s1");
    writeFileSync(join(wt, "src/a.ts"), "export const answer = 42;\n");
    writeFileSync(join(wt, "src/b.ts"), "export const added = true;\n");
    const { sha } = await commitSeat(wt, "s1");

    const receipt: Receipt = {
      seat: "s1",
      task: "t1",
      round: 1,
      outcome: "stopped",
      killedBy: "",
      passed: true,
      gradeOutput: "pass",
      turns: 2,
      toolCalls: 4,
      steers: 0,
      usd: 0.05,
      ms: 1200,
      branch: "seat/s1",
      sha,
      changedLines: 3,
      droppedOutOfScope: [],
      lastText: "Updated src/a.ts and added src/b.ts.",
    };
    writeFileSync(
      join(runDir, "assay.json"),
      JSON.stringify({ assayId: "imprint-land-test", base, runDir, receipts: [receipt], test: "true" }),
    );

    const landed = await land(runDir);
    expect(landed.test.passed).toBe(true);
    expect(landed.imprint).toBeDefined();
    expect(landed.imprint?.verified).toBe(true);
    expect(landed.imprint?.commit).toBe(landed.head);
    expect(landed.imprint?.contentSha256).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(landed.imprint?.changedFiles.added).toContain("src/b.ts");
    expect(landed.imprint?.changedFiles.modified).toContain("src/a.ts");

    const byGitSha = findVerdict(landed.head.slice(0, 10), runDir);
    expect(byGitSha?.kind).toBe("land");
    expect(verdictExitCode(byGitSha)).toBe(0);

    const contentSha = landed.imprint?.contentSha256 ?? "";
    const byContentDigest = findVerdict(contentSha, runDir);
    expect(byContentDigest?.kind).toBe("land");
    expect(byContentDigest?.sha).toBe(landed.head);
    expect(verdictExitCode(byContentDigest)).toBe(0);

    const direct = await imprintLand(join(runDir, "land"), base, landed.head);
    expect(direct.contentSha256).toBe(contentSha);
  });
});
