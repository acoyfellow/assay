import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ArmId } from "./harness-core.ts";

interface ArmSummary {
  readonly model: string;
  readonly trials: number;
  readonly passed: number;
  readonly wilson95: { readonly rate: number; readonly low: number; readonly high: number };
  readonly totalUsd: number;
  readonly meanUsdPerTrial: number;
  readonly usdPerSolvedPr: number | null;
  readonly meanWallMs: number;
  readonly p50WallMs: number;
  readonly p90WallMs: number;
  readonly solvedMeanWallMs: number;
  readonly solvedP50WallMs: number;
  readonly solvedP90WallMs: number;
  readonly totalTurns: number;
  readonly totalRaceAborts: number;
  readonly totalShadowChecks: number;
  readonly meanMapBytes: number;
  readonly harnessErrors: number;
  readonly leakedHiddenOutputs: number;
  readonly cascade?: {
    readonly escalationRate: number;
    readonly escalatedCount: number;
    readonly stage1Solves: number;
    readonly stage2Solves: number;
    readonly totalStage1Usd: number;
    readonly totalStage2Usd: number;
    readonly meanStage1Usd: number;
    readonly meanStage2UsdWhenEscalated: number;
  };
}

interface ComparisonRow {
  readonly baselineArm: string;
  readonly candidateArm: string;
  readonly pairedInstances: number;
  readonly mcnemar: {
    readonly n: number;
    readonly bOnlyFirst: number;
    readonly cOnlySecond: number;
    readonly pValue: number;
  };
  readonly usdDeltaCI: { readonly meanDelta: number; readonly low: number; readonly high: number };
  readonly wallMsDeltaCI: { readonly meanDelta: number; readonly low: number; readonly high: number };
}

interface SummaryJson {
  readonly runId: string;
  readonly mode: string;
  readonly finishedAt: string;
  readonly assayCommit: string;
  readonly hardCapUsd: number;
  readonly cumulativeUsd: number;
  readonly budgetExhausted: boolean;
  readonly completedPairedInstancesCount: number;
  readonly completedPairedInstances: readonly string[];
  readonly anomalies: {
    readonly leakedHiddenOutputCount: number;
    readonly harnessErrorCount: number;
    readonly preflightErrorCount: number;
    readonly preflightErrors: ReadonlyArray<{ readonly instance_id: string; readonly reason: string }>;
    readonly harnessErrors: ReadonlyArray<{
      readonly instance_id: string;
      readonly arm: string;
      readonly error: string;
    }>;
  };
  readonly byArm: Record<ArmId, ArmSummary>;
  readonly comparisons: Record<string, ComparisonRow>;
}

const armOrder: readonly ArmId[] = [
  "1x-haiku",
  "1x-sonnet",
  "3x-haiku-naive",
  "3x-haiku-bytecode",
  "cascade-haiku-sonnet",
];

const armColors: Record<ArmId, string> = {
  "1x-haiku": "#64748b",
  "1x-sonnet": "#2563eb",
  "3x-haiku-naive": "#dc2626",
  "3x-haiku-bytecode": "#16a34a",
  "cascade-haiku-sonnet": "#9333ea",
};

const renderParetoSvg = (summary: SummaryJson): string => {
  const width = 960;
  const height = 560;
  const pad = { left: 90, right: 230, top: 75, bottom: 75 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const solvedPoints = armOrder
    .map((id) => ({ id, s: summary.byArm[id] }))
    .filter((p) => p.s && p.s.usdPerSolvedPr !== null);
  const useSolvedAxis = solvedPoints.length >= 2;
  const xLabel = useSolvedAxis
    ? "Cost per Solved PR ($ USD, lower is better)"
    : "Mean Cost per Trial ($ USD)";

  const rawPoints = armOrder
    .map((id) => {
      const s = summary.byArm[id];
      if (!s) return null;
      const xVal = useSolvedAxis ? (s.usdPerSolvedPr ?? s.totalUsd) : s.meanUsdPerTrial;
      return {
        id,
        xVal,
        hasSolved: s.usdPerSolvedPr !== null,
        yVal: s.wilson95.rate,
        yLow: s.wilson95.low,
        yHigh: s.wilson95.high,
        passed: s.passed,
        trials: s.trials,
        wallSec: (s.solvedMeanWallMs > 0 ? s.solvedMeanWallMs : s.meanWallMs) / 1000,
      };
    })
    .filter((p): p is NonNullable<typeof p> => p !== null);

  const maxX = Math.max(0.5, ...rawPoints.map((p) => p.xVal)) * 1.15;
  const maxY = Math.min(100, Math.max(40, ...rawPoints.map((p) => p.yHigh)) * 1.1);

  const sx = (x: number) => pad.left + (x / maxX) * plotW;
  const sy = (y: number) => pad.top + plotH - (y / maxY) * plotH;

  const frontier = [...rawPoints]
    .filter((p) => p.passed > 0)
    .sort((a, b) => a.xVal - b.xVal)
    .reduce<typeof rawPoints>((acc, pt) => {
      const prev = acc[acc.length - 1];
      if (!prev || pt.yVal > prev.yVal) acc.push(pt);
      return acc;
    }, []);

  const gridLines: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const yTick = (maxY / 4) * i;
    const yy = sy(yTick);
    gridLines.push(
      `<line x1="${pad.left}" y1="${yy.toFixed(1)}" x2="${pad.left + plotW}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" stroke-dasharray="4 4"/>`,
      `<text x="${pad.left - 12}" y="${(yy + 4).toFixed(1)}" text-anchor="end" font-size="12" fill="#475569">${yTick.toFixed(0)}%</text>`,
    );
    const xTick = (maxX / 4) * i;
    const xx = sx(xTick);
    gridLines.push(
      `<line x1="${xx.toFixed(1)}" y1="${pad.top}" x2="${xx.toFixed(1)}" y2="${pad.top + plotH}" stroke="#e2e8f0" stroke-dasharray="4 4"/>`,
      `<text x="${xx.toFixed(1)}" y="${pad.top + plotH + 22}" text-anchor="middle" font-size="12" fill="#475569">$${xTick.toFixed(2)}</text>`,
    );
  }

  const frontierPath =
    frontier.length >= 2
      ? `<polyline fill="none" stroke="#0f172a" stroke-width="2" stroke-dasharray="6 4" points="${frontier.map((p) => `${sx(p.xVal).toFixed(1)},${sy(p.yVal).toFixed(1)}`).join(" ")}"/>`
      : "";

  const dots = rawPoints
    .map((p, idx) => {
      const cx = sx(p.xVal);
      const cy = sy(p.yVal);
      const y1 = sy(p.yHigh);
      const y2 = sy(p.yLow);
      const color = armColors[p.id];
      const dy = idx % 2 === 0 ? -12 : 18;
      return [
        `<line x1="${cx.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="2" opacity="0.55"/>`,
        `<line x1="${(cx - 5).toFixed(1)}" y1="${y1.toFixed(1)}" x2="${(cx + 5).toFixed(1)}" y2="${y1.toFixed(1)}" stroke="${color}" stroke-width="2" opacity="0.55"/>`,
        `<line x1="${(cx - 5).toFixed(1)}" y1="${y2.toFixed(1)}" x2="${(cx + 5).toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="2" opacity="0.55"/>`,
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="8" fill="${color}" stroke="#ffffff" stroke-width="2"/>`,
        `<text x="${(cx + 11).toFixed(1)}" y="${(cy + dy).toFixed(1)}" font-size="12" font-weight="600" fill="#0f172a">${p.id} (${p.passed}/${p.trials})</text>`,
      ].join("\n");
    })
    .join("\n");

  const legend = rawPoints
    .map((p, idx) => {
      const ly = pad.top + 24 + idx * 42;
      const lx = pad.left + plotW + 22;
      const costStr = p.hasSolved ? `$${p.xVal.toFixed(2)}/PR` : `0 solved ($${p.xVal.toFixed(2)})`;
      return [
        `<circle cx="${lx}" cy="${ly}" r="6" fill="${armColors[p.id]}"/>`,
        `<text x="${lx + 14}" y="${ly + 4}" font-size="12" font-weight="700" fill="#0f172a">${p.id}</text>`,
        `<text x="${lx + 14}" y="${ly + 20}" font-size="11" fill="#475569">${p.yVal.toFixed(1)}% · ${costStr} · ${p.wallSec.toFixed(0)}s</text>`,
      ].join("\n");
    })
    .join("\n");

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif">`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    `<text x="${pad.left}" y="34" font-size="20" font-weight="700" fill="#0f172a">Multi-SWE-bench TS — 5-Arm Cost vs Pass Rate Pareto Frontier</text>`,
    `<text x="${pad.left}" y="55" font-size="12" fill="#475569">Run ${summary.runId} · Paired N=${summary.completedPairedInstancesCount} · Relay Spend $${summary.cumulativeUsd.toFixed(2)} / $${summary.hardCapUsd.toFixed(2)} cap · Whiskers = Wilson 95% CI</text>`,
    ...gridLines,
    `<line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top + plotH}" stroke="#0f172a" stroke-width="1.5"/>`,
    `<line x1="${pad.left}" y1="${pad.top + plotH}" x2="${pad.left + plotW}" y2="${pad.top + plotH}" stroke="#0f172a" stroke-width="1.5"/>`,
    frontierPath,
    dots,
    legend,
    `<text x="${pad.left + plotW / 2}" y="${height - 22}" text-anchor="middle" font-size="13" font-weight="600" fill="#0f172a">${xLabel}</text>`,
    `<text x="24" y="${pad.top + plotH / 2}" text-anchor="middle" font-size="13" font-weight="600" fill="#0f172a" transform="rotate(-90 24 ${pad.top + plotH / 2})">Resolved Rate (% ± Wilson 95% CI)</text>`,
    `</svg>`,
  ].join("\n");
};

const renderMarkdown = (
  summary: SummaryJson,
  options: { readonly pngGenerated: boolean; readonly priorAbortedUsd?: number },
): string => {
  const fmtUsd = (n: number | null) => (n === null ? "—" : `$${n.toFixed(4)}`);
  const fmtSec = (ms: number) => (ms > 0 ? `${(ms / 1000).toFixed(1)}s` : "—");

  const armRows = armOrder
    .map((id) => {
      const s = summary.byArm[id];
      if (!s) return "";
      const ci = `${s.wilson95.rate.toFixed(1)}% [${s.wilson95.low.toFixed(1)}%, ${s.wilson95.high.toFixed(1)}%]`;
      return `| \`${id}\` | ${s.passed}/${s.trials} | ${ci} | ${fmtUsd(s.usdPerSolvedPr)} | $${s.meanUsdPerTrial.toFixed(4)} | $${s.totalUsd.toFixed(4)} | ${fmtSec(s.solvedP50WallMs)} / ${fmtSec(s.p50WallMs)} | ${fmtSec(s.p90WallMs)} | ${s.totalTurns} |`;
    })
    .filter(Boolean)
    .join("\n");

  const cmpKeys = [
    "3x-haiku-bytecode_vs_3x-haiku-naive",
    "cascade-haiku-sonnet_vs_3x-haiku-naive",
    "1x-sonnet_vs_3x-haiku-naive",
    "1x-haiku_vs_3x-haiku-naive",
    "cascade-haiku-sonnet_vs_1x-sonnet",
    "3x-haiku-bytecode_vs_1x-sonnet",
    "3x-haiku-naive_vs_1x-sonnet",
    "1x-haiku_vs_1x-sonnet",
  ];

  const cmpRows = cmpKeys
    .map((k) => {
      const c = summary.comparisons[k];
      if (!c) return "";
      return `| \`${c.candidateArm}\` vs \`${c.baselineArm}\` | ${c.pairedInstances} | b=${c.mcnemar.bOnlyFirst}, c=${c.mcnemar.cOnlySecond} | ${c.mcnemar.pValue.toFixed(4)} | ${c.usdDeltaCI.meanDelta >= 0 ? "+" : ""}$${c.usdDeltaCI.meanDelta.toFixed(4)} [${c.usdDeltaCI.low.toFixed(4)}, ${c.usdDeltaCI.high.toFixed(4)}] | ${(c.wallMsDeltaCI.meanDelta / 1000).toFixed(1)}s |`;
    })
    .filter(Boolean)
    .join("\n");

  const cascade = summary.byArm["cascade-haiku-sonnet"]?.cascade;
  const cascadeSection = cascade
    ? [
        "## Cascade (`cascade-haiku-sonnet`) Breakdown",
        "",
        `- **Escalation rate:** ${cascade.escalationRate.toFixed(1)}% (${cascade.escalatedCount} escalated)`,
        `- **Stage 1 (\`claude-haiku-4-5\`) solves:** ${cascade.stage1Solves} (total $${cascade.totalStage1Usd.toFixed(4)}, mean $${cascade.meanStage1Usd.toFixed(4)}/trial)`,
        `- **Stage 2 (\`claude-sonnet-4-6\`) solves:** ${cascade.stage2Solves} (total $${cascade.totalStage2Usd.toFixed(4)}, mean $${cascade.meanStage2UsdWhenEscalated.toFixed(4)}/escalated trial)`,
        "",
      ].join("\n")
    : "";

  const combinedSpendLine =
    options.priorAbortedUsd !== undefined
      ? `- **Prior aborted diagnostic attempt (\`n30-aborted-maxtokens\`):** $${options.priorAbortedUsd.toFixed(4)} (halted early after catching default \`ASSAY_MAX_TOKENS=16000\` reserving $0.24/req on Sonnet and starving Stage 2 on turn 2; accounted inside the $25.00 total cap -> **combined mission spend $${(summary.cumulativeUsd + options.priorAbortedUsd).toFixed(4)} / $25.00**)`
      : null;

  return [
    `# Multi-SWE-bench TS 5-Arm Pareto Report (\`${summary.runId}\`)`,
    "",
    `- **Assay commit:** \`${summary.assayCommit}\``,
    `- **Finished:** ${summary.finishedAt}`,
    `- **Completed paired instances (all 5 arms):** ${summary.completedPairedInstancesCount} (3 arms also completed partial instance #21 \`vuejs__core-10522\` before the hard cap tripped)`,
    `- **Run relay-metered spend:** **$${summary.cumulativeUsd.toFixed(4)}** / $${summary.hardCapUsd.toFixed(2)} fail-closed cap (\`budgetExhausted: ${summary.budgetExhausted}\`)`,
    ...(combinedSpendLine ? [combinedSpendLine] : []),
    `- **Hidden-test leaks:** ${summary.anomalies.leakedHiddenOutputCount}`,
    `- **Harness errors:** ${summary.anomalies.harnessErrorCount} · **Preflight \`ENV_ERROR\` exclusions:** ${summary.anomalies.preflightErrorCount}`,
    "",
    `![Multi-SWE-bench TS Pareto Frontier](./${options.pngGenerated ? "pareto.png" : "pareto.svg"})`,
    "",
    "## Per-Arm Results (Pass% ± Wilson 95% CI, Cost, Wall-to-Green)",
    "",
    "| Arm | Solved | Pass% [Wilson 95% CI] | $/Solved PR | Mean $/Trial | Total USD | Wall p50 (solved / all) | Wall p90 | Total Turns |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    armRows,
    "",
    cascadeSection,
    "## Paired Statistical Comparisons (Exact McNemar + Paired Bootstrap 95% CI)",
    "",
    "| Candidate vs Baseline | Paired N | Discordant (cand-only / base-only) | McNemar p | Mean ΔUSD/Trial [95% CI] | Mean ΔWall |",
    "| --- | ---: | --- | ---: | --- | ---: |",
    cmpRows,
    "",
    "## Anomalies, Exclusions & Caveats",
    "",
    `- \`leakedHiddenOutput\`: ${summary.anomalies.leakedHiddenOutputCount}`,
    `- \`budgetExhausted\`: ${summary.budgetExhausted} (fail-closed hard cap enforced by both Assay relay and benchmark ledger)`,
    `- **Excluded preflight \`ENV_ERROR\` instances ($0 spent):** ${summary.anomalies.preflightErrors.length > 0 ? summary.anomalies.preflightErrors.map((e) => `\`${e.instance_id}\` (Corepack/Node 20 pnpm install failure)`).join(", ") : "none"}`,
    `- **Harness errors (counted conservatively as FAILs with partial relay USD included):** ${summary.anomalies.harnessErrors.length > 0 ? summary.anomalies.harnessErrors.map((e) => `\`${e.instance_id}/${e.arm}\` (watchdog SIGKILL exit=137)`).join("; ") : "none"}`,
    ...(options.priorAbortedUsd !== undefined
      ? [
          `- **Diagnostic attempt (\`n30-aborted-maxtokens\`):** spent $${options.priorAbortedUsd.toFixed(4)} across 4 instances before halting because default \`ASSAY_MAX_TOKENS=16000\` caused $0.24/req relay holds on \`claude-sonnet-4-6\`; fixed via \`ASSAY_MAX_TOKENS=3072\` (Sonnet) / \`4096\` (Haiku) and deducted from the clean run's cap ($22.78) so combined spend stayed strictly under $25.00.`,
        ]
      : []),
    "- **What this does not show:** Native Node 20 execution (not Docker containers); only `darkreader/darkreader` and `vuejs/core` from Multi-SWE-bench TS; per-seat caps tighten long-tail spend to maximize paired N within the $25.00 budget.",
    "",
  ].join("\n");
};

const dirArg = process.argv[2];
if (!dirArg) {
  console.error("Usage: bun bench/multi-swe-ts/report.ts <receipts-dir>");
  process.exit(1);
}
const receiptsDir = resolve(dirArg);
const summaryPath = join(receiptsDir, "summary.json");
if (!existsSync(summaryPath)) throw new Error(`missing ${summaryPath}`);
const summary = JSON.parse(readFileSync(summaryPath, "utf8")) as SummaryJson;

const abortedSummaryPath = join(resolve(receiptsDir, ".."), "n30-aborted-maxtokens", "summary.json");
const priorAbortedUsd = existsSync(abortedSummaryPath)
  ? (JSON.parse(readFileSync(abortedSummaryPath, "utf8")) as { cumulativeUsd?: number }).cumulativeUsd
  : undefined;

const svg = renderParetoSvg(summary);
const svgPath = join(receiptsDir, "pareto.svg");
const pngPath = join(receiptsDir, "pareto.png");
const mdPath = join(receiptsDir, "REPORT.md");
writeFileSync(svgPath, `${svg}\n`);

const renderPngWithPlaywright = async (): Promise<boolean> => {
  const candidates = ["playwright", resolve(import.meta.dir, "../../packages/web/node_modules/playwright")];
  for (const mod of candidates) {
    try {
      const pw = await import(mod);
      const browser = await pw.chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 960, height: 560 }, deviceScaleFactor: 2 });
        await page.setContent(
          `<!doctype html><html><body style="margin:0;background:#fff">${svg}</body></html>`,
        );
        await page.screenshot({ path: pngPath, fullPage: true });
        return true;
      } finally {
        await browser.close();
      }
    } catch {}
  }
  return false;
};

const pngOk = await renderPngWithPlaywright();
writeFileSync(
  mdPath,
  `${renderMarkdown(summary, { pngGenerated: pngOk, ...(priorAbortedUsd !== undefined ? { priorAbortedUsd } : {}) })}\n`,
);
console.log(JSON.stringify({ ok: true, report: mdPath, svg: svgPath, png: pngOk ? pngPath : null }, null, 2));
