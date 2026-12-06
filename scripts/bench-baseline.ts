import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedRepo } from "../packages/runner/src/git.ts";
import { prepareBaseImprint } from "../packages/runner/src/imprint.ts";
import { createSeatWarden } from "../packages/runner/src/warden.ts";

const root = join(import.meta.dir, "..");
const outDir = join(root, ".tmp", "perf");
mkdirSync(outDir, { recursive: true });

const tWarden0 = performance.now();
const w = createSeatWarden({ maxSteps: 64 });
w.evaluate("bash", "bun test");
const wardenColdBootMs = Math.round((performance.now() - tWarden0) * 10) / 10;

const seedTarget = join(tmpdir(), `assay-perf-seed-${Date.now().toString(36)}`);
const tSeed0 = performance.now();
const baseSha = await seedRepo(root, seedTarget);
const seedRepoMs = Math.round((performance.now() - tSeed0) * 10) / 10;

const tImp0 = performance.now();
const baseImp = await prepareBaseImprint(seedTarget, baseSha, root, []);
const imprintBuildMs = Math.round((performance.now() - tImp0) * 10) / 10;

const tPrompt0 = performance.now();
const seatPrompt = await baseImp.promptForSeat(["*"], { maxMapBytes: 4096, maxSliceBytes: 8192 });
const imprintPromptMs = Math.round((performance.now() - tPrompt0) * 10) / 10;

rmSync(seedTarget, { recursive: true, force: true });

const result = {
  measuredAt: new Date().toISOString(),
  commit: (
    await new Response(
      Bun.spawn(["git", "rev-parse", "--short", "HEAD"], { cwd: root, stdout: "pipe" }).stdout,
    ).text()
  ).trim(),
  wardenColdBootMs,
  seedRepoMs,
  imprintBuildMs,
  imprintPromptMs,
  imprintTrackedFiles: baseImp.summary.trackedFiles,
  imprintRawMapBytes: baseImp.summary.mapBytes,
  seatPromptBytes: Buffer.byteLength(seatPrompt, "utf8"),
  estimatedPromptTokensPerTurn: Math.ceil(Buffer.byteLength(seatPrompt, "utf8") / 4),
};

const label = process.argv[2] ?? "baseline";
const outFile = join(outDir, `${label}.json`);
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
