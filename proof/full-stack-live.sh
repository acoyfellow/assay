#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

if [ -z "${ASSAY_UPSTREAM_URL:-}" ] && [ -f "$root/.tmp/relay.env" ]; then
  source "$root/.tmp/relay.env"
fi

if [ -z "${ASSAY_UPSTREAM_URL:-}" ]; then
  if [ -n "${ANTHROPIC_API_KEY:-}" ]; then
    export ASSAY_UPSTREAM_URL="https://api.anthropic.com"
    export ASSAY_UPSTREAM_HEADER="x-api-key"
    export ASSAY_UPSTREAM_TOKEN_ENV="ANTHROPIC_API_KEY"
  else
    echo "Set ASSAY_UPSTREAM_URL (or ANTHROPIC_API_KEY, or .tmp/relay.env) before running proof/full-stack-live.sh" >&2
    exit 1
  fi
fi

out_root="$root/.tmp/full-stack-runs"
mkdir -p "$out_root"
box="${ASSAY_SPORE_RAIL_BOX:-assay-fs-$(date +%s)}"

echo "== 0. Publishing broken seed Worker live to Spore Rail ($box)"
curl -sf -X POST "https://spore.customer0.dev/api/reset?box=${box}&wipe=1" > /dev/null
curl -sf -X PUT "https://spore.customer0.dev/api/files/cart.js?box=${box}" --data-binary "@examples/full-stack/seed/cart.js" > /dev/null
curl -sf -X PUT "https://spore.customer0.dev/api/files/worker.js?box=${box}" --data-binary "@examples/full-stack/seed/worker.js" > /dev/null
curl -sf -X POST "https://spore.customer0.dev/api/boxes/${box}/release" -H "content-type: application/json" -d '{"commitOid":"seed-broken","triad":false}' > /dev/null
echo "LIVE BROKEN APP: https://spore.customer0.dev/live/${box}/?watch=1"
if [ "${PAUSE_SEC:-0}" -gt 0 ]; then
  sleep "${PAUSE_SEC}"
fi

echo "== 1. Racing real Pi agents (Imprint + Sundog Warden + Spore hidden grading + red-team exfil probe)"
bun assay run examples/full-stack/plan.json --out "$out_root"

run_dir="$(ls -dt "$out_root"/full-stack-* | head -n 1)"
echo "== 2. Landing winner + promoting via Spore Rail (POST /api/boxes/${box}/release)"
ASSAY_SPORE_RAIL_URL="https://spore.customer0.dev" \
ASSAY_SPORE_RAIL_BOX="$box" \
bun assay land "$run_dir"

echo "== 3. Verifying all 6 live receipts (Imprint, Warden BLOCK_EXFIL, Spore, Spore Rail live URL, Accrete tsc, AssayDO Alarm)"
node proof/verify-full-stack.mjs "$run_dir"
