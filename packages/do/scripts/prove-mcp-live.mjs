const BASE = (process.env.ASSAY_DO_URL || "https://assay.customer0.dev").replace(/\/+$/, "");
const BOARD = `mcp-live-${Date.now().toString(36)}`;

const mcpPost = async (body, extraHeaders = {}) => {
  const res = await fetch(`${BASE}/mcp?board=${encodeURIComponent(BOARD)}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: text ? JSON.parse(text) : null };
};

const init = await mcpPost({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "prove-mcp-live" } },
});
if (init.status !== 200) throw new Error(`initialize failed: ${init.status} ${init.text}`);
const sid = init.headers.get("mcp-session-id");
if (!sid) throw new Error("missing mcp-session-id header on initialize");
if (init.headers.get("mcp-protocol-version") !== "2025-06-18") {
  throw new Error(`unexpected protocol version: ${init.headers.get("mcp-protocol-version")}`);
}

const notif = await mcpPost(
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { "mcp-session-id": sid },
);
if (notif.status !== 202) throw new Error(`notifications/initialized expected 202, got ${notif.status}`);

const list = await mcpPost(
  { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
  { "mcp-session-id": sid },
);
if (list.status !== 200) throw new Error(`tools/list failed: ${list.status}`);
const toolNames = list.json.result.tools.map((t) => t.name);
const expected = [
  "assay_start",
  "assay_status",
  "assay_warden_check",
  "assay_lessons_match",
  "assay_dispatch_spore",
];
if (JSON.stringify(toolNames) !== JSON.stringify(expected)) {
  throw new Error(`unexpected MCP tools: ${JSON.stringify(toolNames)}`);
}

for (const retired of ["terraloop_arm", "terraloop_status", "accrete_run"]) {
  const r = await mcpPost(
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: retired, arguments: {} } },
    { "mcp-session-id": sid },
  );
  if (r.status !== 400 || r.json?.error?.code !== -32601) {
    throw new Error(`retired tool ${retired} was not rejected with -32601: ${r.status} ${r.text}`);
  }
}

const coldCall = await mcpPost(
  {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "assay_lessons_match", arguments: { query: "typescript" } },
  },
  { "mcp-session-id": `evicted-cold-${Date.now().toString(36)}` },
);
if (coldCall.status !== 200 || !coldCall.json?.result?.content?.[0]?.text) {
  throw new Error(`cold-session assay_lessons_match failed: ${coldCall.status} ${coldCall.text}`);
}

const sseRes = await fetch(`${BASE}/mcp?board=${encodeURIComponent(BOARD)}`, {
  method: "GET",
  headers: { accept: "text/event-stream", "mcp-session-id": sid },
});
const sseText = await sseRes.text();
if (sseRes.status !== 200 || !sseText.includes("connected")) {
  throw new Error(`GET /mcp SSE failed: ${sseRes.status} ${sseText}`);
}

const delRes = await fetch(`${BASE}/mcp?board=${encodeURIComponent(BOARD)}`, {
  method: "DELETE",
  headers: { "mcp-session-id": sid },
});
if (delRes.status !== 204) throw new Error(`DELETE /mcp expected 204, got ${delRes.status}`);

console.log(
  JSON.stringify({
    ok: true,
    base: BASE,
    board: BOARD,
    sessionId: sid,
    protocolVersion: init.headers.get("mcp-protocol-version"),
    tools: toolNames,
    retiredRejected: ["terraloop_arm", "terraloop_status", "accrete_run"],
    coldSessionLessonsOk: true,
    sseReconnectOk: true,
    deleteSessionStatus: delRes.status,
  }),
);
console.log("MCP LIVE PROOF PASS");
