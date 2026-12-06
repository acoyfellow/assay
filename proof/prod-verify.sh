#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

PROD_URL="${PROD_URL:-https://assay.customer0.dev}"

curl -sf "$PROD_URL/health" > /dev/null
curl -sf "$PROD_URL/" > /dev/null
curl -sf "$PROD_URL/benchmarks/" > /dev/null
curl -sf "$PROD_URL/benchmarks/imprint/" > /dev/null
curl -sf "$PROD_URL/benchmarks/speed-and-cost/" > /dev/null
curl -sf "$PROD_URL/benchmarks/cli-vs-mcp/" | grep -q "url=/benchmarks/"

curl -sfI "$PROD_URL/demo-live.mp4" | grep -qi "video/mp4"
content_length=$(curl -sf "$PROD_URL/demo-live.mp4" | wc -c | tr -d ' ')
if [ "$content_length" -le 100000 ]; then
  echo "demo-live.mp4 content-length $content_length is not > 100000"
  exit 1
fi

(cd packages/web && bun test/audit.ts "$PROD_URL")

ASSAY_DO_URL="$PROD_URL" node packages/do/scripts/prove-cloud-terraloop.mjs

bash proof/gate.sh

echo "PROD VERIFY PASS"
