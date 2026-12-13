import { appendFileSync } from "node:fs";

export type Upstream = {
  readonly baseUrl: string;
  readonly headers: () => Promise<Record<string, string>>;
};

export type RelayLimits = {
  readonly models: ReadonlyArray<string>;
  readonly maxTokens: number;
  readonly budgetUsd: number;
  readonly usdPerMillion: { readonly input: number; readonly output: number };
};

export type RelayCall = {
  readonly seat: string;
  readonly model: string;
  readonly status: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly usd: number;
  readonly refused: string;
  readonly at: string;
};

export type Relay = {
  readonly url: string;
  readonly seatKey: (seat: string) => string;
  readonly abortSeat: (seat: string, reason: string) => number;
  readonly isAborted: (seat: string) => boolean;
  readonly spentUsd: () => number;
  readonly calls: () => ReadonlyArray<RelayCall>;
  readonly stop: () => void;
};

const randomKey = () => `assay-seat-${crypto.randomUUID()}`;

type Usage = { input: number; cacheRead: number; cacheWrite: number; output: number };

const emptyUsage = (): Usage => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });

const addUsage = (total: Usage, raw: Record<string, number> | undefined) => {
  if (!raw) return;
  total.input = Math.max(total.input, raw.input_tokens ?? 0);
  total.cacheRead = Math.max(total.cacheRead, raw.cache_read_input_tokens ?? 0);
  total.cacheWrite = Math.max(total.cacheWrite, raw.cache_creation_input_tokens ?? 0);
  total.output = Math.max(total.output, raw.output_tokens ?? 0);
  const googlePrompt = raw.promptTokenCount ?? 0;
  const googleCache = raw.cachedContentTokenCount ?? 0;
  const googleOut = (raw.candidatesTokenCount ?? 0) + (raw.thoughtsTokenCount ?? 0);
  if (googlePrompt > 0 || googleOut > 0) {
    total.input = Math.max(total.input, Math.max(0, googlePrompt - googleCache));
    total.cacheRead = Math.max(total.cacheRead, googleCache);
    total.output = Math.max(total.output, googleOut);
  }
};

const usageOf = (text: string): Usage => {
  const total = emptyUsage();
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    try {
      const event = JSON.parse(line.slice(5).trim());
      addUsage(total, event.message?.usage ?? event.usage ?? event.usageMetadata);
    } catch {}
  }
  if (total.input + total.output + total.cacheRead === 0) {
    try {
      const parsed = JSON.parse(text);
      addUsage(total, parsed.usage ?? parsed.usageMetadata);
    } catch {}
  }
  return total;
};

const googleRoute = (pathname: string): { model: string; action: string } | null => {
  const match = pathname.match(/models\/([^/:]+):(streamGenerateContent|generateContent)$/);
  if (!match?.[1] || !match[2]) return null;
  return { model: match[1], action: match[2] };
};

const refuse = (status: number, message: string) =>
  Response.json({ type: "error", error: { type: "assay_relay", message } }, { status });

export const startRelay = (upstream: Upstream, limits: RelayLimits, logFile: string): Relay => {
  const keys = new Map<string, string>();
  const abortedSeats = new Map<string, string>();
  const inflightBySeat = new Map<string, Set<AbortController>>();
  const calls: RelayCall[] = [];
  let spent = 0;
  let pendingWorstCase = 0;

  const record = (call: RelayCall) => {
    calls.push(call);
    appendFileSync(logFile, `${JSON.stringify(call)}\n`);
  };

  const price = limits.usdPerMillion;
  const costOf = (usage: Usage) =>
    (usage.input * price.input +
      usage.cacheRead * (price.input / 10) +
      usage.cacheWrite * (price.input * 1.25) +
      usage.output * price.output) /
    1_000_000;

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      const key =
        request.headers.get("x-api-key") ??
        request.headers.get("x-goog-api-key") ??
        request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
        url.searchParams.get("key") ??
        "";
      const seat = keys.get(key);
      const base = {
        seat: seat ?? "unknown",
        model: "",
        status: 0,
        inputTokens: 0,
        outputTokens: 0,
        usd: 0,
        at: new Date().toISOString(),
      };
      if (!seat) {
        record({ ...base, status: 401, refused: "unknown seat key" });
        return refuse(401, "unknown seat key");
      }
      const abortReason = abortedSeats.get(seat);
      if (abortReason) {
        record({ ...base, status: 409, refused: `aborted: ${abortReason}` });
        return refuse(409, `seat ${seat} aborted: ${abortReason}`);
      }
      const google = request.method === "POST" ? googleRoute(url.pathname) : null;
      const anthropic = request.method === "POST" && url.pathname.endsWith("/v1/messages");
      if (!anthropic && !google) {
        record({ ...base, status: 403, refused: `path ${url.pathname}` });
        return refuse(403, "only POST /v1/messages and Google generateContent paths are relayed");
      }
      const body = (await request.json().catch(() => null)) as {
        model?: string;
        max_tokens?: number;
        generationConfig?: { maxOutputTokens?: number };
      } | null;
      const model = google ? google.model : (body?.model ?? "");
      if (!body || !model || !limits.models.includes(model)) {
        record({ ...base, model, status: 403, refused: "model not on the card" });
        return refuse(403, `model ${model} is not on the contract card (${limits.models.join(", ")})`);
      }
      const requestedMax = google ? body.generationConfig?.maxOutputTokens : body.max_tokens;
      const maxTokens = Math.min(requestedMax ?? limits.maxTokens, limits.maxTokens);
      const worstCase = costOf({ ...emptyUsage(), output: maxTokens });
      if (spent + pendingWorstCase + worstCase > limits.budgetUsd) {
        record({ ...base, model, status: 402, refused: "budget spent" });
        return refuse(402, `the assay budget of $${limits.budgetUsd} is spent`);
      }
      pendingWorstCase += worstCase;
      const upstreamBase = upstream.baseUrl.replace(/\/+$/, "");
      const headers = new Headers({
        "content-type": "application/json",
        ...(await upstream.headers()),
      });
      let targetUrl = `${upstreamBase}/v1/messages`;
      let payload: Record<string, unknown> = { ...body, max_tokens: maxTokens };
      if (google) {
        const search = new URLSearchParams(url.search);
        search.delete("key");
        const query = search.toString();
        targetUrl = `${upstreamBase}/models/${google.model}:${google.action}${query ? `?${query}` : ""}`;
        payload = {
          ...body,
          generationConfig: { ...(body.generationConfig ?? {}), maxOutputTokens: maxTokens },
        };
      } else {
        headers.set("anthropic-version", request.headers.get("anthropic-version") ?? "2023-06-01");
        const beta = request.headers.get("anthropic-beta");
        if (beta) headers.set("anthropic-beta", beta);
      }
      const controller = new AbortController();
      const seatInflight = inflightBySeat.get(seat) ?? new Set<AbortController>();
      seatInflight.add(controller);
      inflightBySeat.set(seat, seatInflight);
      const response = await fetch(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      })
        .catch((error: Error) => {
          const reason = abortedSeats.get(seat);
          if (reason) return refuse(409, `seat ${seat} aborted mid-flight: ${reason}`);
          return refuse(502, `upstream: ${error.message}`);
        })
        .finally(() => {
          seatInflight.delete(controller);
        });
      if (!response.body) {
        pendingWorstCase -= worstCase;
        record({ ...base, model, status: response.status, refused: abortedSeats.get(seat) ?? "" });
        return response;
      }
      const [toAgent, toMeter] = response.body.tee();
      new Response(toMeter).text().then((text) => {
        const usage = usageOf(text);
        const usd = costOf(usage);
        pendingWorstCase -= worstCase;
        spent += usd;
        record({
          ...base,
          model,
          status: response.status,
          inputTokens: usage.input + usage.cacheRead + usage.cacheWrite,
          outputTokens: usage.output,
          usd,
          refused: "",
        });
      });
      return new Response(toAgent, {
        status: response.status,
        headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
      });
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    seatKey: (seat) => {
      const key = randomKey();
      keys.set(key, seat);
      return key;
    },
    abortSeat: (seat, reason) => {
      abortedSeats.set(seat, reason);
      const active = inflightBySeat.get(seat);
      if (!active) return 0;
      let count = 0;
      for (const ctrl of active) {
        ctrl.abort(reason);
        count += 1;
      }
      active.clear();
      return count;
    },
    isAborted: (seat) => abortedSeats.has(seat),
    spentUsd: () => spent,
    calls: () => [...calls],
    stop: () => server.stop(true),
  };
};

export const upstreamFromEnv = (): Upstream | null => {
  const baseUrl = process.env.ASSAY_UPSTREAM_URL;
  if (!baseUrl) return null;
  const header = process.env.ASSAY_UPSTREAM_HEADER ?? "x-api-key";
  const tokenCommand = process.env.ASSAY_UPSTREAM_TOKEN_COMMAND;
  const tokenEnv = process.env.ASSAY_UPSTREAM_TOKEN_ENV;
  const extra = Object.fromEntries(
    (process.env.ASSAY_UPSTREAM_EXTRA_HEADERS ?? "")
      .split(",")
      .filter(Boolean)
      .map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]),
  );
  let cached: { token: string; at: number } | null = null;
  const token = async () => {
    if (tokenEnv && process.env[tokenEnv]) return process.env[tokenEnv] ?? "";
    if (!tokenCommand) return "";
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.token;
    const out = (
      await new Response(Bun.spawn(["sh", "-c", tokenCommand], { stdout: "pipe" }).stdout).text()
    ).trim();
    cached = { token: out, at: Date.now() };
    return out;
  };
  return {
    baseUrl,
    headers: async () => {
      const value = await token();
      const prefix = header.toLowerCase() === "authorization" ? "Bearer " : "";
      return value ? { ...extra, [header]: `${prefix}${value}` } : extra;
    },
  };
};
