import { existsSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { mergeTypeScript } from "./ast-merge.ts";
import { auditSeatClaims, type SeatClaimAudit } from "./claim-audit.ts";
import { addWorktree, git, repoPath } from "./git.ts";
import { imprintLand, type LandImprint } from "./imprint.ts";
import { takeLease } from "./lease.ts";
import { describeLowerBound, type LowerBoundReport, lowerBoundOf } from "./lower-bound.ts";
import type { Receipt } from "./run.ts";
import { type SporeRailProof, verifySporeRail } from "./spore.ts";

type FleetFile = {
  planDir?: string;
  depsRoot?: string;
  assayId: string;
  base: string;
  runDir: string;
  receipts: Receipt[];
  test: string;
};

export type LandTask = {
  task: string;
  seat: string | null;
  sha: string | null;
  applied: boolean;
  strategy?: "cherry-pick" | "ast-merge";
  reason: string;
};

export type LandGap = {
  from: string;
  text: string;
};

export type LandReceipt = {
  fleet: string;
  branch: string;
  base: string;
  head: string;
  tasks: LandTask[];
  landed: number;
  gaps?: LandGap[];
  claimAudit?: SeatClaimAudit[];
  claimsPassed?: boolean;
  lowerBound?: LowerBoundReport;
  imprint?: LandImprint;
  railProof?: SporeRailProof;
  test: { command: string; passed: boolean; output: string };
};

const readBoardData = (runDir: string) => {
  const file = join(runDir, "board.jsonl");
  const gaps: LandGap[] = [];
  const bySeat = new Map<string, string[]>();
  if (!existsSync(file)) return { gaps, bySeat };
  for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
    try {
      const entry = JSON.parse(line) as { from?: string; kind?: string; text?: string };
      if (!entry.from || !entry.text) continue;
      const list = bySeat.get(entry.from) ?? [];
      list.push(entry.text);
      bySeat.set(entry.from, list);
      if (entry.kind === "gap") {
        gaps.push({ from: entry.from, text: entry.text });
      }
    } catch {}
  }
  return { gaps, bySeat };
};

const gitShowRaw = async (cwd: string, spec: string): Promise<string | null> => {
  const child = Bun.spawn(["git", "show", spec], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return code === 0 ? out : null;
};

const tryAstMerge = async (
  landDir: string,
  candidateSha: string,
  seatName: string,
): Promise<{ ok: true; files: string[] } | { ok: false; reason: string }> => {
  const unmerged = (await git(landDir, ["diff", "--name-only", "--diff-filter=U"])).out
    .split("\n")
    .filter(Boolean);
  if (unmerged.length === 0) return { ok: false, reason: "no conflicted files reported" };

  const resolved: Array<{ rel: string; content: string }> = [];
  for (const rel of unmerged) {
    if (!/\.(ts|tsx|mts|cts)$/i.test(rel)) {
      return { ok: false, reason: `non-TypeScript conflict in ${rel}` };
    }
    const [baseText, oursText, theirsText] = await Promise.all([
      gitShowRaw(landDir, `${candidateSha}^:${rel}`),
      gitShowRaw(landDir, `HEAD:${rel}`),
      gitShowRaw(landDir, `${candidateSha}:${rel}`),
    ]);
    if (baseText === null || oursText === null || theirsText === null) {
      return { ok: false, reason: `missing 3-way version for ${rel}` };
    }
    const merged = mergeTypeScript(baseText, oursText, theirsText);
    if (!merged.ok) return { ok: false, reason: `${rel}: ${merged.reason}` };
    resolved.push({ rel, content: merged.content });
  }

  for (const file of resolved) {
    writeFileSync(join(landDir, file.rel), file.content);
    const added = await git(landDir, ["add", file.rel]);
    if (added.code !== 0) return { ok: false, reason: `git add ${file.rel}: ${added.err}` };
  }
  const committed = await git(landDir, [
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "-q",
    "-m",
    `assay ast-merge ${seatName}`,
  ]);
  if (committed.code !== 0) return { ok: false, reason: `git commit: ${committed.err}` };
  return { ok: true, files: resolved.map((file) => file.rel) };
};

const better = (a: Receipt, b: Receipt) => a.changedLines - b.changedLines || a.usd - b.usd;

export const pickWinners = (receipts: ReadonlyArray<Receipt>) => {
  const tasks = [...new Set(receipts.map((receipt) => receipt.task))];
  return tasks.map((task) => {
    const passing = receipts
      .filter((receipt) => receipt.task === task && receipt.passed && receipt.changedLines > 0)
      .sort(better);
    return {
      task,
      winner: passing[0] ?? null,
      candidates: passing,
      tried: receipts.filter((receipt) => receipt.task === task),
    };
  });
};

const why = (tried: ReadonlyArray<Receipt>) =>
  tried
    .map((receipt) => {
      if (receipt.outcome === "skipped") return `${receipt.seat} skipped`;
      if (receipt.outcome === "killed") return `${receipt.seat} killed by ${receipt.killedBy}`;
      if (receipt.outcome === "died") return `${receipt.seat} died`;
      const last = receipt.gradeOutput.split("\n").filter(Boolean).pop() ?? "failed";
      return `${receipt.seat} ${last.slice(0, 80)}`;
    })
    .join("; ");

export const land = async (runPath: string): Promise<LandReceipt> => {
  const runDir = resolve(runPath);
  const release = await takeLease(join(runDir, "land.lock"), 30_000, 50);
  if (!release) throw new Error(`could not acquire land lease in ${runDir}`);
  try {
    const fleet = JSON.parse(readFileSync(join(runDir, "assay.json"), "utf8")) as FleetFile;
    const repo = repoPath(runDir);
    const branch = `assay/${fleet.assayId}`;
    const landDir = join(runDir, "land");
    if (existsSync(landDir)) await git(repo, ["worktree", "remove", "--force", landDir]);
    await git(repo, ["worktree", "prune"]);
    await git(repo, ["branch", "-D", branch]);
    await addWorktree(repo, landDir, fleet.base, branch);

    const tasks: LandTask[] = [];
    for (const { task, candidates, tried } of pickWinners(fleet.receipts)) {
      const first = candidates[0];
      if (!first) {
        tasks.push({ task, seat: null, sha: null, applied: false, reason: `no passing seat: ${why(tried)}` });
        continue;
      }
      let landedTask: LandTask | null = null;
      let lastConflict = "";
      let lastSeat = first;
      for (const candidate of candidates) {
        lastSeat = candidate;
        const picked = await git(landDir, [
          "-c",
          "core.hooksPath=/dev/null",
          "cherry-pick",
          "--allow-empty",
          candidate.sha,
        ]);
        if (picked.code !== 0 && /now empty/.test(`${picked.err}${picked.out}`)) {
          await git(landDir, ["cherry-pick", "--skip"]);
          landedTask = {
            task,
            seat: candidate.seat,
            sha: candidate.sha,
            applied: true,
            strategy: "cherry-pick",
            reason: "passed, already on the branch from an earlier seat",
          };
          break;
        }
        if (picked.code === 0) {
          landedTask = {
            task,
            seat: candidate.seat,
            sha: candidate.sha,
            applied: true,
            strategy: "cherry-pick",
            reason: `passed, ${candidate.changedLines} lines, $${candidate.usd.toFixed(4)}`,
          };
          break;
        }
        const ast = await tryAstMerge(landDir, candidate.sha, candidate.seat);
        if (ast.ok) {
          landedTask = {
            task,
            seat: candidate.seat,
            sha: candidate.sha,
            applied: true,
            strategy: "ast-merge",
            reason: `passed, ast-merged ${ast.files.join(", ")}, ${candidate.changedLines} lines, $${candidate.usd.toFixed(4)}`,
          };
          break;
        }
        await git(landDir, ["cherry-pick", "--abort"]);
        lastConflict = `${ast.reason}; ${picked.err.slice(0, 120)}`;
      }
      tasks.push(
        landedTask ?? {
          task,
          seat: lastSeat.seat,
          sha: lastSeat.sha,
          applied: false,
          reason: `conflict: ${lastConflict}`,
        },
      );
    }

    if (fleet.depsRoot) {
      const depsDir = join(fleet.depsRoot, "node_modules");
      if (existsSync(depsDir)) {
        rmSync(join(landDir, "node_modules"), { recursive: true, force: true });
        symlinkSync(depsDir, join(landDir, "node_modules"));
        for (const container of ["packages", "apps"]) {
          const srcContainer = join(fleet.depsRoot, container);
          if (!existsSync(srcContainer)) continue;
          for (const pkg of readdirSync(srcContainer)) {
            const srcNm = join(srcContainer, pkg, "node_modules");
            const dstPkg = join(landDir, container, pkg);
            if (existsSync(srcNm) && existsSync(dstPkg)) {
              rmSync(join(dstPkg, "node_modules"), { recursive: true, force: true });
              symlinkSync(srcNm, join(dstPkg, "node_modules"));
            }
          }
        }
      }
    }

    const command = fleet.test || "true";
    const child = Bun.spawn(["sh", "-c", command], {
      cwd: landDir,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, ASSAY_PLAN_DIR: fleet.planDir ?? "" },
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const head = (await git(landDir, ["rev-parse", "HEAD"])).out;
    const landImprint = await imprintLand(landDir, fleet.base, head);
    const railUrl = process.env.ASSAY_SPORE_RAIL_URL?.trim();
    const railProof = railUrl
      ? await verifySporeRail({
          url: railUrl,
          box: process.env.ASSAY_SPORE_RAIL_BOX?.trim() || `land-${fleet.assayId}`.slice(0, 40),
          dirPath: landDir,
          commit: head,
          ...(process.env.ASSAY_SPORE_RAIL_CHECK ? { checkCmd: process.env.ASSAY_SPORE_RAIL_CHECK } : {}),
        })
      : undefined;
    const { gaps, bySeat } = readBoardData(runDir);
    const claimAudit = await auditSeatClaims(fleet.receipts, bySeat);
    const landedSeats = new Set(tasks.filter((task) => task.applied && task.seat).map((task) => task.seat));
    const brokenLanded = claimAudit.filter(
      (audit) => landedSeats.has(audit.seat) && audit.ruling.action === "retry",
    );
    const claimsPassed = brokenLanded.length === 0;
    const lowerBound = lowerBoundOf(fleet.receipts);
    const claimWarning =
      brokenLanded.length > 0
        ? `\nclaim audit failed closed: ${brokenLanded
            .map(
              (audit) =>
                `${audit.seat} (${audit.ruling.lines
                  .filter((line) => line.status === "broken")
                  .map((line) => line.id)
                  .join(", ")})`,
            )
            .join("; ")}`
        : "";
    const receipt: LandReceipt = {
      fleet: fleet.assayId,
      branch,
      base: fleet.base,
      head,
      tasks,
      landed: tasks.filter((task) => task.applied).length,
      ...(gaps.length > 0 ? { gaps } : {}),
      claimAudit,
      claimsPassed,
      lowerBound,
      imprint: landImprint,
      ...(railProof ? { railProof } : {}),
      test: {
        command,
        passed: code === 0 && claimsPassed,
        output: `${out}${err}${claimWarning}`.trim().slice(-600),
      },
    };
    writeFileSync(join(runDir, "land.json"), JSON.stringify(receipt, null, 2));
    for (const task of tasks)
      console.log(`${task.applied ? "LAND" : "SKIP"}  ${task.task.padEnd(20)} ${task.reason}`);
    if (claimWarning) console.log(claimWarning.trim());
    console.log(
      `branch ${branch} at ${head.slice(0, 10)}: ${receipt.landed}/${tasks.length} tasks, tests ${receipt.test.passed ? "pass" : "FAIL"}`,
    );
    console.log(
      `imprint ${landImprint.contentSha256.slice(0, 19)} (${landImprint.trackedFiles} files, ${(landImprint.mapBytes / 1024).toFixed(1)}KB map, ${landImprint.verified ? "verified" : "UNVERIFIED"})`,
    );
    if (railProof) {
      console.log(
        `spore-rail ${railProof.ok ? "pass" : "FAIL"} (${railProof.source}, ${railProof.proofUrl || railProof.receiptHash || railProof.box})`,
      );
    }
    console.log(`bounds ${describeLowerBound(lowerBound)}`);
    console.log(`repo ${repo}  (git -C ${repo} log ${branch})`);
    return receipt;
  } finally {
    release();
  }
};
