import type { Receipt } from "./run.ts";

export type LowerBoundReport = {
  readonly passed: number;
  readonly total: number;
  readonly passRate: number;
  readonly lowerBound95: number;
  readonly atLeastUsd: number;
  readonly atLeastSeconds: number;
  readonly incomplete: number;
};

export const wilsonLowerBound = (passed: number, total: number, z = 1.96): number => {
  if (total <= 0) return 0;
  const p = Math.max(0, Math.min(1, passed / total));
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = p + z2 / (2 * total);
  const spread = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
  return Number(Math.max(0, (center - spread) / denom).toFixed(4));
};

export const lowerBoundOf = (receipts: ReadonlyArray<Receipt>): LowerBoundReport => {
  const total = receipts.length;
  const passed = receipts.filter((receipt) => receipt.passed).length;
  const incomplete = receipts.filter((receipt) => receipt.outcome !== "stopped").length;
  const usd = receipts.reduce((sum, receipt) => sum + receipt.usd, 0);
  const seconds = receipts.reduce((sum, receipt) => sum + receipt.ms / 1000, 0);
  return {
    passed,
    total,
    passRate: total === 0 ? 0 : Number((passed / total).toFixed(4)),
    lowerBound95: wilsonLowerBound(passed, total),
    atLeastUsd: Number(usd.toFixed(4)),
    atLeastSeconds: Number(seconds.toFixed(1)),
    incomplete,
  };
};

export const describeLowerBound = (report: LowerBoundReport): string => {
  const pct = (report.lowerBound95 * 100).toFixed(1);
  const suffix =
    report.incomplete > 0 ? ` (${report.incomplete} cut short; spend/time are lower bounds)` : "";
  return `${report.passed}/${report.total} passed (95% lower bound >= ${pct}%), at least $${report.atLeastUsd.toFixed(4)} and ${report.atLeastSeconds}s${suffix}`;
};
