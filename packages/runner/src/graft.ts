import { mergeTypeScript } from "./ast-merge.ts";
import { type CompiledBytecodeGrader, runBytecodeGrader } from "./bytecode-grader.ts";

export type FailingSeatCandidate = {
  readonly seat: string;
  readonly sha: string;
  readonly changedFiles: Readonly<Record<string, string>>;
};

export type GraftResult = {
  readonly ok: boolean;
  readonly parentSeats: ReadonlyArray<string>;
  readonly parentShas: ReadonlyArray<string>;
  readonly mergedFiles: Readonly<Record<string, string>>;
  readonly strategies: Readonly<Record<string, "seat-a" | "seat-b" | "ast-merge">>;
  readonly attemptsEvaluated: number;
  readonly ms: number;
  readonly extraUsd: 0;
  readonly gradeOutput: string;
};

const combinePair = (
  baseFiles: Readonly<Record<string, string>>,
  a: FailingSeatCandidate,
  b: FailingSeatCandidate,
): {
  readonly merged: Record<string, string>;
  readonly strategies: Record<string, "seat-a" | "seat-b" | "ast-merge">;
} | null => {
  const merged: Record<string, string> = { ...baseFiles };
  const strategies: Record<string, "seat-a" | "seat-b" | "ast-merge"> = {};
  const allTouched = new Set([...Object.keys(a.changedFiles), ...Object.keys(b.changedFiles)]);

  for (const rel of allTouched) {
    const inA = a.changedFiles[rel];
    const inB = b.changedFiles[rel];
    if (inA !== undefined && inB === undefined) {
      merged[rel] = inA;
      strategies[rel] = "seat-a";
    } else if (inB !== undefined && inA === undefined) {
      merged[rel] = inB;
      strategies[rel] = "seat-b";
    } else if (inA !== undefined && inB !== undefined) {
      if (inA === inB) {
        merged[rel] = inA;
        strategies[rel] = "seat-a";
        continue;
      }
      const base = baseFiles[rel] ?? "";
      if (/\.(?:ts|tsx|js|mjs|mts|cts)$/i.test(rel)) {
        const ast = mergeTypeScript(base, inA, inB);
        if (!ast.ok) return null;
        merged[rel] = ast.content;
        strategies[rel] = "ast-merge";
      } else {
        return null;
      }
    }
  }
  return { merged, strategies };
};

export const speculativeGraft = (
  baseFiles: Readonly<Record<string, string>>,
  failingCandidates: ReadonlyArray<FailingSeatCandidate>,
  grader: CompiledBytecodeGrader,
): GraftResult => {
  const t0 = performance.now();
  let evaluated = 0;

  for (let i = 0; i < failingCandidates.length; i++) {
    const a = failingCandidates[i];
    if (!a) continue;
    for (let j = i + 1; j < failingCandidates.length; j++) {
      const b = failingCandidates[j];
      if (!b) continue;
      const combined = combinePair(baseFiles, a, b);
      if (!combined) continue;
      evaluated += 1;
      const grade = runBytecodeGrader(grader, combined.merged);
      if (grade.passed) {
        return {
          ok: true,
          parentSeats: [a.seat, b.seat],
          parentShas: [a.sha, b.sha],
          mergedFiles: combined.merged,
          strategies: combined.strategies,
          attemptsEvaluated: evaluated,
          ms: Number((performance.now() - t0).toFixed(3)),
          extraUsd: 0,
          gradeOutput: grade.output,
        };
      }
    }
  }

  return {
    ok: false,
    parentSeats: [],
    parentShas: [],
    mergedFiles: {},
    strategies: {},
    attemptsEvaluated: evaluated,
    ms: Number((performance.now() - t0).toFixed(3)),
    extraUsd: 0,
    gradeOutput: "no passing speculative graft found",
  };
};
