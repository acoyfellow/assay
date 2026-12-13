import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  compileBytecodeGrader,
  readWorktreeFilesForGrader,
  runBytecodeGrader,
} from "../packages/runner/src/bytecode-grader.ts";
import { seedRepo } from "../packages/runner/src/git.ts";
import { speculativeGraft } from "../packages/runner/src/graft.ts";
import { prepareBaseImprint } from "../packages/runner/src/imprint.ts";

const root = resolve(import.meta.dir, "..");
const tallyDir = join(root, "examples/tally");

const work = join(tmpdir(), `assay-bench-bytecode-${Date.now()}`);
mkdirSync(work, { recursive: true });

try {
  const warmSeedDir = join(work, "seed-warm");
  const base = await seedRepo(root, warmSeedDir);
  await prepareBaseImprint(warmSeedDir, base, root, []);

  const cowDir = join(work, "seed-cow");
  const tSeed0 = performance.now();
  await seedRepo(root, cowDir);
  const seedRepoMs = Number((performance.now() - tSeed0).toFixed(2));

  const tImp0 = performance.now();
  const imp = await prepareBaseImprint(cowDir, base, root, []);
  const imprintLoadMs = Number((performance.now() - tImp0).toFixed(2));

  const targetedPrompt = await imp.promptForSeat(["packages/runner/src/"], {
    targetedSlice: true,
    slice: false,
    keywords: ["warden", "relay", "imprint"],
    maxMapBytes: 1_500,
  });
  const targetedPromptBytes = Buffer.byteLength(targetedPrompt, "utf8");

  const grader = compileBytecodeGrader(
    readFileSync(join(tallyDir, "hidden/cart-merge.bc.js"), "utf8"),
    { id: "cart-merge" },
  );
  const refFiles = {
    ...readWorktreeFilesForGrader(join(tallyDir, "seed"), ["src/cart.ts"]),
    "src/cart.ts": readFileSync(join(tallyDir, "reference/src/cart.ts"), "utf8"),
  };
  runBytecodeGrader(grader, refFiles);
  let gradeTotal = 0;
  for (let i = 0; i < 20; i++) {
    const r = runBytecodeGrader(grader, refFiles);
    if (!r.passed) throw new Error(`bytecode grader failed unexpectedly: ${r.output}`);
    gradeTotal += r.ms;
  }
  const bytecodeGradeMs = Number((gradeTotal / 20).toFixed(3));

  const graftGrader = compileBytecodeGrader(
    'const { sum } = workspace.load("src/math.ts"); const { format } = workspace.load("src/fmt.ts"); assert.equal(sum(2, 3), 5); assert.equal(format(5), "$5.00");',
    { id: "graft-bench", emitV8: false },
  );
  const graft = speculativeGraft(
    {
      "src/math.ts": "export const sum = (a: number, b: number) => a - b;\n",
      "src/fmt.ts": "export const format = (n: number) => String(n);\n",
    },
    [
      { seat: "a", sha: "a".repeat(40), changedFiles: { "src/math.ts": "export const sum = (a: number, b: number) => a + b;\n" } },
      { seat: "b", sha: "b".repeat(40), changedFiles: { "src/fmt.ts": 'export const format = (n: number) => `$${n.toFixed(2)}`;\n' } },
    ],
    graftGrader,
  );
  if (!graft.ok) throw new Error("speculative graft failed");

  const receipt = {
    measuredAt: new Date().toISOString(),
    seedRepoMs,
    imprintLoadMs,
    imprintFromBinaryCache: Boolean(imp.summary.fromBinaryCache),
    targetedPromptBytes,
    bytecodeGradeMs,
    v8BytecodeBytes: grader.v8BytecodeBytes,
    graftMs: graft.ms,
    graftExtraUsd: graft.extraUsd,
  };
  mkdirSync(join(root, ".tmp/perf"), { recursive: true });
  writeFileSync(join(root, ".tmp/perf/bytecode.json"), `${JSON.stringify(receipt, null, 2)}\n`);
  console.log(JSON.stringify(receipt, null, 2));

  if (seedRepoMs > 50) throw new Error(`seedRepoMs ${seedRepoMs} exceeded budget <= 50`);
  if (imprintLoadMs > 5) throw new Error(`imprintLoadMs ${imprintLoadMs} exceeded budget <= 5`);
  if (bytecodeGradeMs > 2) throw new Error(`bytecodeGradeMs ${bytecodeGradeMs} exceeded budget <= 2`);
  if (graft.ms > 50) throw new Error(`graftMs ${graft.ms} exceeded budget <= 50`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
