export const ASSAY_MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const ASSAY_MCP_DEFAULT_PROTOCOL = "2025-03-26";

export const ASSAY_MCP_TOOL_NAMES = [
  "assay_start",
  "assay_status",
  "assay_warden_check",
  "assay_lessons_match",
  "assay_dispatch_spore",
] as const;

export type McpSessionRecord = {
  readonly sessionId: string;
  readonly protocolVersion: string;
  readonly clientInfo: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type AssayMcpBackend = {
  readonly upsertSession: (
    sessionId: string,
    protocolVersion: string,
    clientInfo: string,
  ) => McpSessionRecord;
  readonly getSession: (sessionId: string) => McpSessionRecord | null;
  readonly deleteSession: (sessionId: string) => void;
  readonly startAssay: (args: Record<string, unknown>) => unknown;
  readonly getAssayStatus: (assayId: string) => unknown;
  readonly checkWarden: (assayId: string, seat: string, tool: string, text: string) => unknown;
  readonly matchLessons: (query: string) => unknown;
  readonly dispatchSpore: (assayId: string, args: Record<string, unknown>) => Promise<unknown>;
};

type JsonRpcRequest = {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
};

const negotiateProtocol = (requested: unknown): string => {
  if (
    typeof requested === "string" &&
    (ASSAY_MCP_PROTOCOL_VERSIONS as ReadonlyArray<string>).includes(requested)
  ) {
    return requested;
  }
  return ASSAY_MCP_DEFAULT_PROTOCOL;
};

export const mcpCorsHeaders = (
  sessionId?: string,
  protocolVersion?: string,
  contentType?: string,
): Record<string, string> => ({
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-allow-headers":
    "content-type, accept, authorization, mcp-session-id, mcp-protocol-version, last-event-id",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
  ...(sessionId ? { "mcp-session-id": sessionId } : {}),
  ...(protocolVersion ? { "mcp-protocol-version": protocolVersion } : {}),
  ...(contentType ? { "content-type": contentType } : {}),
});

export const ASSAY_MCP_TOOLS = [
  {
    name: "assay_start",
    description: "Create a durable Assay fleet ledger inside AssayDO SQLite.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        model: { type: "string" },
        budgetUsd: { type: "number" },
        seats: { type: "array" },
        attempts: { type: "array" },
      },
      required: ["name", "model", "budgetUsd"],
    },
  },
  {
    name: "assay_status",
    description: "Read the durable fleet status, ranked seats, digest, and warden counts.",
    inputSchema: {
      type: "object",
      properties: { assayId: { type: "string" } },
      required: ["assayId"],
    },
  },
  {
    name: "assay_warden_check",
    description: "Check a seat tool call against inline Sundog HandwiredHybridGuard (32B state).",
    inputSchema: {
      type: "object",
      properties: {
        assayId: { type: "string" },
        seat: { type: "string" },
        tool: { type: "string" },
        text: { type: "string" },
      },
      required: ["assayId", "seat", "tool", "text"],
    },
  },
  {
    name: "assay_lessons_match",
    description: "Match verified Sundog lessons stored in DO SQLite for a task query.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
  },
  {
    name: "assay_dispatch_spore",
    description: "Fork airgapped Spore Linux DOs, grade attempts, score traces, and seal digest.",
    inputSchema: {
      type: "object",
      properties: {
        assayId: { type: "string" },
        baseFiles: { type: "object" },
        gradeCmd: { type: "string" },
        candidates: { type: "array" },
      },
      required: ["assayId", "baseFiles", "gradeCmd", "candidates"],
    },
  },
] as const;

const ensureSession = (
  request: Request,
  backend: AssayMcpBackend,
  requestedProtocol?: unknown,
  clientInfo?: unknown,
): McpSessionRecord => {
  const incoming = request.headers.get("mcp-session-id")?.trim() ?? "";
  const headerProto = request.headers.get("mcp-protocol-version")?.trim();
  const existing = incoming ? backend.getSession(incoming) : null;
  const sessionId = incoming || crypto.randomUUID();
  const protocolVersion = negotiateProtocol(requestedProtocol ?? headerProto ?? existing?.protocolVersion);
  const clientInfoJson =
    clientInfo !== undefined ? JSON.stringify(clientInfo) : (existing?.clientInfo ?? "{}");
  return backend.upsertSession(sessionId, protocolVersion, clientInfoJson);
};

const handleRpcMessage = async (
  rpc: JsonRpcRequest,
  request: Request,
  backend: AssayMcpBackend,
): Promise<{
  readonly response: Record<string, unknown> | null;
  readonly session: McpSessionRecord;
}> => {
  const params = rpc.params ?? {};
  if (rpc.method === "initialize") {
    const session = ensureSession(request, backend, params.protocolVersion, params.clientInfo);
    return {
      session,
      response: {
        jsonrpc: "2.0",
        id: rpc.id ?? null,
        result: {
          protocolVersion: session.protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "assay-do", version: "0.2.0" },
        },
      },
    };
  }

  const session = ensureSession(request, backend);

  if (rpc.method.startsWith("notifications/") || rpc.id === undefined) {
    return { session, response: null };
  }
  if (rpc.method === "ping") {
    return { session, response: { jsonrpc: "2.0", id: rpc.id, result: {} } };
  }
  if (rpc.method === "resources/list") {
    return { session, response: { jsonrpc: "2.0", id: rpc.id, result: { resources: [] } } };
  }
  if (rpc.method === "prompts/list") {
    return { session, response: { jsonrpc: "2.0", id: rpc.id, result: { prompts: [] } } };
  }
  if (rpc.method === "tools/list") {
    return { session, response: { jsonrpc: "2.0", id: rpc.id, result: { tools: ASSAY_MCP_TOOLS } } };
  }
  if (rpc.method === "tools/call") {
    const name = String(params.name ?? "");
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    let out: unknown;
    if (name === "assay_start") {
      out = backend.startAssay(args);
    } else if (name === "assay_status") {
      out = backend.getAssayStatus(String(args.assayId ?? ""));
    } else if (name === "assay_warden_check") {
      out = backend.checkWarden(
        String(args.assayId ?? ""),
        String(args.seat ?? args.attempt ?? ""),
        String(args.tool ?? "bash"),
        String(args.text ?? ""),
      );
    } else if (name === "assay_lessons_match") {
      out = backend.matchLessons(String(args.query ?? ""));
    } else if (name === "assay_dispatch_spore") {
      out = await backend.dispatchSpore(String(args.assayId ?? ""), args);
    } else {
      return {
        session,
        response: {
          jsonrpc: "2.0",
          id: rpc.id,
          error: { code: -32601, message: `Unknown tool: ${name}` },
        },
      };
    }
    return {
      session,
      response: {
        jsonrpc: "2.0",
        id: rpc.id,
        result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] },
      },
    };
  }
  return {
    session,
    response: {
      jsonrpc: "2.0",
      id: rpc.id,
      error: { code: -32601, message: `Method not found: ${rpc.method}` },
    },
  };
};

const wantsSseOnly = (request: Request): boolean => {
  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  return (
    accept.includes("text/event-stream") && !accept.includes("application/json") && !accept.includes("*/*")
  );
};

const encodeResponse = (
  payload: unknown,
  request: Request,
  session: McpSessionRecord,
  status = 200,
): Response => {
  if (wantsSseOnly(request)) {
    const sse = `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
    return new Response(sse, {
      status,
      headers: {
        ...mcpCorsHeaders(session.sessionId, session.protocolVersion, "text/event-stream; charset=utf-8"),
        "cache-control": "no-cache",
      },
    });
  }
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: mcpCorsHeaders(session.sessionId, session.protocolVersion, "application/json"),
  });
};

export const handleAssayMcp = async (request: Request, backend: AssayMcpBackend): Promise<Response> => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: mcpCorsHeaders() });
  }

  if (request.method === "DELETE") {
    const incoming = request.headers.get("mcp-session-id")?.trim();
    if (incoming) backend.deleteSession(incoming);
    return new Response(null, { status: 204, headers: mcpCorsHeaders() });
  }

  if (request.method === "GET") {
    const accept = (request.headers.get("accept") ?? "").toLowerCase();
    if (accept.includes("text/event-stream")) {
      const session = ensureSession(request, backend);
      const body = `: connected session=${session.sessionId}\nretry: 3000\n\n`;
      return new Response(body, {
        status: 200,
        headers: {
          ...mcpCorsHeaders(session.sessionId, session.protocolVersion, "text/event-stream; charset=utf-8"),
          "cache-control": "no-cache",
          connection: "keep-alive",
        },
      });
    }
    return new Response(
      JSON.stringify(
        {
          name: "assay",
          version: "0.2.0",
          protocolVersion: ASSAY_MCP_DEFAULT_PROTOCOL,
          protocolVersions: ASSAY_MCP_PROTOCOL_VERSIONS,
          transport: "streamable-http",
          hibernationSafe: true,
          endpoint: "/mcp",
          tools: ASSAY_MCP_TOOL_NAMES,
        },
        null,
        2,
      ),
      { status: 200, headers: mcpCorsHeaders(undefined, ASSAY_MCP_DEFAULT_PROTOCOL, "application/json") },
    );
  }

  if (request.method !== "POST") {
    return new Response(null, {
      status: 405,
      headers: { ...mcpCorsHeaders(), allow: "GET, POST, DELETE, OPTIONS" },
    });
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON body" },
      }),
      { status: 400, headers: mcpCorsHeaders(undefined, ASSAY_MCP_DEFAULT_PROTOCOL, "application/json") },
    );
  }

  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request: empty batch" },
        }),
        { status: 400, headers: mcpCorsHeaders(undefined, ASSAY_MCP_DEFAULT_PROTOCOL, "application/json") },
      );
    }
    const responses: Array<Record<string, unknown>> = [];
    let lastSession = ensureSession(request, backend);
    for (const item of raw) {
      const handled = await handleRpcMessage(item as JsonRpcRequest, request, backend);
      lastSession = handled.session;
      if (handled.response !== null) responses.push(handled.response);
    }
    if (responses.length === 0) {
      return new Response(null, {
        status: 202,
        headers: mcpCorsHeaders(lastSession.sessionId, lastSession.protocolVersion),
      });
    }
    return encodeResponse(responses, request, lastSession, 200);
  }

  const handled = await handleRpcMessage(raw as JsonRpcRequest, request, backend);
  if (handled.response === null) {
    return new Response(null, {
      status: 202,
      headers: mcpCorsHeaders(handled.session.sessionId, handled.session.protocolVersion),
    });
  }
  const hasError = "error" in handled.response;
  return encodeResponse(handled.response, request, handled.session, hasError ? 400 : 200);
};
