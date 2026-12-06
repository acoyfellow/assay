import { mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { ensureRelayEnv } from "../packages/runner/src/quick.ts";

const root = resolve(import.meta.dir, "..");

export function findAssayJsonPath(labelDir: string): string {
  const directPath = join(labelDir, "assay.json");
  try {
    readFileSync(directPath);
    return directPath;
  } catch {}

  const entries = readdirSync(labelDir);
  for (const entry of entries) {
    const candidatePath = join(labelDir, entry, "assay.json");
    try {
      readFileSync(candidatePath);
      return candidatePath;
    } catch {}
  }

  throw new Error(`No assay.json found in ${labelDir}`);
}

export function summarizeInterleaved(
  rows: Array<{
    label: string;
    arm: "without-map" | "with-map";
    passed: number;
    total: number;
    turns: number;
    lines: number;
    usd: number;
    maxSeatMs: number;
    mapBytes: number;
  }>,
) {
  const withoutMapRows = rows.filter((r) => r.arm === "without-map");
  const withMapRows = rows.filter((r) => r.arm === "with-map");

  const summarize = (
    group: Array<{
      label: string;
      arm: "without-map" | "with-map";
      passed: number;
      total: number;
      turns: number;
      lines: number;
      usd: number;
      maxSeatMs: number;
      mapBytes: number;
    }>,
  ) => {
    const runs = group.length;
    const passed = group.reduce((sum, r) => sum + r.passed, 0);
    const total = group.reduce((sum, r) => sum + r.total, 0);
    const turns = group.reduce((sum, r) => sum + r.turns, 0);
    const lines = group.reduce((sum, r) => sum + r.lines, 0);
    const usd = parseFloat(group.reduce((sum, r) => sum + r.usd, 0).toFixed(4));
    const meanWallS = parseFloat((group.reduce((sum, r) => sum + r.maxSeatMs, 0) / 1000 / runs).toFixed(1));

    return { runs, passed, total, turns, lines, usd, meanWallS };
  };

  return {
    withoutMap: summarize(withoutMapRows),
    withMap: summarize(withMapRows),
  };
}

export async function runInterleaved() {
  ensureRelayEnv();

  const model = process.env.ASSAY_MODEL ?? "claude-haiku-4-5";
  const outDir = join(tmpdir(), "assay-interleaved-" + Date.now());
  mkdirSync(outDir, { recursive: true });

  const labels = ["A1", "B1", "A2", "B2"];
  const imprints = [0, 1, 0, 1];

  const rows: Array<{
    label: string;
    arm: "without-map" | "with-map";
    passed: number;
    total: number;
    turns: number;
    lines: number;
    usd: number;
    maxSeatMs: number;
    mapBytes: number;
  }> = [];

  for (let i = 0; i < labels.length; i++) {
    const label = labels[i];
    const flag = imprints[i];

    const proc = Bun.spawn(
      ["bun", "packages/runner/src/cli.ts", "run", "examples/tally/plan-real.json", "--out", join(outDir, label)],
      {
        cwd: root,
        env: {
          ...process.env,
          ASSAY_MODEL: model,
          ASSAY_IMPRINT: flag.toString(),
        },
        stdout: "inherit",
        stderr: "inherit",
      },
    );

    await proc.exited;

    const assayJsonPath = findAssayJsonPath(join(outDir, label));
    const assayData = JSON.parse(readFileSync(assayJsonPath, "utf-8"));

    const passed = assayData.score.passed ?? 0;
    const total = assayData.score.seats ?? 0;
    const receipts = assayData.receipts ?? [];
    const turns = receipts.reduce((sum: number, r: { turns: number }) => sum + r.turns, 0);
    const lines = receipts.reduce((sum: number, r: { changedLines: number }) => sum + r.changedLines, 0);
    const usd = (assayData.score.spentMicroUsd ?? 0) / 1000000;
    const maxSeatMs = Math.max(...receipts.map((r: { ms: number }) => r.ms), 0);
    const mapBytes = 0;

    rows.push({
      label,
      arm: flag === 0 ? "without-map" : "with-map",
      passed,
      total,
      turns,
      lines,
      usd,
      maxSeatMs,
      mapBytes,
    });
  }

  const summary = summarizeInterleaved(rows);

  const output = {
    measuredAt: new Date().toISOString(),
    model,
    plan: "examples/tally/plan-real.json",
    rows,
    summary,
  };

  mkdirSync(resolve(root, "examples/tally/receipts"), { recursive: true });
  const receiptPath = join(root, "examples/tally/receipts/imprint-interleaved.json");
  writeFileSync(receiptPath, `${JSON.stringify(output, null, 2)}\n`);
  console.log(JSON.stringify(output, null, 2));

  rmSync(outDir, { recursive: true, force: true });
}

if (import.meta.main) {
  await runInterleaved();
}
