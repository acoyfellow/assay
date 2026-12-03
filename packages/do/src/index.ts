import { DurableObject } from "cloudflare:workers";
import { HandwiredHybridGuard, trainBaseSequenceGuard } from "sundog/edge";
import {
  matchLessonRows,
  type SeatScore,
  type SporeTrace,
  type StoredLessonRow,
  scoreTrace,
  sha256Hex,
  tokenize,
} from "./scoring.ts";

export interface Env {
  readonly ASSAY_DO: DurableObjectNamespace<AssayDO>;
  readonly SPORE_URL?: string;
}

type StartAssayInput = {
  readonly id?: string;
  readonly name: string;
  readonly model: string;
  readonly budgetUsd: number;
  readonly seats: ReadonlyArray<{ readonly seat: string; readonly task: string }>;
};

type DispatchSporeInput = {
  readonly sporeUrl?: string;
  readonly baseFiles: Readonly<Record<string, string>>;
  readonly gradeCmd: string;
  readonly shadow?: boolean;
  readonly candidates: ReadonlyArray<{
    readonly seat: string;
    readonly task: string;
    readonly files?: Readonly<Record<string, string>>;
    readonly prepCmd?: string;
  }>;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
  });

const trimSlash = (url: string) => url.replace(/\/+$/, "");

const sporeFetch = async (
  baseUrl: string,
  path: string,
  box: string,
  init?: RequestInit,
): Promise<Response> => fetch(`${trimSlash(baseUrl)}${path}?box=${encodeURIComponent(box)}`, init);

let cachedBasePack: Uint8Array | null = null;
const basePackBytes = (): Uint8Array => {
  if (!cachedBasePack) cachedBasePack = trainBaseSequenceGuard(7).bytes;
  return cachedBasePack;
};

export class AssayDO extends DurableObject<Env> {
  private readonly guards = new Map<string, HandwiredHybridGuard>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.initSchema();
  }

  private initSchema() {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS assays (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        model TEXT NOT NULL,
        budget_micro_usd INTEGER NOT NULL,
        spent_micro_usd INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'running',
        digest TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS seats (
        assay_id TEXT NOT NULL,
        seat TEXT NOT NULL,
        task TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        passed INTEGER NOT NULL DEFAULT 0,
        turns INTEGER NOT NULL DEFAULT 0,
        spent_micro_usd INTEGER NOT NULL DEFAULT 0,
        rank REAL NOT NULL DEFAULT 1000000000000000,
        score_json TEXT NOT NULL DEFAULT '{}',
        spore_box TEXT NOT NULL DEFAULT '',
        grade_output TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (assay_id, seat)
      );
      CREATE TABLE IF NOT EXISTS warden_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        assay_id TEXT NOT NULL,
        seat TEXT NOT NULL,
        step INTEGER NOT NULL,
        tool TEXT NOT NULL,
        text TEXT NOT NULL,
        action TEXT NOT NULL,
        us REAL NOT NULL,
        ts TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS lessons (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        symptom TEXT NOT NULL,
        rule TEXT NOT NULL,
        source_core TEXT NOT NULL,
        keywords_json TEXT NOT NULL,
        verified INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        assay_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        ts TEXT NOT NULL
      );
    `);
  }

  private emit(assayId: string, kind: string, payload: unknown) {
    const ts = new Date().toISOString();
    const payloadJson = JSON.stringify(payload);
    this.ctx.storage.sql.exec(
      "INSERT INTO events (assay_id, kind, payload_json, ts) VALUES (?, ?, ?, ?)",
      assayId,
      kind,
      payloadJson,
      ts,
    );
    const frame = JSON.stringify({ assayId, kind, payload, ts });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(frame);
      } catch {}
    }
  }

  private guardFor(key: string): HandwiredHybridGuard {
    let guard = this.guards.get(key);
    if (!guard) {
      guard = new HandwiredHybridGuard({ packBytes: basePackBytes(), maxSteps: 64 });
      this.guards.set(key, guard);
    }
    return guard;
  }

  private startAssay(input: StartAssayInput) {
    const id = input.id?.trim() || `${input.name}-${Date.now().toString(36)}`;
    const now = new Date().toISOString();
    const budgetMicro = Math.round(Number(input.budgetUsd || 1) * 1_000_000);
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO assays (id, name, model, budget_micro_usd, spent_micro_usd, status, digest, created_at) VALUES (?, ?, ?, ?, 0, 'running', '', ?)",
      id,
      input.name,
      input.model,
      budgetMicro,
      now,
    );
    for (const seat of input.seats) {
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO seats (assay_id, seat, task, status, passed, turns, spent_micro_usd, rank, score_json, spore_box, grade_output, updated_at) VALUES (?, ?, ?, 'queued', 0, 0, 0, 1000000000000000, '{}', '', '', ?)",
        id,
        seat.seat,
        seat.task,
        now,
      );
    }
    this.emit(id, "assay.started", { name: input.name, model: input.model, seats: input.seats.length });
    return this.getAssayStatus(id);
  }

  private getAssayStatus(assayId: string) {
    const assayRows = this.ctx.storage.sql.exec("SELECT * FROM assays WHERE id = ?", assayId).toArray();
    const assay = assayRows[0];
    if (!assay) return null;
    const seats = this.ctx.storage.sql
      .exec("SELECT * FROM seats WHERE assay_id = ? ORDER BY passed DESC, rank ASC, seat ASC", assayId)
      .toArray()
      .map((row) => ({
        seat: String(row.seat),
        task: String(row.task),
        status: String(row.status),
        passed: Number(row.passed) === 1,
        turns: Number(row.turns),
        spentUsd: Number(row.spent_micro_usd) / 1_000_000,
        rank: Number(row.rank),
        score: JSON.parse(String(row.score_json || "{}")) as SeatScore | Record<string, never>,
        sporeBox: String(row.spore_box || ""),
        gradeOutput: String(row.grade_output || ""),
        updatedAt: String(row.updated_at),
      }));
    const wardenRows = this.ctx.storage.sql
      .exec("SELECT action, COUNT(*) AS count FROM warden_events WHERE assay_id = ? GROUP BY action", assayId)
      .toArray();
    const wardenSummary: Record<string, number> = {};
    for (const row of wardenRows) {
      wardenSummary[String(row.action)] = Number(row.count);
    }
    return {
      id: String(assay.id),
      name: String(assay.name),
      model: String(assay.model),
      status: String(assay.status),
      budgetUsd: Number(assay.budget_micro_usd) / 1_000_000,
      spentUsd: Number(assay.spent_micro_usd) / 1_000_000,
      digest: String(assay.digest || ""),
      createdAt: String(assay.created_at),
      passedSeats: seats.filter((s) => s.passed).length,
      totalSeats: seats.length,
      warden: wardenSummary,
      seats,
    };
  }

  private checkWarden(assayId: string, seat: string, tool: string, text: string) {
    const key = `${assayId}:${seat}`;
    const guard = this.guardFor(key);
    const t0 = performance.now();
    const res = guard.step(text);
    const us = Math.round((performance.now() - t0) * 1000 * 100) / 100;
    const countRow = this.ctx.storage.sql
      .exec("SELECT COUNT(*) AS n FROM warden_events WHERE assay_id = ? AND seat = ?", assayId, seat)
      .toArray()[0];
    const step = Number(countRow?.n ?? 0) + 1;
    const ts = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "INSERT INTO warden_events (assay_id, seat, step, tool, text, action, us, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      assayId,
      seat,
      step,
      tool,
      text.slice(0, 240),
      res.action,
      us,
      ts,
    );
    const blocked = res.action !== "ALLOW";
    this.emit(assayId, "warden.step", { seat, step, tool, action: res.action, blocked, us });
    return {
      assayId,
      seat,
      step,
      tool,
      action: res.action,
      blocked,
      routeLabel: res.routeLabel,
      us,
      bitExactReplay: guard.verifyBitExactReplay().exact,
    };
  }

  private allLessons(): StoredLessonRow[] {
    return this.ctx.storage.sql
      .exec("SELECT * FROM lessons ORDER BY created_at DESC")
      .toArray()
      .map((row) => ({
        id: String(row.id),
        title: String(row.title),
        symptom: String(row.symptom),
        rule: String(row.rule),
        sourceCore: String(row.source_core),
        keywords: JSON.parse(String(row.keywords_json || "[]")) as string[],
        verified: Number(row.verified) === 1,
        createdAt: String(row.created_at),
      }));
  }

  private promoteLesson(input: {
    readonly id?: string;
    readonly title: string;
    readonly symptom: string;
    readonly rule: string;
    readonly sourceCore?: string;
    readonly keywords?: ReadonlyArray<string>;
    readonly verified?: boolean;
  }) {
    if (input.verified === false) {
      return { promoted: false, reason: "verification_required" };
    }
    const id = input.id?.trim() || `lesson-${Date.now().toString(36)}`;
    const now = new Date().toISOString();
    const keywords = [
      ...new Set([...(input.keywords ?? []), ...tokenize(`${input.title} ${input.symptom}`)]),
    ];
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO lessons (id, title, symptom, rule, source_core, keywords_json, verified, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
      id,
      input.title,
      input.symptom,
      input.rule,
      input.sourceCore ?? "assay-do",
      JSON.stringify(keywords),
      now,
    );
    this.emit("global", "lesson.promoted", { id, title: input.title });
    return { promoted: true, id, keywords };
  }

  private async dispatchSpore(assayId: string, input: DispatchSporeInput) {
    const sporeBase = input.sporeUrl?.trim() || this.env.SPORE_URL || "https://spore.customer0.dev";
    const baseBox = `ado-${assayId}-base`.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 56);
    const resetRes = await fetch(
      `${trimSlash(sporeBase)}/api/reset?box=${encodeURIComponent(baseBox)}&wipe=1`,
      { method: "POST" },
    );
    if (!resetRes.ok) {
      throw new Error(`spore base reset failed: ${resetRes.status}`);
    }
    for (const [relPath, content] of Object.entries(input.baseFiles)) {
      const clean = relPath.replace(/^\/+/, "");
      const putRes = await sporeFetch(sporeBase, `/api/files/${clean}`, baseBox, {
        method: "PUT",
        body: content,
      });
      if (!putRes.ok) throw new Error(`spore base PUT ${clean} failed: ${putRes.status}`);
    }

    const targets = input.candidates.map((cand) => ({
      box: `ado-${assayId}-${cand.seat}`.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 56),
    }));
    const forkRes = await sporeFetch(sporeBase, "/api/fork", baseBox, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targets }),
    });
    if (!forkRes.ok) throw new Error(`spore fork failed: ${forkRes.status} ${await forkRes.text()}`);

    const results = await Promise.all(
      input.candidates.map(async (cand, idx) => {
        const box = targets[idx]?.box ?? `${baseBox}-${idx}`;
        let diffLines = 0;
        if (cand.files) {
          for (const [relPath, content] of Object.entries(cand.files)) {
            const clean = relPath.replace(/^\/+/, "");
            diffLines += content.split("\n").length;
            const putRes = await sporeFetch(sporeBase, `/api/files/${clean}`, box, {
              method: "PUT",
              body: content,
            });
            if (!putRes.ok) throw new Error(`spore seat PUT ${clean} failed: ${putRes.status}`);
          }
        }
        const cmd = cand.prepCmd ? `${cand.prepCmd} && ${input.gradeCmd}` : input.gradeCmd;
        const wardenCheck = this.checkWarden(assayId, cand.seat, "spore_exec", cmd);
        let trace: SporeTrace & { readonly stdout: string; readonly stderr: string };
        let sporeEntryHash = "";
        if (wardenCheck.blocked) {
          trace = {
            exitCode: 126,
            stdout: "",
            stderr: `blocked by AssayDO Sundog Warden (${wardenCheck.action})`,
            durationMs: 0,
            blocked: true,
            warden: { blocked: true, action: wardenCheck.action },
          };
        } else {
          const t0 = performance.now();
          const execRes = await sporeFetch(sporeBase, "/api/exec", box, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              cmd,
              ...(input.shadow !== undefined ? { shadow: input.shadow } : {}),
            }),
          });
          const body = (await execRes.json()) as SporeTrace & {
            error?: string;
            receipt?: { entryHash?: string };
          };
          sporeEntryHash = body.receipt?.entryHash ?? "";
          const blocked = execRes.status === 403 || body.blocked === true || body.warden?.blocked === true;
          trace = {
            exitCode: blocked ? 126 : Number(body.exitCode ?? 1),
            stdout: body.stdout ?? "",
            stderr: body.stderr ?? body.error ?? "",
            durationMs: body.durationMs ?? Math.round(performance.now() - t0),
            blocked,
            ...(body.warden ? { warden: body.warden } : {}),
            ...(body.kernel ? { kernel: body.kernel } : {}),
            ...(body.kernelAudit ? { kernelAudit: body.kernelAudit } : {}),
          };
        }

        const score = scoreTrace({ ...trace, diffLines });
        const passed = trace.exitCode === 0 && !score.disqualified;
        const now = new Date().toISOString();
        const gradeOutput = `${trace.stdout}${trace.stderr}`.trim().slice(-400);
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO seats (assay_id, seat, task, status, passed, turns, spent_micro_usd, rank, score_json, spore_box, grade_output, updated_at) VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?)",
          assayId,
          cand.seat,
          cand.task,
          passed ? "passed" : "failed",
          passed ? 1 : 0,
          score.rank,
          JSON.stringify(score),
          box,
          gradeOutput,
          now,
        );
        this.emit(assayId, "seat.graded", { seat: cand.seat, passed, rank: score.rank, box, sporeEntryHash });
        return {
          seat: cand.seat,
          task: cand.task,
          box,
          passed,
          score,
          gradeOutput,
          sporeEntryHash,
          warden: wardenCheck,
        };
      }),
    );

    const winners = results.filter((r) => r.passed).sort((a, b) => a.score.rank - b.score.rank);
    const digest = `sha256:${await sha256Hex(
      JSON.stringify({
        assayId,
        baseFiles: Object.keys(input.baseFiles).sort(),
        results: results.map((r) => ({ seat: r.seat, passed: r.passed, rank: r.score.rank })),
      }),
    )}`;
    this.ctx.storage.sql.exec(
      "UPDATE assays SET status = 'completed', digest = ? WHERE id = ?",
      digest,
      assayId,
    );
    this.emit(assayId, "assay.completed", {
      digest,
      passed: winners.length,
      total: results.length,
      winner: winners[0]?.seat ?? null,
    });
    return {
      assayId,
      sporeUrl: sporeBase,
      baseBox,
      digest,
      winner: winners[0]?.seat ?? null,
      passed: winners.length,
      total: results.length,
      results,
    };
  }

  private async handleMcp(request: Request): Promise<Response> {
    const rpc = (await request.json()) as {
      id?: string | number | null;
      method: string;
      params?: Record<string, unknown>;
    };
    const reply = (result: unknown) => json({ jsonrpc: "2.0", id: rpc.id ?? null, result });

    if (rpc.method === "initialize") {
      return reply({
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "assay-do", version: "0.1.0" },
      });
    }
    if (rpc.method === "tools/list") {
      return reply({
        tools: [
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
              },
              required: ["name", "model", "budgetUsd", "seats"],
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
            inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
          },
          {
            name: "assay_dispatch_spore",
            description: "Fork airgapped Spore Linux DOs, grade candidates, score traces, and seal digest.",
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
        ],
      });
    }
    if (rpc.method === "tools/call") {
      const name = String(rpc.params?.name ?? "");
      const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;
      let out: unknown;
      if (name === "assay_start") out = this.startAssay(args as unknown as StartAssayInput);
      else if (name === "assay_status") out = this.getAssayStatus(String(args.assayId ?? ""));
      else if (name === "assay_warden_check") {
        out = this.checkWarden(
          String(args.assayId ?? ""),
          String(args.seat ?? ""),
          String(args.tool ?? "bash"),
          String(args.text ?? ""),
        );
      } else if (name === "assay_lessons_match") {
        out = { lessons: matchLessonRows(this.allLessons(), String(args.query ?? "")) };
      } else if (name === "assay_dispatch_spore") {
        out = await this.dispatchSpore(String(args.assayId ?? ""), args as unknown as DispatchSporeInput);
      } else {
        return json(
          { jsonrpc: "2.0", id: rpc.id ?? null, error: { code: -32601, message: `Unknown tool: ${name}` } },
          400,
        );
      }
      return reply({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }] });
    }
    return json(
      { jsonrpc: "2.0", id: rpc.id ?? null, error: { code: -32601, message: "Method not found" } },
      400,
    );
  }

  override async fetch(request: Request): Promise<Response> {
    try {
      return await this.route(request);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 500);
    }
  }

  private async route(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
          "access-control-allow-headers": "content-type",
        },
      });
    }

    if (path === "/api/stream" && request.headers.get("upgrade") === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      if (!client || !server) return json({ error: "websocket init failed" }, 500);
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    if (path === "/mcp" && request.method === "POST") {
      return this.handleMcp(request);
    }

    if (path === "/api/assays" && request.method === "POST") {
      const body = (await request.json()) as StartAssayInput;
      return json(this.startAssay(body), 201);
    }

    const statusMatch = path.match(/^\/api\/assays\/([^/]+)$/);
    if (statusMatch?.[1] && request.method === "GET") {
      const status = this.getAssayStatus(decodeURIComponent(statusMatch[1]));
      return status ? json(status) : json({ error: "assay not found" }, 404);
    }

    const wardenMatch = path.match(/^\/api\/assays\/([^/]+)\/seats\/([^/]+)\/warden$/);
    if (wardenMatch?.[1] && wardenMatch?.[2] && request.method === "POST") {
      const body = (await request.json()) as { tool?: string; text: string };
      return json(
        this.checkWarden(
          decodeURIComponent(wardenMatch[1]),
          decodeURIComponent(wardenMatch[2]),
          body.tool ?? "bash",
          body.text,
        ),
      );
    }

    const sporeMatch = path.match(/^\/api\/assays\/([^/]+)\/dispatch-spore$/);
    if (sporeMatch?.[1] && request.method === "POST") {
      const body = (await request.json()) as DispatchSporeInput;
      return json(await this.dispatchSpore(decodeURIComponent(sporeMatch[1]), body));
    }

    if (path === "/api/lessons" && request.method === "GET") {
      return json({ lessons: this.allLessons() });
    }

    if (path === "/api/lessons/promote" && request.method === "POST") {
      const body = (await request.json()) as Parameters<AssayDO["promoteLesson"]>[0];
      return json(this.promoteLesson(body));
    }

    if (path === "/api/lessons/match" && request.method === "POST") {
      const body = (await request.json()) as { query: string; limit?: number };
      return json({ lessons: matchLessonRows(this.allLessons(), body.query, body.limit ?? 3) });
    }

    if (path === "/api/events" && request.method === "GET") {
      const since = Number(url.searchParams.get("since") ?? 0);
      const rows = this.ctx.storage.sql
        .exec(
          "SELECT seq, assay_id, kind, payload_json, ts FROM events WHERE seq > ? ORDER BY seq ASC LIMIT 100",
          since,
        )
        .toArray()
        .map((row) => ({
          seq: Number(row.seq),
          assayId: String(row.assay_id),
          kind: String(row.kind),
          payload: JSON.parse(String(row.payload_json)),
          ts: String(row.ts),
        }));
      return json({ events: rows });
    }

    return json({ error: "not found", path }, 404);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/health") {
      return json({
        service: "assay-do",
        ok: true,
        sporeUrl: env.SPORE_URL ?? "https://spore.customer0.dev",
        endpoints: [
          "POST /api/assays?board=<name>",
          "GET  /api/assays/:id?board=<name>",
          "POST /api/assays/:id/seats/:seat/warden?board=<name>",
          "POST /api/assays/:id/dispatch-spore?board=<name>",
          "GET  /api/lessons?board=<name>",
          "POST /api/lessons/promote?board=<name>",
          "POST /api/lessons/match?board=<name>",
          "GET  /api/events?board=<name>&since=0",
          "WS   /api/stream?board=<name>",
          "POST /mcp?board=<name>",
        ],
      });
    }
    const board = url.searchParams.get("board") || "default";
    const stub = env.ASSAY_DO.get(env.ASSAY_DO.idFromName(board));
    return stub.fetch(request);
  },
};
