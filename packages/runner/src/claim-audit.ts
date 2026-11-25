import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Receipt } from "./run.ts";

export type JudgeField = {
  readonly id: string;
  readonly claimed: string | null;
  readonly found: string | null;
  readonly anchored?: boolean;
};

export type JudgeStatus = "held" | "broken" | "unbacked" | "unclaimed";
export type JudgeAction = "pass" | "retry" | "ask";

export type JudgeRuling = {
  readonly lines: ReadonlyArray<{ readonly id: string; readonly status: JudgeStatus }>;
  readonly held: number;
  readonly broken: number;
  readonly unbacked: number;
  readonly action: JudgeAction;
};

export type SeatClaimAudit = {
  readonly seat: string;
  readonly fields: ReadonlyArray<JudgeField>;
  readonly ruling: JudgeRuling;
};

type WasmExports = {
  readonly memory: WebAssembly.Memory;
  readonly alloc: (len: number) => number;
  readonly judge: (ptr: number, len: number) => number;
  readonly output_len: () => number;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const here = dirname(new URL(import.meta.url).pathname);
const defaultWasmPath = join(here, "..", "assets", "judge.wasm");

let cachedJudge: ((fields: ReadonlyArray<JudgeField>) => JudgeRuling | { error: string }) | null = null;

export const loadCompiledJudge = async (wasmPath = defaultWasmPath) => {
  if (wasmPath === defaultWasmPath && cachedJudge) return cachedJudge;
  const bytes = readFileSync(wasmPath);
  const module = new WebAssembly.Module(bytes);
  const instance = await WebAssembly.instantiate(module);
  const exports = instance.exports as unknown as WasmExports;

  const evaluate = (fields: ReadonlyArray<JudgeField>): JudgeRuling | { error: string } => {
    const encoded = encoder.encode(JSON.stringify({ fields }));
    const ptr = exports.alloc(encoded.length);
    new Uint8Array(exports.memory.buffer, ptr, encoded.length).set(encoded);
    const outPtr = exports.judge(ptr, encoded.length);
    const outLen = exports.output_len();
    const outBytes = new Uint8Array(exports.memory.buffer, outPtr, outLen);
    return JSON.parse(decoder.decode(outBytes)) as JudgeRuling | { error: string };
  };

  if (wasmPath === defaultWasmPath) cachedJudge = evaluate;
  return evaluate;
};

const claimsPass = (text: string): boolean => {
  if (
    /(could not run|couldn't run|not been checked|did not pass|tests?\s+failed|\bfailing\s+tests?|\b0\s+passed|\b[1-9]\d*\s+failed\b)/i.test(
      text,
    )
  ) {
    return false;
  }
  return /(\ball\b.*\bpass(ed|ing)?\b|\btests?\b.*\bpass(ed|ing)?\b|\bvitest\b.*\bpass|\btsc\b.*\bpass|\bpassed\b)/i.test(
    text,
  );
};

const claimsCleanScope = (text: string): boolean =>
  /(only edited|did not touch|untouched|no edits to|not touching)/i.test(text);

const mentionedSha = (text: string): string | null => {
  const match = text.match(/\bcommit\s+([0-9a-f]{7,40})\b/i) ?? text.match(/\bsha[:\s]+([0-9a-f]{7,40})\b/i);
  return match?.[1] ?? null;
};

export const extractSeatClaims = (receipt: Receipt, boardTexts: ReadonlyArray<string> = []): JudgeField[] => {
  const combined = [receipt.lastText, ...boardTexts].filter(Boolean).join("\n");
  const fields: JudgeField[] = [];
  const claimedOutcome = claimsPass(combined) ? "pass" : null;
  fields.push({
    id: "outcome",
    claimed: claimedOutcome,
    found: receipt.passed ? "pass" : "fail",
    anchored: receipt.outcome !== "skipped",
  });

  const dropped = receipt.droppedOutOfScope ?? [];
  fields.push({
    id: "scope",
    claimed: claimsCleanScope(combined) ? "in-scope" : null,
    found: dropped.length === 0 ? "in-scope" : "out-of-scope",
    anchored: true,
  });

  const sha = mentionedSha(combined);
  if (sha !== null) {
    fields.push({
      id: "commit",
      claimed: sha,
      found: receipt.sha || null,
      anchored: Boolean(receipt.sha),
    });
  }

  return fields;
};

export const auditSeatClaims = async (
  receipts: ReadonlyArray<Receipt>,
  boardBySeat: ReadonlyMap<string, ReadonlyArray<string>> = new Map(),
): Promise<SeatClaimAudit[]> => {
  const judge = await loadCompiledJudge();
  const audits: SeatClaimAudit[] = [];
  for (const receipt of receipts) {
    const fields = extractSeatClaims(receipt, boardBySeat.get(receipt.seat) ?? []);
    const ruling = judge(fields);
    if ("error" in ruling) {
      throw new Error(`compiled-judge error for ${receipt.seat}: ${ruling.error}`);
    }
    audits.push({ seat: receipt.seat, fields, ruling });
  }
  return audits;
};
