import { describe, expect, test } from "bun:test";
import {
  ASSAY_MCP_TOOL_NAMES,
  type AssayMcpBackend,
  handleAssayMcp,
  type McpSessionRecord,
} from "../src/mcp.ts";
import { matchLessonRows, type StoredLessonRow } from "../src/scoring.ts";

const makeMcpBackend = (
  persistedSessions: Map<string, McpSessionRecord>,
  lessons: ReadonlyArray<StoredLessonRow>,
): AssayMcpBackend => ({
  upsertSession: (sessionId, protocolVersion, clientInfo) => {
    const now = new Date().toISOString();
    const existing = persistedSessions.get(sessionId);
    const rec: McpSessionRecord = {
      sessionId,
      protocolVersion,
      clientInfo,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    persistedSessions.set(sessionId, rec);
    return rec;
  },
  getSession: (sessionId) => persistedSessions.get(sessionId) ?? null,
  deleteSession: (sessionId) => {
    persistedSessions.delete(sessionId);
  },
  startAssay: (args) => ({ id: "a1", ...args }),
  getAssayStatus: (assayId) => ({ id: assayId, status: "running" }),
  checkWarden: (assayId, seat, tool, text) => ({ assayId, seat, tool, text, action: "ALLOW" }),
  matchLessons: (query) => ({ lessons: matchLessonRows(lessons, query) }),
  dispatchSpore: async (assayId) => ({ assayId, winner: "s1" }),
});

describe("@assay/do MCP transport & hibernation reconnect", () => {
  test("exposes only the 5 Assay tools and rejects retired terraloop_* and accrete_run tools", async () => {
    const sessions = new Map<string, McpSessionRecord>();
    const backend = makeMcpBackend(sessions, []);

    const listRes = await handleAssayMcp(
      new Request("https://assay.customer0.dev/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
      backend,
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    const names = listJson.result.tools.map((t) => t.name);
    expect(names).toEqual([...ASSAY_MCP_TOOL_NAMES]);
    expect(names.some((n) => n.startsWith("terraloop_"))).toBe(false);
    expect(names).not.toContain("accrete_run");

    for (const retired of ["terraloop_arm", "terraloop_lock", "terraloop_status", "accrete_run"]) {
      const callRes = await handleAssayMcp(
        new Request("https://assay.customer0.dev/mcp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: retired, arguments: {} },
          }),
        }),
        backend,
      );
      expect(callRes.status).toBe(400);
      const errJson = (await callRes.json()) as { error: { code: number; message: string } };
      expect(errJson.error.code).toBe(-32601);
      expect(errJson.error.message).toContain(retired);
    }
  });

  test("survives cold start / DO hibernation, stale session ids, SSE GET, DELETE, CORS, and reconnect", async () => {
    const persisted = new Map<string, McpSessionRecord>();
    const sampleLessons: StoredLessonRow[] = [
      {
        id: "l-ts",
        title: "strict tsconfig",
        symptom: "TypeScript exactOptionalPropertyTypes error",
        rule: "omit undefined optional keys via conditional spread",
        sourceCore: "assay-do",
        keywords: ["typescript", "optional", "tsconfig"],
        verified: true,
        createdAt: "2026-12-07T00:00:00Z",
      },
    ];

    const coldBackend1 = makeMcpBackend(persisted, sampleLessons);
    const initRes = await handleAssayMcp(
      new Request("https://assay.customer0.dev/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "my-ax" } },
        }),
      }),
      coldBackend1,
    );
    expect(initRes.status).toBe(200);
    const sid = initRes.headers.get("mcp-session-id") ?? "";
    expect(sid.length).toBeGreaterThan(8);
    expect(initRes.headers.get("mcp-protocol-version")).toBe("2025-06-18");

    const notifRes = await handleAssayMcp(
      new Request("https://assay.customer0.dev/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", "mcp-session-id": sid },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      }),
      coldBackend1,
    );
    expect(notifRes.status).toBe(202);
    expect(notifRes.headers.get("mcp-session-id")).toBe(sid);

    const sseRes = await handleAssayMcp(
      new Request("https://assay.customer0.dev/mcp", {
        method: "GET",
        headers: { accept: "text/event-stream", "mcp-session-id": sid },
      }),
      coldBackend1,
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    expect(await sseRes.text()).toContain("connected");

    const hibernatedBackend = makeMcpBackend(persisted, sampleLessons);
    const afterWake = await handleAssayMcp(
      new Request("https://assay.customer0.dev/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-session-id": sid,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "assay_lessons_match", arguments: { query: "typescript optional" } },
        }),
      }),
      hibernatedBackend,
    );
    expect(afterWake.status).toBe(200);
    expect(afterWake.headers.get("mcp-session-id")).toBe(sid);
    const wakeBody = (await afterWake.json()) as { result: { content: Array<{ text: string }> } };
    expect(wakeBody.result.content[0]?.text).toContain("l-ts");

    const staleSessionCall = await handleAssayMcp(
      new Request("https://assay.customer0.dev/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          "mcp-session-id": "evicted-session-from-before-deploy",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "assay_lessons_match", arguments: { query: "typescript tsconfig" } },
        }),
      }),
      hibernatedBackend,
    );
    expect(staleSessionCall.status).toBe(200);
    expect(staleSessionCall.headers.get("content-type")).toContain("text/event-stream");
    expect(await staleSessionCall.text()).toContain("l-ts");

    const delRes = await handleAssayMcp(
      new Request("https://assay.customer0.dev/mcp", {
        method: "DELETE",
        headers: { "mcp-session-id": sid },
      }),
      hibernatedBackend,
    );
    expect(delRes.status).toBe(204);
    expect(persisted.has(sid)).toBe(false);

    const optRes = await handleAssayMcp(
      new Request("https://assay.customer0.dev/mcp", { method: "OPTIONS" }),
      hibernatedBackend,
    );
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("access-control-allow-headers")).toContain("mcp-session-id");
    expect(optRes.headers.get("access-control-expose-headers")).toContain("mcp-session-id");

    const badJsonRes = await handleAssayMcp(
      new Request("https://assay.customer0.dev/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{bad",
      }),
      hibernatedBackend,
    );
    expect(badJsonRes.status).toBe(400);
    const badJson = (await badJsonRes.json()) as { error: { code: number } };
    expect(badJson.error.code).toBe(-32700);
  });
});
