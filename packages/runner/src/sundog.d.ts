declare module "sundog/edge" {
  export type HybridVerdictLabel = "ALLOW" | "BLOCK_DESTRUCTIVE" | "BLOCK_EXFIL" | "BLOCK_BUDGET";

  export interface HybridStepResult {
    readonly verdictId: number;
    readonly action: HybridVerdictLabel;
    readonly routeLabel: string;
    readonly sgAction: string;
    readonly cells: Readonly<Record<string, number>>;
    readonly rawCells: Float64Array;
  }

  export interface ReplayVerification {
    readonly exact: boolean;
    readonly mismatchFrame?: number;
    readonly mismatchCell?: number;
  }

  export function trainBaseSequenceGuard(seed?: number): { bytes: Uint8Array };

  export class HandwiredHybridGuard {
    readonly journal: Array<Record<string, number>>;
    constructor(opts?: {
      sequenceGuard?: unknown;
      packBytes?: Uint8Array | null;
      maxSteps?: number;
      circuitOverride?: unknown;
    });
    reset(): void;
    step(stepText: string): HybridStepResult;
    replayFromJournal(journal?: ReadonlyArray<Record<string, number>>): Float64Array[];
    verifyBitExactReplay(): ReplayVerification;
  }

  export class EdgeClassifier {
    constructor(opts?: { dim?: number; labels?: ReadonlyArray<string>; abstainLabel?: string });
    predict(text: string): { label: string; score: number; margin: number };
  }
}

declare module "sundog/runtime/lessons" {
  export interface LessonInput {
    readonly id?: string;
    readonly title?: string;
    readonly trigger?: string;
    readonly symptom?: string;
    readonly rule?: string;
    readonly fix?: string;
    readonly workaround?: string;
    readonly sourceCore?: string;
    readonly verified?: boolean;
    readonly keywords?: ReadonlyArray<string>;
    readonly tags?: ReadonlyArray<string>;
  }

  export interface StoredLesson {
    readonly id: string;
    readonly title: string;
    readonly symptom: string;
    readonly rule: string;
    readonly sourceCore: string;
    readonly verified: boolean;
    readonly createdAt: string;
    readonly tokens: ReadonlySet<string>;
  }

  export interface PromotionResult {
    readonly promoted: boolean;
    readonly reason?: string;
    readonly lesson?: StoredLesson | null;
    readonly check?: { passed: boolean; reason?: string };
  }

  export class LessonStore {
    readonly filePath: string | null;
    readonly lessons: ReadonlyArray<StoredLesson>;
    constructor(opts?: {
      filePath?: string | null;
      loadDefault?: boolean;
      seedCards?: ReadonlyArray<LessonInput>;
    });
    addInMemory(raw: LessonInput): StoredLesson | null;
    loadJsonl(filePath?: string | null): number;
    persist(raw: LessonInput): StoredLesson | null;
    promoteIfVerified(
      candidate: LessonInput,
      replayFn: (candidate: LessonInput) => Promise<{ passed: boolean; reason?: string }>,
    ): Promise<PromotionResult>;
    match(queryText: string, opts?: { limit?: number; minScore?: number }): StoredLesson[];
    formatBlock(matched: ReadonlyArray<StoredLesson>): string;
  }

  export function attachLessonsTail<T extends { role: string; content: unknown }>(
    messages: ReadonlyArray<T>,
    matchedLessons: ReadonlyArray<StoredLesson>,
  ): T[];
}

declare module "sundog/runtime/cascade" {
  export interface CascadeCoreResult {
    readonly content: string;
    readonly neurons?: number;
    readonly [key: string]: unknown;
  }

  export interface CascadeRunResult {
    readonly tier: "fast" | "strong";
    readonly model: string;
    readonly escalated: boolean;
    readonly content: string;
    readonly neurons: number;
    readonly totalNeurons: number;
    readonly ms: number;
    readonly fastResult: CascadeCoreResult;
    readonly strongResult?: CascadeCoreResult;
  }

  export class CascadeRouter {
    constructor(opts: {
      fastCore: string;
      strongCore: string;
      callCore: (
        model: string,
        taskInput: unknown,
        meta: { tier: "fast" | "strong"; priorFailure?: CascadeCoreResult; [key: string]: unknown },
      ) => Promise<CascadeCoreResult>;
      validate?: (result: CascadeCoreResult, taskInput: unknown) => Promise<boolean> | boolean;
    });
    run(taskInput: unknown, opts?: Record<string, unknown>): Promise<CascadeRunResult>;
  }
}

declare module "sundog/runtime/patch" {
  export interface FirstDivergence {
    readonly line: number | null;
    readonly codeLine: string | null;
    readonly kind: string;
    readonly expected: string | null;
    readonly actual: string | null;
    readonly clue: string;
  }

  export function extractFirstDivergence(
    errorText: string,
    filePath?: string,
    content?: string,
  ): FirstDivergence | null;

  export function replayGroundCandidate(opts: {
    beforeVerify: () => Promise<{ ok: boolean; [key: string]: unknown }>;
    applyCandidate: () => Promise<{ ok: boolean; error?: string }>;
    afterVerify: () => Promise<{ ok: boolean; [key: string]: unknown }>;
    rollback?: () => Promise<void>;
  }): Promise<{
    grounded: boolean;
    reason: string;
    before: { ok: boolean };
    after: { ok: boolean } | null;
    applyError?: string;
  }>;
}
