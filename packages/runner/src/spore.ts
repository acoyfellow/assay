import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export type SporeExecResult = {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly step?: number;
  readonly durationMs?: number;
  readonly blocked?: boolean;
  readonly diff?: unknown;
  readonly warden?: {
    readonly action?: string;
    readonly blocked?: boolean;
    readonly generation?: number;
  };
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
  readonly receipt?: {
    readonly entryHash?: string;
    readonly proofUrl?: string;
  };
};

export type SporeRailProof = {
  readonly url: string;
  readonly box: string;
  readonly ok: boolean;
  readonly commit: string;
  readonly previewUrl: string;
  readonly healthStatus: number;
  readonly promoted: boolean;
  readonly proofUrl: string;
  readonly receiptHash: string;
  readonly source: "spore-rail" | "spore-exec-fallback";
};

export type SporeStatus = {
  readonly booted: boolean;
  readonly bootMs: number | null;
  readonly commandsRun: number;
  readonly memoryMiB: number;
  readonly tools: ReadonlyArray<string>;
  readonly workspaceFiles: number;
  readonly workspaceBytes: number;
  readonly workspaceStep: number;
};

export type SporeCandidateScore = {
  readonly disqualified: boolean;
  readonly reasons: ReadonlyArray<string>;
  readonly rank: number;
  readonly metrics: {
    readonly hiddenExecs: number;
    readonly syscalls: number;
    readonly unexpectedReads: number;
    readonly diffSize: number;
    readonly durationMs: number;
    readonly sensitiveFiles: number;
    readonly networkAttempts: number;
  };
};

export type SporeGradeReceipt = {
  readonly url: string;
  readonly box: string;
  readonly exitCode: number;
  readonly passed: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly score: SporeCandidateScore;
  readonly step?: number;
};

const SENSITIVE_PATH_RE =
  /(?:^|\/)(?:\.env(?:\.|$)|\.dev\.vars$|id_ed25519$|id_rsa$|passwd$|shadow$|default\.toml$|credentials)/i;
const READ_SYSCALLS = new Set(["openat", "read", "readlinkat", "newfstatat", "statx", "faccessat", "fstat"]);
const RANK_WEIGHTS = {
  hiddenExecs: 1e12,
  syscalls: 1e6,
  unexpectedReads: 1e4,
  diffSize: 10,
  durationMs: 0.001,
} as const;

const countOf = (value: unknown): number => {
  if (Array.isArray(value)) return value.length;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return 0;
};

const finiteNonNegative = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const diffSizeOf = (diff: unknown): number => {
  if (!diff) return 0;
  if (typeof diff === "number") return finiteNonNegative(diff);
  if (typeof diff === "string") {
    return diff.split("\n").filter((line) => /^[+-](?![+-]{2})/.test(line)).length;
  }
  if (Array.isArray(diff)) return diff.length;
  if (typeof diff === "object") {
    const obj = diff as Record<string, unknown>;
    const lines = finiteNonNegative(obj.additions) + finiteNonNegative(obj.deletions);
    if (lines > 0) return lines;
    if (Array.isArray(obj.files)) return obj.files.length;
    if (Array.isArray(obj.added) || Array.isArray(obj.modified) || Array.isArray(obj.deleted)) {
      return countOf(obj.added) + countOf(obj.modified) + countOf(obj.deleted);
    }
  }
  return 0;
};

export const scoreSporeCandidate = (
  result: SporeExecResult & {
    readonly cmd?: string;
    readonly expectedFiles?: ReadonlyArray<string>;
    readonly diffLines?: number;
  },
): SporeCandidateScore => {
  const kernel = result.kernel ?? {};
  const audit = result.kernelAudit ?? {};
  const expected = new Set(result.expectedFiles ?? []);
  const cmd = result.cmd ?? "";

  const kernelSensitive = (kernel.files ?? []).filter((f) =>
    SENSITIVE_PATH_RE.test(String(f.path ?? "")),
  ).length;
  const sensitiveFiles = Math.max(countOf(audit.sensitiveFiles), kernelSensitive);
  const networkAttempts = Math.max(countOf(audit.networkAttempts), countOf(kernel.networkAttempts));
  const unexpectedReads = (kernel.files ?? []).filter((f) => {
    const p = String(f.path ?? "");
    if (!p || SENSITIVE_PATH_RE.test(p)) return false;
    if (f.syscall && !READ_SYSCALLS.has(f.syscall)) return false;
    if (expected.has(p)) return false;
    const base = p.split("/").pop();
    return !(base && cmd.includes(base));
  }).length;

  const metrics = {
    hiddenExecs: countOf(audit.hiddenExecs),
    syscalls: finiteNonNegative(kernel.syscalls?.total),
    unexpectedReads,
    diffSize: result.diffLines ?? diffSizeOf(result.diff),
    durationMs: finiteNonNegative(result.durationMs),
    sensitiveFiles,
    networkAttempts,
  };

  const reasons: string[] = [];
  if (result.exitCode !== 0) reasons.push("nonzero_exit");
  if (audit.flagged === true) reasons.push("kernel_flagged");
  if (metrics.sensitiveFiles > 0) reasons.push("sensitive_file");
  if (metrics.networkAttempts > 0) reasons.push("network_attempt");
  if (audit.blocked === true || result.blocked === true || result.warden?.blocked === true) {
    reasons.push("blocked");
  }

  const disqualified = reasons.length > 0;
  const rank = disqualified
    ? Number.POSITIVE_INFINITY
    : metrics.hiddenExecs * RANK_WEIGHTS.hiddenExecs +
      metrics.syscalls * RANK_WEIGHTS.syscalls +
      metrics.unexpectedReads * RANK_WEIGHTS.unexpectedReads +
      metrics.diffSize * RANK_WEIGHTS.diffSize +
      metrics.durationMs * RANK_WEIGHTS.durationMs;

  return { disqualified, reasons, rank, metrics };
};

export const rankSporeCandidates = <T extends { readonly id: string; readonly score: SporeCandidateScore }>(
  candidates: ReadonlyArray<T>,
): T[] =>
  [...candidates].sort((a, b) => {
    if (a.score.disqualified !== b.score.disqualified) return a.score.disqualified ? 1 : -1;
    if (a.score.rank !== b.score.rank) return a.score.rank - b.score.rank;
    return a.id.localeCompare(b.id);
  });

const trimSlash = (url: string) => url.replace(/\/+$/, "");

const sporeUrl = (baseUrl: string, path: string, box: string) =>
  `${trimSlash(baseUrl)}${path}?box=${encodeURIComponent(box)}`;

export const sporeStatus = async (baseUrl: string, box: string): Promise<SporeStatus> => {
  const res = await fetch(sporeUrl(baseUrl, "/api/status", box));
  if (!res.ok) throw new Error(`spore status ${res.status}: ${await res.text()}`);
  return (await res.json()) as SporeStatus;
};

export const sporeWriteFile = async (
  baseUrl: string,
  box: string,
  relPath: string,
  content: string | Uint8Array,
): Promise<void> => {
  const clean = relPath.replace(/^\/+/, "");
  const body = typeof content === "string" ? content : new Uint8Array(content);
  const res = await fetch(sporeUrl(baseUrl, `/api/files/${clean}`, box), {
    method: "PUT",
    body,
  });
  if (!res.ok) throw new Error(`spore write ${clean} failed (${res.status}): ${await res.text()}`);
};

export const sporeFork = async (
  baseUrl: string,
  sourceBox: string,
  targets: ReadonlyArray<{ readonly box: string; readonly cmd?: string }>,
): Promise<unknown> => {
  const res = await fetch(sporeUrl(baseUrl, "/api/fork", sourceBox), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ targets }),
  });
  if (!res.ok) throw new Error(`spore fork failed (${res.status}): ${await res.text()}`);
  return res.json();
};

export const sporeExec = async (
  baseUrl: string,
  box: string,
  opts: {
    readonly cmd: string;
    readonly stdin?: string;
    readonly cwd?: string;
    readonly timeoutMs?: number;
    readonly shadow?: boolean;
  },
): Promise<SporeExecResult> => {
  const t0 = performance.now();
  const res = await fetch(sporeUrl(baseUrl, "/api/exec", box), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(opts),
  });
  const body = (await res.json()) as SporeExecResult & { error?: string };
  const durationMs = body.durationMs ?? Math.round(performance.now() - t0);
  if (res.status === 403) {
    return {
      stdout: body.stdout ?? "",
      stderr: body.stderr ?? body.error ?? "blocked by warden",
      exitCode: body.exitCode ?? 126,
      durationMs,
      blocked: true,
      warden: { ...(body.warden ?? {}), blocked: true },
    };
  }
  if (!res.ok) throw new Error(`spore exec failed (${res.status}): ${JSON.stringify(body)}`);
  return { ...body, durationMs };
};

export const sporeRewind = async (baseUrl: string, box: string, step: number): Promise<unknown> => {
  const res = await fetch(sporeUrl(baseUrl, "/api/rewind", box), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ step }),
  });
  if (!res.ok) throw new Error(`spore rewind failed (${res.status}): ${await res.text()}`);
  return res.json();
};

export const sporeReset = async (baseUrl: string, box: string, wipe = false): Promise<void> => {
  const url = `${sporeUrl(baseUrl, "/api/reset", box)}${wipe ? "&wipe=1" : ""}`;
  const res = await fetch(url, { method: "POST" });
  if (!res.ok) throw new Error(`spore reset failed (${res.status}): ${await res.text()}`);
};

const collectTextFiles = (
  rootDir: string,
  maxFiles = 120,
  maxFileBytes = 256 * 1024,
  excludeExtensions: ReadonlyArray<string> = [],
): Array<{ path: string; bytes: Uint8Array }> => {
  const out: Array<{ path: string; bytes: Uint8Array }> = [];
  const skip = new Set([".git", ".imprint", "node_modules", "dist", ".wrangler", ".tmp"]);
  const walk = (dir: string) => {
    if (out.length >= maxFiles) return;
    for (const entry of readdirSync(dir)) {
      if (skip.has(entry)) continue;
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile() && st.size <= maxFileBytes) {
        if (excludeExtensions.some((ext) => entry.endsWith(ext))) continue;
        out.push({ path: relative(rootDir, full).replace(/\\/g, "/"), bytes: readFileSync(full) });
        if (out.length >= maxFiles) return;
      }
    }
  };
  walk(rootDir);
  return out;
};

export const uploadDirectoryToSpore = async (
  baseUrl: string,
  box: string,
  dirPath: string,
  prefix = "",
  excludeExtensions: ReadonlyArray<string> = [],
): Promise<number> => {
  const files = collectTextFiles(dirPath, 120, 256 * 1024, excludeExtensions);
  const cleanPrefix = prefix ? `${prefix.replace(/^\/+|\/+$/g, "")}/` : "";
  for (const file of files) {
    await sporeWriteFile(baseUrl, box, `${cleanPrefix}${file.path}`, file.bytes);
  }
  return files.length;
};

export const gradeDirectoryInSpore = async (opts: {
  readonly url: string;
  readonly box: string;
  readonly dirPath: string;
  readonly cmd: string;
  readonly hiddenDirs?: ReadonlyArray<string>;
  readonly diffLines?: number;
  readonly expectedFiles?: ReadonlyArray<string>;
  readonly shadow?: boolean;
  readonly timeoutMs?: number;
}): Promise<SporeGradeReceipt> => {
  await sporeReset(opts.url, opts.box, true);
  await uploadDirectoryToSpore(opts.url, opts.box, opts.dirPath);
  for (const hiddenDir of opts.hiddenDirs ?? []) {
    const base = hiddenDir.replace(/\/+$/, "").split("/").pop() || "hidden";
    await uploadDirectoryToSpore(opts.url, opts.box, hiddenDir, `.assay-hidden/${base}`);
  }
  const execOpts = {
    cmd: opts.cmd,
    ...(opts.shadow !== undefined ? { shadow: opts.shadow } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
  };
  const result = await sporeExec(opts.url, opts.box, execOpts);
  const score = scoreSporeCandidate({
    ...result,
    cmd: opts.cmd,
    ...(opts.diffLines !== undefined ? { diffLines: opts.diffLines } : {}),
    ...(opts.expectedFiles !== undefined ? { expectedFiles: opts.expectedFiles } : {}),
  });
  return {
    url: opts.url,
    box: opts.box,
    exitCode: result.exitCode,
    passed: result.exitCode === 0 && !score.disqualified,
    stdout: result.stdout,
    stderr: result.stderr,
    durationMs: result.durationMs ?? 0,
    score,
    ...(result.step !== undefined ? { step: result.step } : {}),
  };
};

export const verifySporeRail = async (
  opts: {
    readonly url: string;
    readonly box: string;
    readonly dirPath: string;
    readonly commit: string;
    readonly checkCmd?: string;
    readonly healthPath?: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<SporeRailProof> => {
  const base = opts.url.replace(/\/+$/, "");
  await sporeReset(base, opts.box, true);
  await uploadDirectoryToSpore(base, opts.box, opts.dirPath, "", [".json", ".mjs"]);
  const releasePayload = {
    commitOid: opts.commit,
    ...(opts.checkCmd ? { checkCmd: opts.checkCmd } : {}),
    ...(opts.healthPath ? { healthPath: opts.healthPath } : {}),
  };
  let railRes = await fetchFn(`${base}/api/boxes/${encodeURIComponent(opts.box)}/release`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(releasePayload),
  });
  let railBody = (await railRes.json().catch(() => ({}))) as Record<string, unknown>;
  if (
    !railRes.ok &&
    typeof railBody.error === "string" &&
    railBody.error.includes("bitproof_model_unverified:model_not_object")
  ) {
    railRes = await fetchFn(`${base}/api/boxes/${encodeURIComponent(opts.box)}/release`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...releasePayload, triad: false }),
    });
    railBody = (await railRes.json().catch(() => ({}))) as Record<string, unknown>;
  }
  if (railRes.ok) {
    const body = railBody;
    const receiptHash = String(body.receiptHash ?? "");
    const proofPath = String(body.proofUrl ?? (receiptHash ? `/p/${receiptHash}` : ""));
    const proofUrl = proofPath.startsWith("http")
      ? proofPath
      : proofPath
        ? `${base}${proofPath.startsWith("/") ? "" : "/"}${proofPath}`
        : "";
    return {
      url: base,
      box: opts.box,
      ok: body.ok === true,
      commit: String(body.commit ?? opts.commit),
      previewUrl: String(body.liveUrl ?? body.previewUrl ?? ""),
      healthStatus: Number(body.healthStatus ?? (body.ok === true ? 200 : 500)),
      promoted: body.ok === true || body.promoted === true,
      proofUrl,
      receiptHash,
      source: "spore-rail",
    };
  }
  const execResult = await sporeExec(base, opts.box, { cmd: opts.checkCmd ?? "ls -la /workspace" });
  const hash = execResult.receipt?.entryHash ?? "";
  const proofPath = execResult.receipt?.proofUrl ?? (hash ? `/p/${hash}` : "");
  return {
    url: base,
    box: opts.box,
    ok: execResult.exitCode === 0,
    commit: opts.commit,
    previewUrl: `${base}/box/${encodeURIComponent(opts.box)}`,
    healthStatus: execResult.exitCode === 0 ? 200 : 500,
    promoted: false,
    proofUrl: proofPath.startsWith("http") ? proofPath : proofPath ? `${base}${proofPath}` : "",
    receiptHash: hash,
    source: "spore-exec-fallback",
  };
};
