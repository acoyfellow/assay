---
title: AssayDO
description: The whole assay control plane in one SQLite Durable Object. Locked contracts, DO Alarm heartbeats, REST, WebSocket, and MCP.
order: 5
---

`packages/do` puts the Cloud Terraloop state machine, DO Alarm heartbeat, Warden, lessons, Accrete bridge, and Spore dispatch in one Durable Object. Each board name gets its own instance and its own SQLite database.

## Endpoints

```text
POST /api/loops/arm?board=<name>
POST /api/loops/:id/lock?board=<name>
GET  /api/loops/:id?board=<name>
POST /api/loops/:id/tick?board=<name>
POST /api/loops/:id/stop?board=<name>
POST /api/accrete/run?board=<name>
POST /api/assays?board=<name>
GET  /api/assays/:id?board=<name>
POST /api/assays/:id/seats/:attempt/warden?board=<name>
POST /api/assays/:id/dispatch-spore?board=<name>
POST /api/lessons/promote?board=<name>
POST /api/lessons/match?board=<name>
GET  /api/events?board=<name>&since=0
WS   /api/stream?board=<name>
POST /mcp?board=<name>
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
