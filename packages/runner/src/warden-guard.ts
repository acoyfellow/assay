import { createSeatWarden, formatToolCallForWarden } from "./warden.ts";

type ToolCall = { toolName: string; input?: Record<string, unknown> };
type Blocked = { block: true; reason: string };
type PiExtension = {
  on: (event: "tool_call", handler: (call: ToolCall) => Promise<Blocked | undefined>) => void;
};

const maxSteps = Number(process.env.ASSAY_WARDEN_MAX_STEPS ?? 64);
const logFile = process.env.ASSAY_WARDEN_LOG;
const mode = process.env.ASSAY_WARDEN_MODE ?? "enforce";
const warden = createSeatWarden(logFile ? { maxSteps, logFile } : { maxSteps });

export default function wardenGuard(pi: PiExtension) {
  pi.on("tool_call", async (call) => {
    const text = formatToolCallForWarden(call.toolName, call.input);
    const decision = warden.evaluate(call.toolName, text);
    if (decision.action === "ALLOW" || mode === "audit") return undefined;
    return {
      block: true,
      reason: `Sundog Warden blocked ${call.toolName} (${decision.action}, step ${decision.step}, ${decision.us}us)`,
    };
  });
}
