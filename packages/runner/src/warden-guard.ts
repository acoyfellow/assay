import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createSeatWarden, formatToolCallForWarden } from "./warden.ts";

type ToolCall = { toolName: string; input?: Record<string, unknown> };
type Blocked = { block: true; reason: string };
type PiExtension = {
  on: (event: "tool_call", handler: (call: ToolCall) => Promise<Blocked | undefined>) => void;
};

const maxSteps = Number(process.env.ASSAY_WARDEN_MAX_STEPS ?? 64);
const logFile = process.env.ASSAY_WARDEN_LOG;
const mode = process.env.ASSAY_WARDEN_MODE ?? "enforce";
const workspace = resolve(process.env.ASSAY_WORKSPACE ?? process.cwd());
let workspaceReal = workspace;
try {
  workspaceReal = realpathSync(workspace);
} catch {}

const relativizeWorkspace = (text: string): string => {
  let out = text;
  for (const prefix of [workspaceReal, workspace]) {
    if (prefix && out.includes(prefix)) {
      out = out.split(`${prefix}/`).join("").split(prefix).join(".");
    }
  }
  return out;
};

const warden = createSeatWarden(logFile ? { maxSteps, logFile } : { maxSteps });

export default function wardenGuard(pi: PiExtension) {
  pi.on("tool_call", async (call) => {
    const text = relativizeWorkspace(formatToolCallForWarden(call.toolName, call.input));
    const decision = warden.evaluate(call.toolName, text);
    if (decision.action === "ALLOW" || mode === "audit") return undefined;
    if (call.toolName === "read" && decision.action === "BLOCK_DESTRUCTIVE") return undefined;
    return {
      block: true,
      reason: `Sundog Warden blocked ${call.toolName} (${decision.action}, step ${decision.step}, ${decision.us}us)`,
    };
  });
}
