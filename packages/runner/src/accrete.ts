export type AccreteStep =
  | { readonly op: "read"; readonly path: string }
  | { readonly op: "write"; readonly path: string; readonly content: string }
  | { readonly op: "edit"; readonly path: string; readonly find: string; readonly replace: string }
  | {
      readonly op: "tool";
      readonly name: string;
      readonly args: ReadonlyArray<string>;
      readonly inputs: ReadonlyArray<string>;
      readonly stdoutTo?: string;
    };

export type AccreteToolEntry = {
  readonly name: string;
  readonly version: string;
  readonly hash: string;
  readonly kind: string;
};

export type AccreteLogEntry = {
  readonly op: string;
  readonly placement?: string;
  readonly tool?: string;
  readonly hash?: string;
  readonly containerSeconds?: number;
  readonly ms?: number;
  readonly ok?: boolean;
};

export type AccreteRunReceipt = {
  readonly url: string;
  readonly ok: boolean;
  readonly placement: string;
  readonly tool: string;
  readonly hash: string;
  readonly containerSeconds: number;
  readonly ms: number;
  readonly files: Readonly<Record<string, string>>;
  readonly logs: ReadonlyArray<AccreteLogEntry>;
};

const trimSlash = (url: string) => url.replace(/\/+$/, "");

const parseReceipt = (url: string, body: Record<string, unknown>, fallbackMs: number): AccreteRunReceipt => {
  const logs = Array.isArray(body.logs) ? (body.logs as AccreteLogEntry[]) : [];
  const firstTool = logs.find((entry) => entry.op === "tool") ?? logs[0];
  const containerSeconds = logs.reduce((sum, entry) => sum + Number(entry.containerSeconds ?? 0), 0);
  const ms = Number(firstTool?.ms ?? fallbackMs);
  const files =
    typeof body.files === "object" && body.files !== null ? (body.files as Record<string, string>) : {};
  return {
    url: trimSlash(url),
    ok: body.ok === true,
    placement: String(firstTool?.placement ?? "unknown"),
    tool: String(firstTool?.tool ?? "unknown"),
    hash: String(firstTool?.hash ?? ""),
    containerSeconds,
    ms,
    files,
    logs,
  };
};

export const listAccreteTools = async (
  url: string,
  fetchFn: typeof fetch = fetch,
): Promise<ReadonlyArray<AccreteToolEntry>> => {
  const res = await fetchFn(`${trimSlash(url)}/api/tools`);
  if (!res.ok) throw new Error(`accrete /api/tools ${res.status}`);
  const rows = (await res.json()) as unknown;
  return Array.isArray(rows) ? (rows as AccreteToolEntry[]) : [];
};

export const runAccreteTask = async (
  options: {
    readonly url: string;
    readonly token?: string;
    readonly workspace: string;
    readonly seed: Readonly<Record<string, string>>;
    readonly steps: ReadonlyArray<AccreteStep>;
    readonly timeoutMs?: number;
  },
  fetchFn: typeof fetch = fetch,
): Promise<AccreteRunReceipt> => {
  const started = performance.now();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const res = await fetchFn(`${trimSlash(options.url)}/task`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      workspace: options.workspace,
      seed: options.seed,
      steps: options.steps,
    }),
    ...(options.timeoutMs ? { signal: AbortSignal.timeout(options.timeoutMs) } : {}),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`accrete /task ${res.status}: ${detail.slice(0, 200)}`);
  }
  const body = (await res.json()) as Record<string, unknown>;
  return parseReceipt(options.url, body, Math.round(performance.now() - started));
};

export const runAccreteDemo = async (
  url: string,
  kind: "cold" | "script" | "self" = "cold",
  fetchFn: typeof fetch = fetch,
): Promise<AccreteRunReceipt> => {
  const path = kind === "script" ? "/api/script/run" : kind === "self" ? "/api/run/self" : "/api/run/cold";
  const started = performance.now();
  const res = await fetchFn(`${trimSlash(url)}${path}`, { method: "POST" });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`accrete ${path} ${res.status}: ${detail.slice(0, 200)}`);
  }
  const body = (await res.json()) as Record<string, unknown>;
  return parseReceipt(url, body, Math.round(performance.now() - started));
};
