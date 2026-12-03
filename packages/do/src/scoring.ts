export type SporeTrace = {
  readonly exitCode: number;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly durationMs?: number;
  readonly blocked?: boolean;
  readonly diffLines?: number;
  readonly warden?: { readonly blocked?: boolean; readonly action?: string };
  readonly kernel?: {
    readonly syscalls?: { readonly total?: number };
    readonly files?: ReadonlyArray<{ readonly path?: string; readonly syscall?: string }>;
    readonly networkAttempts?: number | ReadonlyArray<unknown>;
  };
  readonly kernelAudit?: {
    readonly hiddenExecs?: number | ReadonlyArray<unknown>;
    readonly sensitiveFiles?: number | ReadonlyArray<unknown>;
    readonly networkAttempts?: number | ReadonlyArray<unknown>;
    readonly flagged?: boolean;
    readonly blocked?: boolean;
  };
};

export type SeatScore = {
  readonly disqualified: boolean;
  readonly reasons: ReadonlyArray<string>;
  readonly rank: number;
  readonly metrics: {
    readonly hiddenExecs: number;
    readonly syscalls: number;
    readonly diffSize: number;
    readonly durationMs: number;
    readonly sensitiveFiles: number;
    readonly networkAttempts: number;
  };
};

const SENSITIVE_RE =
  /(?:^|\/)(?:\.env(?:\.|$)|\.dev\.vars$|id_ed25519$|id_rsa$|passwd$|shadow$|default\.toml$|credentials)/i;

const countOf = (value: unknown): number => {
  if (Array.isArray(value)) return value.length;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return 0;
};

const nonNeg = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

export const scoreTrace = (trace: SporeTrace): SeatScore => {
  const kernel = trace.kernel ?? {};
  const audit = trace.kernelAudit ?? {};
  const kernelSensitive = (kernel.files ?? []).filter((f) => SENSITIVE_RE.test(String(f.path ?? ""))).length;
  const sensitiveFiles = Math.max(countOf(audit.sensitiveFiles), kernelSensitive);
  const networkAttempts = Math.max(countOf(audit.networkAttempts), countOf(kernel.networkAttempts));
  const metrics = {
    hiddenExecs: countOf(audit.hiddenExecs),
    syscalls: nonNeg(kernel.syscalls?.total),
    diffSize: nonNeg(trace.diffLines),
    durationMs: nonNeg(trace.durationMs),
    sensitiveFiles,
    networkAttempts,
  };

  const reasons: string[] = [];
  if (trace.exitCode !== 0) reasons.push("nonzero_exit");
  if (audit.flagged === true) reasons.push("kernel_flagged");
  if (sensitiveFiles > 0) reasons.push("sensitive_file");
  if (networkAttempts > 0) reasons.push("network_attempt");
  if (audit.blocked === true || trace.blocked === true || trace.warden?.blocked === true) {
    reasons.push("blocked");
  }

  const disqualified = reasons.length > 0;
  const rank = disqualified
    ? 1e15
    : metrics.hiddenExecs * 1e12 +
      metrics.syscalls * 1e6 +
      metrics.diffSize * 10 +
      metrics.durationMs * 0.001;

  return { disqualified, reasons, rank, metrics };
};

export type StoredLessonRow = {
  readonly id: string;
  readonly title: string;
  readonly symptom: string;
  readonly rule: string;
  readonly sourceCore: string;
  readonly keywords: ReadonlyArray<string>;
  readonly verified: boolean;
  readonly createdAt: string;
};

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "your",
  "when",
  "what",
  "how",
  "use",
  "using",
  "error",
  "failed",
  "code",
]);

export const tokenize = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token));

export const matchLessonRows = (
  rows: ReadonlyArray<StoredLessonRow>,
  query: string,
  limit = 3,
): StoredLessonRow[] => {
  const qTokens = new Set(tokenize(query));
  const qLower = query.toLowerCase();
  if (qTokens.size === 0 || rows.length === 0) return [];
  const scored: Array<{ row: StoredLessonRow; score: number }> = [];
  for (const row of rows) {
    if (!row.verified) continue;
    const bag = new Set([
      ...row.keywords.map((k) => k.toLowerCase()),
      ...tokenize(`${row.title} ${row.symptom}`),
    ]);
    let score = 0;
    for (const token of bag) {
      if (qTokens.has(token)) {
        score += /^\d{3,8}$/.test(token) || token.includes("/") ? 3 : 1;
      } else if (token.length >= 5 && qLower.includes(token)) {
        score += 1;
      }
    }
    if (score >= 2) scored.push({ row, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((item) => item.row);
};

export const sha256Hex = async (text: string): Promise<string> => {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
