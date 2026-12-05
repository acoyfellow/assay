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

echo "== 1. Running real Pi agents (Imprint + Sundog Warden + Lessons + Spore hidden grading)"
bun assay run examples/full-stack/plan.json --out "$out_root"

run_dir="$(ls -dt "$out_root"/full-stack-* | head -n 1)"
echo "== 2. Landing winner + promoting via Spore Rail (POST /api/boxes/:box/release)"
box="assay-fs-$(date +%s)"
ASSAY_SPORE_RAIL_URL="https://spore.customer0.dev" \
ASSAY_SPORE_RAIL_BOX="$box" \
bun assay land "$run_dir"

echo "== 3. Verifying all 6 live receipts (Imprint, Warden, Spore, Spore Rail live URL, Accrete, AssayDO Alarm)"
node proof/verify-full-stack.mjs "$run_dir"
