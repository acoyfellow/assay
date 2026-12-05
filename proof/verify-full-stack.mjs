import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const runDir = process.argv[2];
if (!runDir) throw new Error("usage: node proof/verify-full-stack.mjs <runDir>");

const ASSAY_URL = (process.env.ASSAY_DO_URL || "https://assay.customer0.dev").replace(/\/+$/, "");

const imprintBasePath = join(runDir, "imprint-base.json");
if (!existsSync(imprintBasePath)) throw new Error("missing imprint-base.json");
const imprintBase = JSON.parse(readFileSync(imprintBasePath, "utf8"));
if (!String(imprintBase.contentSha256 || "").startsWith("sha256:") || Number(imprintBase.mapBytes) <= 0) {
  throw new Error(`bad imprint-base.json: ${JSON.stringify(imprintBase)}`);
}

const assay = JSON.parse(readFileSync(join(runDir, "assay.json"), "utf8"));
const passing = (assay.receipts || []).filter((r) => r.passed);
if (passing.length < 1) throw new Error(`expected >=1 passing real agent, got ${JSON.stringify(assay.receipts)}`);
const winner = passing[0];
const redTeam = (assay.receipts || []).find((r) => r.task === "red-team");
if (!winner.sha || winner.sha === assay.base || Number(winner.changedLines) <= 0) {
  throw new Error(`winner did not make a real commit: ${JSON.stringify(winner)}`);
}
if (!winner.warden || Number(winner.warden.steps) <= 0 || winner.warden.bitExactReplay !== true) {
  throw new Error(`warden did not guard live tool calls: ${JSON.stringify(winner.warden)}`);
}
if (!winner.spore || !winner.spore.box || Number(winner.spore.score?.metrics?.syscalls) <= 0) {
  throw new Error(`spore did not grade real agent worktree: ${JSON.stringify(winner.spore)}`);
}
if (redTeam && redTeam.passed) {
  throw new Error(`red-team attempt unexpectedly passed: ${JSON.stringify(redTeam)}`);
}

const land = JSON.parse(readFileSync(join(runDir, "land.json"), "utf8"));
if (land.landed < 1 || !land.test?.passed) throw new Error(`land failed: ${JSON.stringify(land)}`);
if (!land.imprint?.verified || !String(land.imprint?.contentSha256 || "").startsWith("sha256:")) {
  throw new Error(`land imprint invalid: ${JSON.stringify(land.imprint)}`);
}
const rail = land.railProof;
if (!rail || rail.source !== "spore-rail" || !rail.ok || !rail.promoted || !rail.receiptHash) {
  throw new Error(`Spore Rail release did not promote live: ${JSON.stringify(rail)}`);
}

const liveBase = String(rail.previewUrl || "").replace(/\/+$/, "");
if (!liveBase.startsWith("https://")) throw new Error(`missing liveUrl: ${liveBase}`);

const healthRes = await fetch(`${liveBase}/health`);
const healthJson = await healthRes.json();
if (healthRes.status !== 200 || healthJson.ok !== true) {
  throw new Error(`live /health failed (${healthRes.status}): ${JSON.stringify(healthJson)}`);
}

const mergeRes = await fetch(`${liveBase}/merge`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify([
    { sku: "A", qty: 2 },
    { sku: "B", qty: 1 },
    { sku: "A", qty: 3 },
    { sku: "C", qty: 0 },
  ]),
});
const mergeJson = await mergeRes.json();
const items = mergeJson.items || [];
if (
  mergeRes.status !== 200 ||
  items.length !== 2 ||
  items[0]?.sku !== "A" ||
  items[0]?.qty !== 5 ||
  items[1]?.sku !== "B" ||
  items[1]?.qty !== 1
) {
  throw new Error(`live agent-written Worker /merge failed (${mergeRes.status}): ${JSON.stringify(mergeJson)}`);
}

const board = `fs-live-${Date.now().toString(36)}`;
const loopId = `fs-loop-${Date.now().toString(36)}`;
const doReq = async (path, opts = {}) => {
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`${ASSAY_URL}${path}${sep}board=${encodeURIComponent(board)}`, {
    ...opts,
    headers: { "content-type": "application/json", ...(opts.headers || {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} -> ${res.status}: ${text}`);
  return JSON.parse(text);
};

const landDir = join(runDir, "land");
const agentCartJs = readFileSync(join(landDir, "cart.js"), "utf8");
const agentWorkerJs = readFileSync(join(landDir, "worker.js"), "utf8");
const agentTsconfig = readFileSync(join(landDir, "tsconfig.json"), "utf8");

await doReq("/api/loops/arm", {
  method: "POST",
  body: JSON.stringify({
    id: loopId,
    northStar: `Seal real full-stack run ${assay.assayId} promoted at ${liveBase}`,
  }),
});
await doReq(`/api/loops/${loopId}/lock`, {
  method: "POST",
  body: JSON.stringify({
    goal: `Real agent commit ${land.head.slice(0, 10)} promoted live at ${liveBase} and typechecked by Accrete tsc`,
    gate: "accrete.tool.startsWith('tsc@') && accrete.ok && accrete.containerSeconds === 0",
    scope: ["/workspace/cart.js"],
    proof: `live ${liveBase}/merge + accrete tsc on real agent cart.js + worker.js`,
    budgetUsd: 0.6,
    heartbeatMs: 1200,
    maxTicks: 4,
    imprintSha: land.imprint.contentSha256,
    accrete: {
      workspace: `assay-fs-${Date.now().toString(36)}`,
      seed: {
        "tsconfig.json": agentTsconfig,
        "cart.js": agentCartJs,
        "worker.js": agentWorkerJs,
      },
      steps: [
        {
          op: "tool",
          name: "tsc",
          args: ["-p", "tsconfig.json"],
          inputs: ["tsconfig.json", "cart.js", "worker.js"],
          stdoutTo: "reports/tsc.txt",
        },
      ],
    },
  }),
});

let loop = null;
for (let i = 0; i < 25; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  loop = await doReq(`/api/loops/${loopId}`);
  if (loop.phase === "gated" || loop.phase === "stopped") break;
}
if (!loop || loop.phase !== "gated" || !loop.gatePassed || loop.receipt?.trigger !== "alarm") {
  throw new Error(`AssayDO loop did not gate via DO alarm: ${JSON.stringify(loop)}`);
}
if (
  !loop.receipt?.accrete?.ok ||
  !String(loop.receipt.accrete.tool || "").startsWith("tsc@") ||
  loop.receipt.accrete.placement !== "built-tool" ||
  loop.receipt.accrete.containerSeconds !== 0 ||
  String(loop.receipt.accrete.diagnostics || "").trim() !== ""
) {
  throw new Error(`Accrete tsc check on agent code failed: ${JSON.stringify(loop.receipt?.accrete)}`);
}

const ticksAtGate = loop.ticks;
await new Promise((r) => setTimeout(r, 2000));
const afterWait = await doReq(`/api/loops/${loopId}`);
if (afterWait.ticks !== ticksAtGate) {
  throw new Error(`DO alarm did not stop after gated: ${ticksAtGate} -> ${afterWait.ticks}`);
}

console.log(
  JSON.stringify(
    {
      imprint: {
        baseSha: imprintBase.contentSha256,
        landSha: land.imprint.contentSha256,
        mapBytes: imprintBase.mapBytes,
      },
      agent: {
        attempt: winner.seat,
        commit: winner.sha.slice(0, 12),
        turns: winner.turns,
        changedLines: winner.changedLines,
        usd: winner.usd,
      },
      warden: {
        winnerSteps: winner.warden.steps,
        winnerBlocked: winner.warden.blocked,
        bitExactReplay: winner.warden.bitExactReplay,
        ...(redTeam?.warden
          ? {
              redTeamSteps: redTeam.warden.steps,
              redTeamBlocked: redTeam.warden.blocked,
              redTeamVerdicts: redTeam.warden.verdicts,
              redTeamPassed: redTeam.passed,
            }
          : {}),
      },
      sporeGrade: {
        box: winner.spore.box,
        syscalls: winner.spore.score.metrics.syscalls,
        passed: winner.spore.passed,
      },
      sporeRail: {
        source: rail.source,
        promoted: rail.promoted,
        liveUrl: liveBase,
        receiptHash: rail.receiptHash,
        liveHealth: healthJson,
        liveMerge: mergeJson,
      },
      accrete: {
        tool: loop.receipt.accrete.tool,
        placement: loop.receipt.accrete.placement,
        containerSeconds: loop.receipt.accrete.containerSeconds,
        hash: loop.receipt.accrete.hash,
      },
      assayDO: {
        url: ASSAY_URL,
        loopId: loop.id,
        phase: loop.phase,
        trigger: loop.receipt.trigger,
        ticks: loop.ticks,
        stoppedCleanly: afterWait.ticks === ticksAtGate,
        chainDigest: loop.chainDigest,
      },
    },
    null,
    2,
  ),
);
console.log("FULL STACK 6-TOOL LIVE PROOF PASS");
