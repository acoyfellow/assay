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
  readonly ASSETS?: { fetch(request: Request): Promise<Response> };
  readonly SPORE_URL?: string;
  readonly ACCRETE_URL?: string;
  readonly ACCRETE_TOKEN?: string;
}

type LoopPhase = "armed" | "driving" | "gated" | "stopped";

type ArmLoopInput = {
  readonly id?: string;
  readonly northStar: string;
};

type AccreteRunInput = {
  readonly url?: string;
  readonly kind?: "cold" | "script" | "self";
  readonly token?: string;
  readonly workspace?: string;
  readonly seed?: Readonly<Record<string, string>>;
  readonly steps?: ReadonlyArray<Record<string, unknown>>;
};

type LockLoopInput = {
  readonly goal: string;
  readonly gate: string;
  readonly scope: ReadonlyArray<string>;
  readonly proof: string;
  readonly budgetUsd?: number;
  readonly heartbeatMs?: number;
  readonly maxTicks?: number;
  readonly imprintSha?: string;
  readonly accrete?: AccreteRunInput;
  readonly sporeDispatch?: DispatchSporeInput;
  readonly minPassed?: number;
};

type StartAssayInput = {
  readonly id?: string;
  readonly name: string;
  readonly model: string;
  readonly budgetUsd: number;
  readonly seats?: ReadonlyArray<{ readonly seat: string; readonly task: string }>;
  readonly attempts?: ReadonlyArray<{ readonly attempt: string; readonly task: string }>;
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
      CREATE TABLE IF NOT EXISTS loops (
        id TEXT PRIMARY KEY,
        phase TEXT NOT NULL DEFAULT 'armed',
        north_star TEXT NOT NULL,
        goal TEXT NOT NULL DEFAULT '',
        gate TEXT NOT NULL DEFAULT '',
        scope_json TEXT NOT NULL DEFAULT '[]',
        proof TEXT NOT NULL DEFAULT '',
        budget_micro_usd INTEGER NOT NULL DEFAULT 1000000,
        heartbeat_ms INTEGER NOT NULL DEFAULT 5000,
        ticks INTEGER NOT NULL DEFAULT 0,
        max_ticks INTEGER NOT NULL DEFAULT 10,
        imprint_sha TEXT NOT NULL DEFAULT '',
        config_json TEXT NOT NULL DEFAULT '{}',
        gate_passed INTEGER NOT NULL DEFAULT 0,
        chain_digest TEXT NOT NULL DEFAULT '',
        receipt_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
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
    const items =
      input.attempts?.map((entry) => ({ seat: entry.attempt, task: entry.task })) ?? input.seats ?? [];
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO assays (id, name, model, budget_micro_usd, spent_micro_usd, status, digest, created_at) VALUES (?, ?, ?, ?, 0, 'running', '', ?)",
      id,
      input.name,
      input.model,
      budgetMicro,
      now,
    );
    for (const seat of items) {
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO seats (assay_id, seat, task, status, passed, turns, spent_micro_usd, rank, score_json, spore_box, grade_output, updated_at) VALUES (?, ?, ?, 'queued', 0, 0, 0, 1000000000000000, '{}', '', '', ?)",
        id,
        seat.seat,
        seat.task,
        now,
      );
    }
    this.emit(id, "assay.started", { name: input.name, model: input.model, attempts: items.length });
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

  private async runAccrete(input: AccreteRunInput) {
    const base = trimSlash(input.url || this.env.ACCRETE_URL || "https://accrete.customer0.dev");
    const started = performance.now();
    let res: Response;
    let stdoutTo = "";
    if (input.steps && input.steps.length > 0) {
      const headers: Record<string, string> = { "content-type": "application/json" };
      const token = input.token || this.env.ACCRETE_TOKEN || "";
      if (token) headers.authorization = `Bearer ${token}`;
      const firstToolStep = input.steps.find((s) => s.op === "tool") as { stdoutTo?: string } | undefined;
      stdoutTo = typeof firstToolStep?.stdoutTo === "string" ? firstToolStep.stdoutTo : "";
      res = await fetch(`${base}/task`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          workspace: input.workspace || `assay-do-${Date.now().toString(36)}`,
          seed: input.seed ?? {},
          steps: input.steps,
        }),
      });
    } else {
      const path =
        input.kind === "script"
          ? "/api/script/run"
          : input.kind === "self"
            ? "/api/run/self"
            : "/api/run/cold";
      res = await fetch(`${base}${path}`, { method: "POST" });
    }
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = { ok: false, error: text.slice(0, 200) };
    }
    const logs = Array.isArray(body.logs) ? (body.logs as Array<Record<string, unknown>>) : [];
    const toolLog = logs.find((entry) => entry.op === "tool") ?? logs[0] ?? {};
    const containerSeconds = logs.reduce((sum, entry) => sum + Number(entry.containerSeconds ?? 0), 0);
    const files =
      typeof body.files === "object" && body.files !== null ? (body.files as Record<string, string>) : {};
    const diagnostics = stdoutTo ? String(files[stdoutTo] ?? "").trim() : "";
    const toolName = String(toolLog.tool ?? "unknown");
    const cleanDiagnostics = !(toolName.startsWith("tsc@") && diagnostics.length > 0);
    return {
      url: base,
      ok: res.ok && body.ok === true && cleanDiagnostics,
      placement: String(toolLog.placement ?? "unknown"),
      tool: toolName,
      hash: String(toolLog.hash ?? ""),
      containerSeconds,
      ms: Number(toolLog.ms ?? Math.round(performance.now() - started)),
      ...(stdoutTo ? { diagnostics } : {}),
    };
  }

  private getLoop(id: string) {
    const row = this.ctx.storage.sql.exec("SELECT * FROM loops WHERE id = ?", id).toArray()[0];
    if (!row) return null;
    return {
      id: String(row.id),
      phase: String(row.phase) as LoopPhase,
      northStar: String(row.north_star),
      contract: {
        goal: String(row.goal),
        gate: String(row.gate),
        scope: JSON.parse(String(row.scope_json)) as string[],
        proof: String(row.proof),
        budgetUsd: Number(row.budget_micro_usd) / 1_000_000,
        imprintSha: String(row.imprint_sha),
      },
      heartbeatMs: Number(row.heartbeat_ms),
      ticks: Number(row.ticks),
      maxTicks: Number(row.max_ticks),
      gatePassed: Number(row.gate_passed) === 1,
      chainDigest: String(row.chain_digest),
      receipt: JSON.parse(String(row.receipt_json)) as Record<string, unknown>,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private armLoop(input: ArmLoopInput) {
    const northStar = (input.northStar ?? "").trim();
    if (northStar.length < 4) throw new Error("northStar is required");
    const id = input.id?.trim() || `loop-${Date.now().toString(36)}`;
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO loops (id, phase, north_star, goal, gate, scope_json, proof, budget_micro_usd, heartbeat_ms, ticks, max_ticks, imprint_sha, config_json, gate_passed, chain_digest, receipt_json, created_at, updated_at) VALUES (?, 'armed', ?, '', '', '[]', '', 1000000, 5000, 0, 10, '', '{}', 0, '', '{}', ?, ?)",
      id,
      northStar,
      now,
      now,
    );
    this.emit(id, "loop.armed", { id, northStar });
    return this.getLoop(id);
  }

  private async lockLoop(id: string, input: LockLoopInput) {
    const existing = this.getLoop(id);
    if (!existing) throw new Error(`loop ${id} not found`);
    if (!input.goal?.trim() || !input.gate?.trim() || !input.proof?.trim() || !input.scope?.length) {
      throw new Error("lock requires goal, gate, scope[], and proof");
    }
    const now = new Date().toISOString();
    const heartbeatMs = Math.max(500, Math.min(300_000, Math.round(input.heartbeatMs ?? 5000)));
    const maxTicks = Math.max(1, Math.min(100, Math.round(input.maxTicks ?? 10)));
    const budgetMicro = Math.round(Number(input.budgetUsd ?? 1) * 1_000_000);
    const config = {
      ...(input.accrete ? { accrete: input.accrete } : {}),
      ...(input.sporeDispatch ? { sporeDispatch: input.sporeDispatch } : {}),
      minPassed: input.minPassed ?? 1,
    };
    this.ctx.storage.sql.exec(
      "UPDATE loops SET phase = 'driving', goal = ?, gate = ?, scope_json = ?, proof = ?, budget_micro_usd = ?, heartbeat_ms = ?, max_ticks = ?, imprint_sha = ?, config_json = ?, gate_passed = 0, updated_at = ? WHERE id = ?",
      input.goal.trim(),
      input.gate.trim(),
      JSON.stringify(input.scope),
      input.proof.trim(),
      budgetMicro,
      heartbeatMs,
      maxTicks,
      input.imprintSha ?? "",
      JSON.stringify(config),
      now,
      id,
    );
    if (input.sporeDispatch) {
      this.startAssay({
        id,
        name: id,
        model: "cloud-terraloop",
        budgetUsd: input.budgetUsd ?? 1,
        attempts: input.sporeDispatch.candidates.map((cand) => ({ attempt: cand.seat, task: cand.task })),
      });
    }
    await this.ctx.storage.setAlarm(Date.now() + heartbeatMs);
    this.emit(id, "loop.locked", { id, heartbeatMs, maxTicks, imprintSha: input.imprintSha ?? "" });
    return this.getLoop(id);
  }

  private async tickLoop(id: string, trigger: "alarm" | "manual") {
    const row = this.ctx.storage.sql.exec("SELECT * FROM loops WHERE id = ?", id).toArray()[0];
    if (!row) return null;
    const phase = String(row.phase) as LoopPhase;
    if (phase !== "driving") return this.getLoop(id);

    const ticks = Number(row.ticks) + 1;
    const maxTicks = Number(row.max_ticks);
    const heartbeatMs = Number(row.heartbeat_ms);
    const imprintSha = String(row.imprint_sha);
    const config = JSON.parse(String(row.config_json)) as {
      accrete?: AccreteRunInput;
      sporeDispatch?: DispatchSporeInput;
      minPassed?: number;
    };

    const accreteReceipt = config.accrete ? await this.runAccrete(config.accrete) : null;
    const sporeReceipt = config.sporeDispatch ? await this.dispatchSpore(id, config.sporeDispatch) : null;

    const accreteOk = accreteReceipt ? accreteReceipt.ok : true;
    const minPassed = config.minPassed ?? 1;
    const sporeOk = sporeReceipt ? sporeReceipt.passed >= minPassed : true;
    const gatePassed = accreteOk && sporeOk;

    const receipt = {
      trigger,
      tick: ticks,
      imprintSha,
      accrete: accreteReceipt,
      spore: sporeReceipt
        ? {
            winner: sporeReceipt.winner,
            passed: sporeReceipt.passed,
            total: sporeReceipt.total,
            digest: sporeReceipt.digest,
            attempts: sporeReceipt.results.map((r) => ({
              attempt: r.seat,
              box: r.box,
              passed: r.passed,
              rank: r.score.rank,
              sporeEntryHash: r.sporeEntryHash,
              wardenAction: r.warden.action,
            })),
          }
        : null,
      gatePassed,
    };

    const chainDigest = await sha256Hex(
      JSON.stringify({
        loopId: id,
        goal: String(row.goal),
        gate: String(row.gate),
        imprintSha,
        accreteHash: accreteReceipt?.hash ?? "",
        sporeDigest: sporeReceipt?.digest ?? "",
        gatePassed,
      }),
    );

    const nextPhase: LoopPhase = gatePassed ? "gated" : ticks >= maxTicks ? "stopped" : "driving";
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "UPDATE loops SET phase = ?, ticks = ?, gate_passed = ?, chain_digest = ?, receipt_json = ?, updated_at = ? WHERE id = ?",
      nextPhase,
      ticks,
      gatePassed ? 1 : 0,
      chainDigest,
      JSON.stringify(receipt),
      now,
      id,
    );
    this.emit(id, gatePassed ? "loop.gated" : "loop.tick", {
      id,
      trigger,
      tick: ticks,
      phase: nextPhase,
      gatePassed,
      chainDigest,
    });

    await this.syncAlarm(heartbeatMs);
    return this.getLoop(id);
  }

  private async stopLoop(id: string) {
    const existing = this.getLoop(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec("UPDATE loops SET phase = 'stopped', updated_at = ? WHERE id = ?", now, id);
    this.emit(id, "loop.stopped", { id });
    await this.syncAlarm();
    return this.getLoop(id);
  }

  private async syncAlarm(fallbackMs = 5000) {
    const driving = this.ctx.storage.sql
      .exec("SELECT heartbeat_ms FROM loops WHERE phase = 'driving' ORDER BY heartbeat_ms ASC LIMIT 1")
      .toArray();
    if (driving.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const nextMs = Math.max(500, Number(driving[0]?.heartbeat_ms ?? fallbackMs));
    await this.ctx.storage.setAlarm(Date.now() + nextMs);
  }

  override async alarm(): Promise<void> {
    const rows = this.ctx.storage.sql
      .exec("SELECT id FROM loops WHERE phase = 'driving' ORDER BY updated_at ASC")
      .toArray();
    for (const row of rows) {
      try {
        await this.tickLoop(String(row.id), "alarm");
      } catch (error) {
        this.emit(String(row.id), "loop.alarm_error", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await this.syncAlarm();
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
    if (rpc.method.startsWith("notifications/")) {
      return new Response(null, {
        status: 202,
        headers: { "access-control-allow-origin": "*" },
      });
    }
    if (rpc.method === "ping") {
      return reply({});
    }
    if (rpc.method === "resources/list") {
      return reply({ resources: [] });
    }
    if (rpc.method === "prompts/list") {
      return reply({ prompts: [] });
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
          {
            name: "terraloop_arm",
            description: "Arm a Cloud Terraloop inside AssayDO SQLite with a north star.",
            inputSchema: {
              type: "object",
              properties: { id: { type: "string" }, northStar: { type: "string" } },
              required: ["northStar"],
            },
          },
          {
            name: "terraloop_lock",
            description: "Lock goal, gate, scope, proof, and start the DO Alarm heartbeat.",
            inputSchema: {
              type: "object",
              properties: {
                loopId: { type: "string" },
                goal: { type: "string" },
                gate: { type: "string" },
                scope: { type: "array" },
                proof: { type: "string" },
                heartbeatMs: { type: "number" },
                maxTicks: { type: "number" },
                imprintSha: { type: "string" },
              },
              required: ["loopId", "goal", "gate", "scope", "proof"],
            },
          },
          {
            name: "terraloop_status",
            description: "Read the durable Cloud Terraloop phase, ticks, gate verdict, and chain digest.",
            inputSchema: {
              type: "object",
              properties: { loopId: { type: "string" } },
              required: ["loopId"],
            },
          },
          {
            name: "terraloop_tick",
            description: "Run one heartbeat tick now and check the binary stop gate.",
            inputSchema: {
              type: "object",
              properties: { loopId: { type: "string" } },
              required: ["loopId"],
            },
          },
          {
            name: "terraloop_stop",
            description: "Stop a Cloud Terraloop and delete its DO Alarm.",
            inputSchema: {
              type: "object",
              properties: { loopId: { type: "string" } },
              required: ["loopId"],
            },
          },
          {
            name: "accrete_run",
            description:
              "Run a compiled Accrete isolate tool (0 container-seconds) and return its hash receipt.",
            inputSchema: {
              type: "object",
              properties: {
                url: { type: "string" },
                kind: { type: "string" },
              },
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
          String(args.seat ?? args.attempt ?? ""),
          String(args.tool ?? "bash"),
          String(args.text ?? ""),
        );
      } else if (name === "assay_lessons_match") {
        out = { lessons: matchLessonRows(this.allLessons(), String(args.query ?? "")) };
      } else if (name === "assay_dispatch_spore") {
        out = await this.dispatchSpore(String(args.assayId ?? ""), args as unknown as DispatchSporeInput);
      } else if (name === "terraloop_arm") {
        out = this.armLoop(args as unknown as ArmLoopInput);
      } else if (name === "terraloop_lock") {
        out = await this.lockLoop(String(args.loopId ?? ""), args as unknown as LockLoopInput);
      } else if (name === "terraloop_status") {
        out = this.getLoop(String(args.loopId ?? ""));
      } else if (name === "terraloop_tick") {
        out = await this.tickLoop(String(args.loopId ?? ""), "manual");
      } else if (name === "terraloop_stop") {
        out = await this.stopLoop(String(args.loopId ?? ""));
      } else if (name === "accrete_run") {
        out = await this.runAccrete(args as unknown as AccreteRunInput);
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

    if (path === "/mcp") {
      if (request.method === "POST") return this.handleMcp(request);
      if (request.method === "GET" && !(request.headers.get("accept") ?? "").includes("text/event-stream")) {
        return json({
          name: "assay",
          version: "0.1.0",
          protocolVersion: "2025-03-26",
          transport: "streamable-http",
          endpoint: "/mcp",
          tools: [
            "assay_start",
            "assay_status",
            "assay_warden_check",
            "assay_lessons_match",
            "assay_dispatch_spore",
          ],
        });
      }
      return new Response(null, {
        status: 405,
        headers: {
          allow: "GET, POST, OPTIONS",
          "access-control-allow-origin": "*",
        },
      });
    }

    if (path === "/api/loops/arm" && request.method === "POST") {
      const body = (await request.json()) as ArmLoopInput;
      return json(this.armLoop(body), 201);
    }

    const loopLockMatch = path.match(/^\/api\/loops\/([^/]+)\/lock$/);
    if (loopLockMatch?.[1] && request.method === "POST") {
      const body = (await request.json()) as LockLoopInput;
      return json(await this.lockLoop(decodeURIComponent(loopLockMatch[1]), body));
    }

    const loopTickMatch = path.match(/^\/api\/loops\/([^/]+)\/tick$/);
    if (loopTickMatch?.[1] && request.method === "POST") {
      const ticked = await this.tickLoop(decodeURIComponent(loopTickMatch[1]), "manual");
      return ticked ? json(ticked) : json({ error: "loop not found" }, 404);
    }

    const loopStopMatch = path.match(/^\/api\/loops\/([^/]+)\/stop$/);
    if (loopStopMatch?.[1] && request.method === "POST") {
      const stopped = await this.stopLoop(decodeURIComponent(loopStopMatch[1]));
      return stopped ? json(stopped) : json({ error: "loop not found" }, 404);
    }

    const loopGetMatch = path.match(/^\/api\/loops\/([^/]+)$/);
    if (loopGetMatch?.[1] && request.method === "GET") {
      const loop = this.getLoop(decodeURIComponent(loopGetMatch[1]));
      return loop ? json(loop) : json({ error: "loop not found" }, 404);
    }

    if (path === "/api/accrete/run" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as AccreteRunInput;
      return json(await this.runAccrete(body));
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
    if (url.pathname === "/health") {
      return json({
        service: "assay",
        ok: true,
        sporeUrl: env.SPORE_URL ?? "https://spore.customer0.dev",
        accreteUrl: env.ACCRETE_URL ?? "https://accrete.customer0.dev",
        endpoints: [
          "POST /api/loops/arm?board=<name>",
          "POST /api/loops/:id/lock?board=<name>",
          "GET  /api/loops/:id?board=<name>",
          "POST /api/loops/:id/tick?board=<name>",
          "POST /api/loops/:id/stop?board=<name>",
          "POST /api/accrete/run?board=<name>",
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
    if (url.pathname.startsWith("/api/") || url.pathname === "/mcp") {
      const board = url.searchParams.get("board") || "default";
      const stub = env.ASSAY_DO.get(env.ASSAY_DO.idFromName(board));
      return stub.fetch(request);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return json({ service: "assay", ok: true });
  },
};
