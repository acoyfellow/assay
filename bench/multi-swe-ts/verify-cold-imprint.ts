import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const vueSeed = join(root, ".tmp", "multi-swe-ts-work", "vuejs__core-10869", "seed");
if (!existsSync(vueSeed)) {
  throw new Error(`vuejs__core-10869 seed missing at ${vueSeed}; run preflight first`);
}

const impCacheDir = join(tmpdir(), "assay-imprint-cache");
const removed: string[] = [];
if (existsSync(impCacheDir)) {
  for (const entry of readdirSync(impCacheDir)) {
    if (entry.endsWith(".imp")) {
      rmSync(join(impCacheDir, entry), { force: true });
      removed.push(entry);
    }
  }
}

const work = join(tmpdir(), `assay-vue-cold-imprint-${Date.now().toString(36)}`);
mkdirSync(work, { recursive: true });
try {
  const taskFile = join(work, "task.md");
  writeFileSync(taskFile, "Cold imprint verification only (zero model calls).\n");
  const planFile = join(work, "plan.json");
  writeFileSync(
    planFile,
    JSON.stringify({
      name: "vue-cold-imprint-verify",
      repo: vueSeed,
      model: "claude-haiku-4-5",
      parallel: 1,
      worstCaseUsdPerSeat: 0.1,
      budgetUsd: 0.2,
      imprint: { targetedSlice: true, slice: false, maxMapBytes: 1500 },
      test: "true",
      seats: [{ id: "solve", task: taskFile, writable: ["*"], grade: "true" }],
    }),
  );

  const runCli = async (outDir: string) => {
    const t0 = performance.now();
    const proc = Bun.spawn(
      [
        "bun",
        "run",
        join(root, "packages/runner/src/cli.ts"),
        "run",
        planFile,
        "--out",
        outDir,
        "--imprint-only",
      ],
      {
        cwd: root,
        env: { ...(process.env as Record<string, string>), ASSAY_DIRECT_PROVIDER: "1" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const ms = Math.round(performance.now() - t0);
    console.log(
      `[cli --imprint-only] code=${code} ms=${ms} out=${JSON.stringify(out.slice(0, 400))} err=${JSON.stringify(err.slice(0, 400))}`,
    );
    if (code !== 0) throw new Error(`cli --imprint-only exited ${code}:\n${err}\n${out}`);
    const dirs = readdirSync(outDir);
    const runSub = dirs[0];
    if (!runSub) throw new Error(`no run directory under ${outDir}`);
    const baseJson = join(outDir, runSub, "imprint-base.json");
    if (!existsSync(baseJson)) throw new Error(`missing ${baseJson}`);
    const summary = JSON.parse(readFileSync(baseJson, "utf8")) as Record<string, unknown>;
    return { ms, out: out.trim(), baseJson, summary };
  };

  const cold = await runCli(join(work, "cold"));
  const warm = await runCli(join(work, "warm"));
  console.log(
    JSON.stringify(
      {
        clearedImpCacheFiles: removed.length,
        cold: {
          ms: cold.ms,
          imprintBaseExists: existsSync(cold.baseJson),
          trackedFiles: cold.summary.trackedFiles,
          mappedFiles: cold.summary.mappedFiles,
          mapBytes: cold.summary.mapBytes,
          fromBinaryCache: cold.summary.fromBinaryCache,
        },
        warm: {
          ms: warm.ms,
          imprintBaseExists: existsSync(warm.baseJson),
          trackedFiles: warm.summary.trackedFiles,
          fromBinaryCache: warm.summary.fromBinaryCache,
        },
        apiSpendUsd: 0,
      },
      null,
      2,
    ),
  );
  if (cold.summary.fromBinaryCache !== false) {
    throw new Error("expected cold build to have fromBinaryCache=false");
  }
  if (warm.summary.fromBinaryCache !== true) {
    throw new Error("expected warm build to hit .imp binary cache");
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
