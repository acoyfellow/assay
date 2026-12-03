import { type CascadeCoreResult, CascadeRouter, type CascadeRunResult } from "sundog/runtime/cascade";
import { type LessonInput, LessonStore, type StoredLesson } from "sundog/runtime/lessons";
import { extractFirstDivergence, type FirstDivergence } from "sundog/runtime/patch";

export type AssayLessonMatch = {
  readonly matched: ReadonlyArray<StoredLesson>;
  readonly promptBlock: string;
};

export type DistilledLessonReceipt = {
  readonly task: string;
  readonly promoted: boolean;
  readonly lessonId?: string;
  readonly reason: string;
};

export const createAssayLessonStore = (filePath: string | null): LessonStore =>
  new LessonStore({ filePath, loadDefault: filePath !== null });

export const matchLessonsForTask = (
  store: LessonStore,
  taskId: string,
  taskPrompt: string,
  writable: ReadonlyArray<string>,
  limit = 3,
): AssayLessonMatch => {
  const query = [taskId, ...writable, taskPrompt.slice(0, 800)].join(" ");
  const matched = store.match(query, { limit, minScore: 2 });
  const block = store.formatBlock(matched);
  return {
    matched,
    promptBlock: block ? `\n\n${block}` : "",
  };
};

export const sanitizeDiagnostic = (text: string, hiddenPaths: ReadonlyArray<string>): string => {
  let clean = text;
  for (const hiddenPath of hiddenPaths) {
    if (!hiddenPath) continue;
    clean = clean.split(hiddenPath).join("[hidden]");
    const base = hiddenPath.split("/").filter(Boolean).pop();
    if (base && base.length >= 4) {
      clean = clean.split(base).join("[hidden]");
    }
  }
  return clean;
};

export const firstDivergencePrompt = (
  gradeOutput: string,
  hiddenPaths: ReadonlyArray<string>,
): { readonly divergence: FirstDivergence; readonly promptBlock: string } | null => {
  const safeOutput = sanitizeDiagnostic(gradeOutput, hiddenPaths);
  const divergence = extractFirstDivergence(safeOutput);
  if (!divergence) return null;
  const parts = [
    "[Prior Round First-Divergence Diagnostic]",
    `kind: ${divergence.kind}`,
    ...(divergence.expected && divergence.actual
      ? [`expected: ${divergence.expected}`, `actual: ${divergence.actual}`]
      : []),
    `clue: ${divergence.clue}`,
    "Fix the root cause directly with a minimal patch.",
  ];
  return { divergence, promptBlock: `\n\n${parts.join("\n")}` };
};

export const promoteVerifiedTaskLesson = async (
  store: LessonStore,
  input: {
    readonly task: string;
    readonly writable: ReadonlyArray<string>;
    readonly failureOutput: string;
    readonly hiddenPaths: ReadonlyArray<string>;
    readonly passedSummary: string;
    readonly model: string;
    readonly verifiedPass: boolean;
  },
): Promise<DistilledLessonReceipt> => {
  const safeFailure = sanitizeDiagnostic(input.failureOutput, input.hiddenPaths);
  const div = extractFirstDivergence(safeFailure);
  const symptom = div?.clue ?? safeFailure.split("\n").find(Boolean)?.slice(0, 180) ?? "hidden grade failure";
  const rule = input.passedSummary.trim()
    ? `Avoid ${div?.kind ?? "regression"} (${symptom.slice(0, 120)}); verified fix: ${input.passedSummary.trim().slice(0, 180)}`
    : `Avoid ${div?.kind ?? "regression"} when touching ${input.writable.join(", ")}: ${symptom.slice(0, 160)}`;

  const candidate: LessonInput = {
    id: `assay-${input.task}-${Date.now().toString(36)}`,
    title: `Task ${input.task}: ${div?.kind ?? "verified fix"}`,
    symptom,
    rule,
    sourceCore: input.model,
    keywords: [input.task, ...input.writable, ...(div?.kind ? [div.kind] : [])],
  };

  const result = await store.promoteIfVerified(candidate, async () => ({
    passed: input.verifiedPass,
    reason: input.verifiedPass ? "verified_fail_to_pass" : "no_passing_replay",
  }));

  if (result.promoted && result.lesson) {
    return {
      task: input.task,
      promoted: true,
      lessonId: result.lesson.id,
      reason: result.check?.reason ?? "verified_fail_to_pass",
    };
  }
  return {
    task: input.task,
    promoted: false,
    reason: result.reason ?? "replay_failed",
  };
};

export const runCascadeWithSundog = async (options: {
  readonly fastCore: string;
  readonly strongCore: string;
  readonly taskInput: unknown;
  readonly callCore: (
    model: string,
    taskInput: unknown,
    meta: { tier: "fast" | "strong"; priorFailure?: CascadeCoreResult },
  ) => Promise<CascadeCoreResult>;
  readonly validate: (result: CascadeCoreResult, taskInput: unknown) => Promise<boolean> | boolean;
}): Promise<CascadeRunResult> => {
  const router = new CascadeRouter({
    fastCore: options.fastCore,
    strongCore: options.strongCore,
    callCore: options.callCore,
    validate: options.validate,
  });
  return router.run(options.taskInput);
};
