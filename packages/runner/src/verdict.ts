import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { LandReceipt } from "./land.ts";
import type { Receipt } from "./run.ts";

export type ShaVerdict =
  | {
      readonly kind: "land";
      readonly sha: string;
      readonly runDir: string;
      readonly fleet: string;
      readonly branch: string;
      readonly passed: boolean;
      readonly landed: number;
      readonly total: number;
      readonly receipt: LandReceipt;
    }
  | {
      readonly kind: "seat";
      readonly sha: string;
      readonly runDir: string;
      readonly fleet: string;
      readonly seat: string;
      readonly task: string;
      readonly passed: boolean;
      readonly receipt: Receipt;
    };

const HEX_PREFIX = /^[0-9a-f]{7,40}$/i;

const matchesSha = (query: string, candidate: string | null | undefined): boolean => {
  if (!candidate) return false;
  const q = query.trim().toLowerCase();
  const c = candidate.trim().toLowerCase();
  if (!HEX_PREFIX.test(q) || !HEX_PREFIX.test(c)) return q === c && q.length > 0;
  return c === q || c.startsWith(q) || q.startsWith(c);
};

const runDirsUnder = (root: string): string[] => {
  const abs = resolve(root);
  if (!existsSync(abs)) return [];
  if (existsSync(join(abs, "land.json")) || existsSync(join(abs, "assay.json"))) return [abs];
  return readdirSync(abs, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(abs, entry.name))
    .filter((dir) => existsSync(join(dir, "land.json")) || existsSync(join(dir, "assay.json")))
    .sort()
    .reverse();
};

export const findVerdict = (sha: string, runsRoot = "runs"): ShaVerdict | null => {
  for (const runDir of runDirsUnder(runsRoot)) {
    const landFile = join(runDir, "land.json");
    if (existsSync(landFile)) {
      const land = JSON.parse(readFileSync(landFile, "utf8")) as LandReceipt;
      if (matchesSha(sha, land.head)) {
        return {
          kind: "land",
          sha: land.head,
          runDir,
          fleet: land.fleet,
          branch: land.branch,
          passed: land.test.passed,
          landed: land.landed,
          total: land.tasks.length,
          receipt: land,
        };
      }
    }
    const assayFile = join(runDir, "assay.json");
    if (existsSync(assayFile)) {
      const assay = JSON.parse(readFileSync(assayFile, "utf8")) as {
        assayId: string;
        receipts: Receipt[];
      };
      const match = assay.receipts.find((receipt) => matchesSha(sha, receipt.sha));
      if (match) {
        return {
          kind: "seat",
          sha: match.sha,
          runDir,
          fleet: assay.assayId,
          seat: match.seat,
          task: match.task,
          passed: match.passed,
          receipt: match,
        };
      }
    }
  }
  return null;
};

export const verdictExitCode = (verdict: ShaVerdict | null): 0 | 1 | 2 => {
  if (verdict === null) return 2;
  return verdict.passed ? 0 : 1;
};
