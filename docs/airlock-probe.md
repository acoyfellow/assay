# Airlock Probe: Final Land Gate for Assay

Probed live at `https://airlock.coey.dev/` and `https://airlock.coey.dev/docs`, and inspected the local repository at `airlock/src/pipeline.ts`.

## What Airlock does
- Airlock is a deploy and promotion gate for a single candidate build named by content digest (`sha256:<64 hex>`).
- Pipeline order (`runPipeline(event, jobs, ports)`):
  1. **Deploy** (`ports.deploy(candidate)`): puts the candidate on a preview URL that receives no live traffic.
  2. **Fanout** (`ports.runFanout(jobs, slot)`): runs named check jobs (`{ name, ok, detail }`) against the preview URL (local `Promise.all`, Terrarium, or Cloudflare Durable Objects).
  3. **Sign & verify** (`ports.sign` + `keel` `verifySignedProof`): creates an Ed25519-signed proof bound to the exact candidate digest and evidence string, then verifies it against trusted keys.
  4. **Promote** (`ports.setFeatureGate(candidate, on)`): flips live traffic (or records a human promotion request) only when the signed proof admits the candidate. On failure, production is left untouched.

## What Airlock does NOT do
- It does not orchestrate parallel coding agents, isolate hidden grading tests during authoring, manage LLM spend caps, or merge multiple seat branches.
- Its Cloudflare Durable Object fanout runs a fixed set of HTTP/route checks (Workers block `eval`), not arbitrary test suites.

## Exact integration boundary with Assay
`assay` and `airlock` compose cleanly with zero overlap:

| Stage | Owner | Artifact / Handoff |
|---|---|---|
| Parallel authoring + key relay + hidden grading | `assay run` | Per-seat branches + `receipt.json` + `assay.json` |
| Deterministic AST merge + compiled-judge audit + full test gate | `assay land` | Landed commit SHA (`head`) + `land.json` |
| Commit verdict lookup | `assay verdict <sha> --json` | Exit `0` (green), `1` (red), `2` (none) |
| Preview deploy + edge checks + Ed25519-signed promote | `airlock` (`runPipeline`) | Signed `PipelineReceipt` bound to candidate `sha256` |

## Minimal hook to wire them together
Add one `TestJob` in Airlock's `jobs` list that gates promotion on Assay's landed commit verdict:

```ts
const assayGateJob = (sha: string, runsDir: string): TestJob => ({
  name: "assay-verdict",
  run: async () => {
    const proc = Bun.spawn(["bun", "assay", "verdict", sha, "--runs", runsDir, "--json"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const code = await proc.exited;
    const out = await new Response(proc.stdout).text();
    if (code !== 0) return { name: "assay-verdict", ok: false, detail: `exit ${code}: ${out.slice(0, 200)}` };
    const verdict = JSON.parse(out);
    const brokenClaims = (verdict.receipt?.claimAudit ?? []).filter((a: { ruling: { action: string } }) => a.ruling.action === "retry").length;
    return {
      name: "assay-verdict",
      ok: verdict.passed === true && brokenClaims === 0,
      detail: `landed ${verdict.landed}/${verdict.total}, brokenClaims=${brokenClaims}`,
    };
  },
});
```

## Limits and open questions
- Airlock names candidates by `sha256:<64 hex>` content digest; Assay names landed commits by 40-char git SHA-1. The handoff wrapper needs to map git tree/commit SHA -> content `sha256` digest when pushing to Airlock's Artifacts repo.
- Live promotion in Airlock stays human-gated by default (`requestRecorded: true`, `productionChanged: false`), which matches Assay's no-auto-deploy constraint.
