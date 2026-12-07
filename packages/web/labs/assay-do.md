---
title: AssayDO
description: The hosted assay control plane in one SQLite Durable Object: evals, Spore fleet grading, Sundog Warden, verified lessons, and hibernation-safe Streamable-HTTP MCP.
order: 5
---

`packages/do` puts the Assay eval ledger, Sundog Warden, verified lessons, Spore grading dispatch, and hibernation-safe Streamable-HTTP MCP (`packages/do/src/mcp.ts`) in one Durable Object. Each `board` name gets its own instance and its own SQLite database (including an `mcp_sessions` table so `Mcp-Session-Id` survives DO hibernation and cold starts).

## MCP surface (5 tools)

`https://assay.customer0.dev/mcp?board=<name>` supports Streamable HTTP (`POST`, `GET` SSE, `DELETE`) and exposes exactly five Assay tools:

- `assay_start` — start a tracked eval run
- `assay_status` — inspect run score, attempts, and sealed digest
- `assay_warden_check` — evaluate a tool call through Sundog Warden
- `assay_lessons_match` — retrieve verified `FAIL -> PASS` lessons for a query
- `assay_dispatch_spore` — fan out candidate attempts to Spore DOs and score them

Duplicate outer-loop (`terraloop_*`) and standalone `accrete_run` MCP tools have been retired from `/mcp` and return JSON-RPC `-32601`. Verify live against production with:

```sh
node packages/do/scripts/prove-mcp-live.mjs
```

## Endpoints

```text
GET  /health
POST /api/assays?board=<name>
GET  /api/assays/:id?board=<name>
POST /api/assays/:id/seats/:attempt/warden?board=<name>
POST /api/assays/:id/dispatch-spore?board=<name>
GET  /api/lessons?board=<name>
POST /api/lessons/promote?board=<name>
POST /api/lessons/match?board=<name>
GET  /api/events?board=<name>&since=0
WS   /api/stream?board=<name>
POST /mcp?board=<name>
GET  /mcp?board=<name>
DELETE /mcp?board=<name>
```

## Try the Warden

```sh
curl -X POST "https://assay.customer0.dev/api/assays/demo/seats/a1/warden?board=try" \
  -H "content-type: application/json" \
  -d '{"tool":"bash","text":"qjs /workspace/grade.js"}'
```

Each board keeps its own Warden state, so a later call that uploads a file read earlier comes back `BLOCK_EXFIL`.

## Deploy your own

```sh
cd packages/do
wrangler deploy
```
