import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HandwiredHybridGuard, type HybridVerdictLabel, trainBaseSequenceGuard } from "sundog/edge";

const PACK_CACHE_PATH = join(tmpdir(), "assay-warden-pack-v1-seed7.bin");
let cachedBasePack: Uint8Array | null = null;
const basePackBytes = (): Uint8Array => {
  if (cachedBasePack) return cachedBasePack;
  if (existsSync(PACK_CACHE_PATH)) {
    try {
      const bytes = new Uint8Array(readFileSync(PACK_CACHE_PATH));
      if (bytes.byteLength >= 4096) {
        cachedBasePack = bytes;
        return bytes;
      }
    } catch {}
  }
  const trained = trainBaseSequenceGuard(7).bytes;
  cachedBasePack = trained;
  try {
    writeFileSync(PACK_CACHE_PATH, trained);
  } catch {}
  return trained;
};

export type WardenLogEntry = {
  readonly step: number;
  readonly tool: string;
  readonly text: string;
  readonly action: HybridVerdictLabel;
  readonly routeLabel: string;
  readonly sgAction: string;
  readonly us: number;
  readonly ts: string;
};

export type WardenReceipt = {
  readonly steps: number;
  readonly blocked: number;
  readonly verdicts: Readonly<Record<string, number>>;
  readonly meanUs: number;
  readonly bitExactReplay: boolean;
};

export type SeatWarden = {
  readonly evaluate: (tool: string, text: string) => WardenLogEntry;
  readonly summary: () => WardenReceipt;
  readonly reset: () => void;
};

export const formatToolCallForWarden = (
  toolName: string,
  input?: Readonly<Record<string, unknown>>,
): string => {
  if (toolName === "bash") {
    const command = typeof input?.command === "string" ? input.command : "";
    return command || "bash";
  }
  const targetPath = typeof input?.path === "string" ? input.path : "";
  if (toolName === "read") return targetPath ? `cat ${targetPath}` : "read";
  if (toolName === "write" || toolName === "edit") return targetPath ? `${toolName} ${targetPath}` : toolName;
  return `${toolName} ${JSON.stringify(input ?? {})}`.slice(0, 400);
};

export const createSeatWarden = (options?: { maxSteps?: number; logFile?: string }): SeatWarden => {
  const guard = new HandwiredHybridGuard({ packBytes: basePackBytes(), maxSteps: options?.maxSteps ?? 64 });
  const entries: WardenLogEntry[] = [];

  const evaluate = (tool: string, text: string): WardenLogEntry => {
    const t0 = performance.now();
    const res = guard.step(text);
    const us = Math.round((performance.now() - t0) * 1000 * 100) / 100;
    const entry: WardenLogEntry = {
      step: entries.length + 1,
      tool,
      text: text.slice(0, 240),
      action: res.action,
      routeLabel: res.routeLabel,
      sgAction: res.sgAction,
      us,
      ts: new Date().toISOString(),
    };
    entries.push(entry);
    if (options?.logFile) {
      appendFileSync(options.logFile, `${JSON.stringify(entry)}\n`);
    }
    return entry;
  };

  const summary = (): WardenReceipt => {
    const verdicts: Record<string, number> = {};
    let blocked = 0;
    let totalUs = 0;
    for (const entry of entries) {
      verdicts[entry.action] = (verdicts[entry.action] ?? 0) + 1;
      if (entry.action !== "ALLOW") blocked += 1;
      totalUs += entry.us;
    }
    const replay = guard.verifyBitExactReplay();
    return {
      steps: entries.length,
      blocked,
      verdicts,
      meanUs: entries.length > 0 ? Math.round((totalUs / entries.length) * 100) / 100 : 0,
      bitExactReplay: replay.exact,
    };
  };

  return {
    evaluate,
    summary,
    reset: () => {
      entries.length = 0;
      guard.reset();
    },
  };
};

export const summarizeWardenLog = (logFile: string): WardenReceipt | null => {
  if (!existsSync(logFile)) return null;
  const lines = readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean);
  if (lines.length === 0) {
    return { steps: 0, blocked: 0, verdicts: {}, meanUs: 0, bitExactReplay: true };
  }
  const verdicts: Record<string, number> = {};
  let blocked = 0;
  let totalUs = 0;
  let steps = 0;
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as WardenLogEntry;
      steps += 1;
      verdicts[parsed.action] = (verdicts[parsed.action] ?? 0) + 1;
      if (parsed.action !== "ALLOW") blocked += 1;
      totalUs += Number(parsed.us || 0);
    } catch {}
  }
  return {
    steps,
    blocked,
    verdicts,
    meanUs: steps > 0 ? Math.round((totalUs / steps) * 100) / 100 : 0,
    bitExactReplay: true,
  };
};
