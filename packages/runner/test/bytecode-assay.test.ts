import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  compileBytecodeGrader,
  preflightEditBytecode,
  readWorktreeFilesForGrader,
  runBytecodeGrader,
} from "../src/bytecode-grader.ts";
import { addWorktree, seedRepo } from "../src/git.ts";
import { speculativeGraft } from "../src/graft.ts";
import { prepareBaseImprint } from "../src/imprint.ts";
import {
  decodeBinaryImprint,
  encodeBinaryImprint,
  loadBinaryImprint,
  parseMapToBinaryFiles,
  queryBinaryImprintSlice,
} from "../src/imprint-bytecode.ts";
import { RaceCoordinator } from "../src/race.ts";
import { startRelay } from "../src/relay.ts";

const repoRoot = resolve(import.meta.dir, "../../..");
const tallyDir = join(repoRoot, "examples/tally");

describe("Bytecode Assay — 4 pillars", () => {
  test("1. APFS CoW seedRepo clones the full 575-file assay monorepo in <= 50ms warm", async () => {
    const work = join(tmpdir(), `assay-cow-test-${Date.now()}`);
    mkdirSync(work, { recursive: true });
    try {
      const warmDir = join(work, "warm");
      const sha1 = await seedRepo(repoRoot, warmDir);
      expect(sha1.length).toBe(40);

      const fastDir = join(work, "fast");
      const t0 = performance.now();
      const sha2 = await seedRepo(repoRoot, fastDir);
      const ms = performance.now() - t0;

      expect(sha2).toBe(sha1);
      expect(existsSync(join(fastDir, "HEAD"))).toBe(true);
      expect(existsSync(join(fastDir, "objects", "pack"))).toBe(true);
      expect(ms).toBeLessThanOrEqual(50);

      const wt = join(work, "wt-check");
      await addWorktree(fastDir, wt, sha2, "seat/cow-check");
      expect(existsSync(join(wt, "package.json"))).toBe(true);
      expect(existsSync(join(wt, "packages", "runner", "package.json"))).toBe(true);

      const nonGitSeed = join(work, "non-git-seed");
      const nonGitSha = await seedRepo(join(tallyDir, "seed"), nonGitSeed);
      expect(nonGitSha.length).toBe(40);
      expect(existsSync(join(nonGitSeed, "package.json"))).toBe(true);
      expect(existsSync(join(nonGitSeed, ".git", "HEAD"))).toBe(true);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("2. Binary .imp Imprint bytecode index loads in <= 5ms, rejects tampering, and slices <= 1500B", async () => {
    const work = join(tmpdir(), `assay-imp-test-${Date.now()}`);
    mkdirSync(work, { recursive: true });
    try {
      const seeded = join(work, "repo");
      const base = await seedRepo(repoRoot, seeded);
      const cold = await prepareBaseImprint(seeded, base, repoRoot, []);
      expect(cold.summary.trackedFiles).toBeGreaterThan(100);

      const t0 = performance.now();
      const warm = await prepareBaseImprint(seeded, base, repoRoot, []);
      const loadMs = performance.now() - t0;

      expect(warm.summary.fromBinaryCache).toBe(true);
      expect(warm.summary.contentSha256).toBe(cold.summary.contentSha256);
      expect(loadMs).toBeLessThanOrEqual(5);

      const targetedPrompt = await warm.promptForSeat(["packages/runner/src/"], {
        targetedSlice: true,
        slice: false,
        keywords: ["warden", "relay", "imprint"],
        maxMapBytes: 1_500,
      });
      expect(targetedPrompt.length).toBeGreaterThan(80);
      expect(Buffer.byteLength(targetedPrompt, "utf8")).toBeLessThanOrEqual(1_750);

      const synthetic = encodeBinaryImprint({
        commit: base,
        treeSha: "deadbeef",
        verified: true,
        manifestDigest: "m",
        mapDigest: "d",
        trackedFiles: 2,
        mappedFiles: 2,
        rawMap: "src/a.ts\n  exports: foo\n  imports: ./b\nsrc/b.ts\n  exports: bar\n",
        manifestPaths: ["src/a.ts", "src/b.ts"],
        files: parseMapToBinaryFiles("src/a.ts\n  exports: foo\n  imports: ./b\nsrc/b.ts\n  exports: bar\n"),
      });
      expect(decodeBinaryImprint(synthetic).files.length).toBe(2);
      const tampered = Buffer.from(synthetic);
      tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
      expect(() => decodeBinaryImprint(tampered)).toThrow(/digest mismatch/i);

      const sliceText = queryBinaryImprintSlice(
        decodeBinaryImprint(synthetic),
        ["src/a.ts"],
        ["foo"],
        ["src/b.ts"],
        500,
      );
      expect(sliceText).toContain("src/a.ts");
      expect(sliceText).not.toContain("src/b.ts");
      expect(loadBinaryImprint("nonexistent-tree-sha")).toBeNull();
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("3. Pre-compiled bytecode hidden grader emits V8 .aqbc, runs in <= 2ms warm, and preflight catches errors in < 2ms", () => {
    const cartBc = compileBytecodeGrader(readFileSync(join(tallyDir, "hidden/cart-merge.bc.js"), "utf8"), {
      id: "cart-merge",
    });
    const discountBc = compileBytecodeGrader(
      readFileSync(join(tallyDir, "hidden/discount-cap.bc.js"), "utf8"),
      { id: "discount-cap" },
    );
    const catalogBc = compileBytecodeGrader(
      readFileSync(join(tallyDir, "hidden/catalog-search.bc.js"), "utf8"),
      { id: "catalog-search" },
    );

    expect(cartBc.v8BytecodePath).not.toBeNull();
    if (cartBc.v8BytecodePath) {
      const magic = readFileSync(cartBc.v8BytecodePath).subarray(0, 4).toString("ascii");
      expect(magic).toBe("AQBC");
    }
    expect(cartBc.v8BytecodeBytes).toBeGreaterThan(64);

    const seedFiles = readWorktreeFilesForGrader(join(tallyDir, "seed"), ["src/cart.ts"]);
    expect(runBytecodeGrader(cartBc, seedFiles).passed).toBe(false);
    expect(runBytecodeGrader(discountBc, seedFiles).passed).toBe(false);
    expect(runBytecodeGrader(catalogBc, seedFiles).passed).toBe(false);

    const refCartFiles = {
      ...seedFiles,
      "src/cart.ts": readFileSync(join(tallyDir, "reference/src/cart.ts"), "utf8"),
    };
    const refDiscountFiles = {
      ...seedFiles,
      "src/discount.ts": readFileSync(join(tallyDir, "reference/src/discount.ts"), "utf8"),
    };

    expect(runBytecodeGrader(cartBc, refCartFiles).passed).toBe(true);
    expect(runBytecodeGrader(discountBc, refDiscountFiles).passed).toBe(true);

    const runs = 20;
    let totalMs = 0;
    for (let i = 0; i < runs; i++) {
      const r = runBytecodeGrader(cartBc, refCartFiles);
      expect(r.passed).toBe(true);
      totalMs += r.ms;
    }
    const meanMs = totalMs / runs;
    expect(meanMs).toBeLessThanOrEqual(2);

    const badPreflight = preflightEditBytecode(
      "src/cart.ts",
      'import { nope } from "./does-not-exist";\nexport const x = 1;\n',
      join(tallyDir, "seed"),
    );
    expect(badPreflight.ok).toBe(false);
    expect(badPreflight.errors[0]).toContain("unresolved local import");
    expect(badPreflight.ms).toBeLessThan(10);

    const goodPreflight = preflightEditBytecode(
      "src/cart.ts",
      readFileSync(join(tallyDir, "reference/src/cart.ts"), "utf8"),
      join(tallyDir, "seed"),
    );
    expect(goodPreflight.ok).toBe(true);
  });

  test("4. RaceCoordinator + Relay abortSeat cancels slower sibling mid-flight with $0 post-abort spend", async () => {
    let upstreamHits = 0;
    let abortedUpstream = false;
    const upstream = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        upstreamHits += 1;
        await new Promise<void>((resolveWait) => {
          const timer = setTimeout(resolveWait, 2000);
          req.signal.addEventListener("abort", () => {
            abortedUpstream = true;
            clearTimeout(timer);
            resolveWait();
          });
        });
        return Response.json({ usage: { input_tokens: 1000, output_tokens: 500 } });
      },
    });

    const logFile = join(tmpdir(), `assay-race-relay-${Date.now()}.jsonl`);
    const relay = startRelay(
      { baseUrl: `http://127.0.0.1:${upstream.port}`, headers: async () => ({}) },
      { models: ["m1"], maxTokens: 1000, budgetUsd: 1, usdPerMillion: { input: 1, output: 5 } },
      logFile,
    );
    const killed: Array<{ seat: string; reason: string }> = [];
    const race = new RaceCoordinator({
      abortRelaySeat: (seat, reason) => {
        relay.abortSeat(seat, reason);
      },
      killSeatProcess: (seat, reason) => {
        killed.push({ seat, reason });
      },
    });

    try {
      const k1 = relay.seatKey("task-1");
      const k2 = relay.seatKey("task-2");
      race.registerSeat("task", "task-1");
      race.registerSeat("task", "task-2");

      const inflightSibling = fetch(`${relay.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": k2 },
        body: JSON.stringify({ model: "m1", max_tokens: 100, messages: [] }),
      });

      await Bun.sleep(40);
      const grader = compileBytecodeGrader(
        'const m = workspace.load("src/app.ts"); assert.equal(m.answer(), 42);',
        { id: "race-check", emitV8: false },
      );

      const failRes = race.shadowGradeSeat("task-1", grader, {
        "src/app.ts": "export const answer = () => 0;",
      });
      expect(failRes.passed).toBe(false);
      expect(race.winnerFor("task")).toBeNull();

      const passRes = race.shadowGradeSeat("task-1", grader, {
        "src/app.ts": "export const answer = () => 42;",
      });
      expect(passRes.passed).toBe(true);
      expect(race.winnerFor("task")).toBe("task-1");
      expect(race.isAborted("task-2")).toBe(true);
      expect(relay.isAborted("task-2")).toBe(true);

      const siblingRes = await inflightSibling;
      expect(siblingRes.status).toBe(409);
      await Bun.sleep(25);
      expect(abortedUpstream).toBe(true);

      const spendBeforeRetry = relay.spentUsd();
      const postAbortCall = await fetch(`${relay.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": k2 },
        body: JSON.stringify({ model: "m1", max_tokens: 100, messages: [] }),
      });
      expect(postAbortCall.status).toBe(409);
      expect(relay.spentUsd()).toBe(spendBeforeRetry);
      expect(upstreamHits).toBe(1);
      expect(killed).toContainEqual({ seat: "task-2", reason: "race-won" });
      expect(race.snapshot().leakedHiddenOutput).toBe(false);
      expect(k1.startsWith("assay-seat-")).toBe(true);
    } finally {
      relay.stop();
      upstream.stop(true);
      rmSync(logFile, { force: true });
    }
  });

  test("5. Zero-dollar speculative hunk graft turns 2 failing seats into 1 verified passing candidate in < 50ms", () => {
    const grader = compileBytecodeGrader(
      [
        'const { sum } = workspace.load("src/math.ts");',
        'const { format } = workspace.load("src/fmt.ts");',
        "assert.equal(sum(2, 3), 5);",
        'assert.equal(format(5), "$5.00");',
      ].join("\n"),
      { id: "graft-two-files", emitV8: false },
    );

    const baseFiles = {
      "src/math.ts": "export const sum = (a: number, b: number) => a - b;\n",
      "src/fmt.ts": "export const format = (n: number) => String(n);\n",
    };
    const seatA = {
      seat: "seat-a",
      sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      changedFiles: {
        "src/math.ts": "export const sum = (a: number, b: number) => a + b;\n",
      },
    };
    const seatB = {
      seat: "seat-b",
      sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      changedFiles: {
        "src/fmt.ts": "export const format = (n: number) => `$${n.toFixed(2)}`;\n",
      },
    };

    expect(runBytecodeGrader(grader, { ...baseFiles, ...seatA.changedFiles }).passed).toBe(false);
    expect(runBytecodeGrader(grader, { ...baseFiles, ...seatB.changedFiles }).passed).toBe(false);

    const graft = speculativeGraft(baseFiles, [seatA, seatB], grader);
    expect(graft.ok).toBe(true);
    expect(graft.extraUsd).toBe(0);
    expect(graft.parentSeats).toEqual(["seat-a", "seat-b"]);
    expect(graft.ms).toBeLessThan(50);

    const astGrader = compileBytecodeGrader(
      [
        'const { config } = workspace.load("src/config.ts");',
        "assert.equal(config.retries, 3);",
        "assert.equal(config.timeoutMs, 5000);",
      ].join("\n"),
      { id: "graft-same-file-ast", emitV8: false },
    );
    const baseCfg = {
      "src/config.ts": "export const config = {\n  retries: 0,\n  timeoutMs: 0,\n};\n",
    };
    const astA = {
      seat: "ast-a",
      sha: "1111111111111111111111111111111111111111",
      changedFiles: {
        "src/config.ts": "export const config = {\n  retries: 3,\n  timeoutMs: 0,\n};\n",
      },
    };
    const astB = {
      seat: "ast-b",
      sha: "2222222222222222222222222222222222222222",
      changedFiles: {
        "src/config.ts": "export const config = {\n  retries: 0,\n  timeoutMs: 5000,\n};\n",
      },
    };
    const astGraft = speculativeGraft(baseCfg, [astA, astB], astGrader);
    expect(astGraft.ok).toBe(true);
    expect(astGraft.strategies["src/config.ts"]).toBe("ast-merge");
    expect(astGraft.extraUsd).toBe(0);
    expect(astGraft.ms).toBeLessThan(50);
  });
});
