import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type ExtensionContext = {
  cwd: string;
  ui: {
    notify: (message: string, level?: "info" | "warning" | "error") => void;
    setStatus?: (id: string, text: string | undefined) => void;
  };
};

type ExtensionAPI = {
  registerCommand: (
    name: string,
    def: { description: string; handler: (args: string, ctx: ExtensionContext) => Promise<void> },
  ) => void;
  registerTool: (def: {
    name: string;
    label: string;
    description: string;
    parameters: Record<string, unknown>;
    execute: (
      id: string,
      params: Record<string, unknown>,
      signal: AbortSignal | undefined,
      onUpdate: unknown,
      ctx: ExtensionContext,
    ) => Promise<{ content: Array<{ type: "text"; text: string }>; details?: Record<string, unknown> }>;
  }) => void;
};

const HERE = dirname(realpathSync(fileURLToPath(import.meta.url)));
export const CLI_PATH = resolve(HERE, "../runner/src/cli.ts");

const splitArgs = (raw: string): string[] => {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
};

const execAssay = (
  cwd: string,
  cliArgs: ReadonlyArray<string>,
  signal?: AbortSignal,
): Promise<{ code: number; output: string }> =>
  new Promise((resolvePromise) => {
    const child = spawn("bun", [CLI_PATH, ...cliArgs], {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    const onAbort = () => child.kill("SIGTERM");
    signal?.addEventListener("abort", onAbort, { once: true });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      resolvePromise({ code: code ?? 1, output: output.trim() });
    });
  });

export default function assayExtension(pi: ExtensionAPI) {
  pi.registerCommand("assay", {
    description:
      'Run guarded parallel attempts in a git repo and land a verified branch: /assay "fix X" [--cwd path]',
    handler: async (rawArgs, ctx) => {
      const tokens = splitArgs(rawArgs.trim());
      if (tokens.length === 0) {
        ctx.ui.notify(
          'Usage: /assay "fix the bug" [--cwd path] [--n 2] [--budget 0.50] [--test "bun test"]',
          "warning",
        );
        return;
      }
      const cwdFlagIdx = tokens.findIndex((t) => t === "--cwd" || t === "-C");
      const targetCwd = cwdFlagIdx >= 0 && tokens[cwdFlagIdx + 1] ? resolve(ctx.cwd, tokens[cwdFlagIdx + 1]!) : ctx.cwd;
      ctx.ui.setStatus?.("assay", "assay: running...");
      ctx.ui.notify(`assay: starting in ${targetCwd}`, "info");
      try {
        const res = await execAssay(targetCwd, tokens);
        const tail = res.output.split("\n").slice(-30).join("\n");
        ctx.ui.notify(
          tail || (res.code === 0 ? "assay: done" : "assay: failed"),
          res.code === 0 ? "info" : "error",
        );
      } finally {
        ctx.ui.setStatus?.("assay", undefined);
      }
    },
  });

  pi.registerTool({
    name: "assay_do",
    label: "Assay",
    description:
      "Delegate a coding task to 2+ isolated, Sundog-Warden-guarded parallel attempts in a git repo with Imprint priming and automatic test verification. Lands the winning fix onto a clean local branch assay/<slug> without touching the current working tree.",
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "What to fix or build in the repository." },
        cwd: { type: "string", description: "Target repository path (defaults to current working directory)." },
        attempts: { type: "number", description: "Parallel attempts (default 2, max 6)." },
        budgetUsd: { type: "number", description: "Hard USD spend cap (default 0.50)." },
        test: { type: "string", description: "Override auto-detected test command." },
        scope: {
          type: "array",
          items: { type: "string" },
          description: "Optional writable path allowlist (relative to repo root).",
        },
        branch: { type: "string", description: "Optional target git branch name (default assay/<slug>)." },
      },
      required: ["prompt"],
    },
    execute: async (_id, params, signal, _onUpdate, ctx) => {
      const prompt = String(params.prompt ?? "").trim();
      const targetCwd =
        typeof params.cwd === "string" && params.cwd.trim() ? resolve(ctx.cwd, params.cwd.trim()) : ctx.cwd;
      const cliArgs: string[] = [prompt, "--cwd", targetCwd];
      if (typeof params.attempts === "number") cliArgs.push("--n", String(params.attempts));
      if (typeof params.budgetUsd === "number") cliArgs.push("--budget", String(params.budgetUsd));
      if (typeof params.test === "string" && params.test.trim()) cliArgs.push("--test", params.test.trim());
      if (Array.isArray(params.scope) && params.scope.length > 0) {
        cliArgs.push("--scope", params.scope.map(String).join(","));
      }
      if (typeof params.branch === "string" && params.branch.trim()) {
        cliArgs.push("--branch", params.branch.trim());
      }

      ctx.ui.setStatus?.("assay", "assay: running...");
      try {
        const res = await execAssay(targetCwd, cliArgs, signal);
        return {
          content: [{ type: "text", text: res.output || `assay exited ${res.code}` }],
          details: { exitCode: res.code, cwd: targetCwd },
        };
      } finally {
        ctx.ui.setStatus?.("assay", undefined);
      }
    },
  });
}
