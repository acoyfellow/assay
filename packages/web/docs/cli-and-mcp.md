---
title: CLI and MCP
description: Drive the ledger from your own runner or agent, over the CLI or MCP.
order: 3
---

You only need this if you write your own runner. `assay run` already calls these for you.

Assay has one API. The CLI and the MCP tools both come from it, so they take the same inputs and refuse the same things. `--help` and the MCP tool schema use the same words.

## CLI

The CLI is a client of a running assay server.

```sh
export ASSAY_URL=http://localhost:8788/api
bun packages/server/src/cli.ts --help
```

| Subcommand | Does |
|---|---|
| `start-assay` | Freeze a plan and a budget |
| `claim-seat` | Hold a seat's worst-case cost |
| `record-receipt` | Record what a seat did |
| `record-grade` | Record the hidden grader's verdict |
| `cancel-assay` | Stop an assay |
| `assay-score get` | Read an assay's score |
| `seat-status get` | Read one seat |

A refusal prints JSON to stderr and exits with code 1.

## Hosted `AssayDO` MCP (Streamable HTTP)

For hosted evals, Spore fleet grading, Sundog Warden checks, and verified lessons, connect over Streamable HTTP to:

```text
https://assay.customer0.dev/mcp?board=<name>
```

- **Protocol:** JSON-RPC 2.0 over Streamable HTTP (`POST`, `GET` SSE, `DELETE`), negotiating `Mcp-Protocol-Version` (`2025-06-18`, `2025-03-26`, `2024-11-05`) and persisting `Mcp-Session-Id` in Durable Object SQLite (`mcp_sessions`) so sessions survive DO hibernation and cold starts.
- **Tools (5):** `assay_start`, `assay_status`, `assay_warden_check`, `assay_lessons_match`, `assay_dispatch_spore`.
- **Clean boundary:** Outer-loop orchestration (`terraloop_*`) and standalone `accrete_run` are not part of Assay MCP and return JSON-RPC `-32601`.

```json
{ "mcpServers": { "assay": { "url": "https://assay.customer0.dev/mcp?board=my-repo" } } }
```

## Local Ledger MCP (`packages/server`)

Two ways to connect to the local ledger API:

- **Over HTTP**, to the same server the CLI uses: `http://localhost:8788/mcp`.
- **Over stdio**, with its own in-memory model: `bun packages/server/src/mcp.ts`.

For Pi, put this in your project's `.pi/mcp.json`:

```json
{ "mcpServers": { "assay": { "url": "http://localhost:8788/mcp", "exposure": "direct" } } }
```

The local ledger tools are `AssayApi_StartAssay_send`, `AssayApi_ClaimSeat_send`, `AssayApi_RecordReceipt_send`, `AssayApi_RecordGrade_send`, `AssayApi_CancelAssay_send`, `AssayApi_AssayScore_get` and `AssayApi_SeatStatus_get`.
