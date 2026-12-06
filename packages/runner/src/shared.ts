import { existsSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

export const trimSlash = (url: string): string => url.replace(/\/+$/, "");

export const linkWorkspaceDeps = (depsRoot: string, into: string): void => {
  const depsDir = join(depsRoot, "node_modules");
  if (!existsSync(depsDir)) return;
  rmSync(join(into, "node_modules"), { recursive: true, force: true });
  symlinkSync(depsDir, join(into, "node_modules"));
  for (const container of ["packages", "apps"]) {
    const srcContainer = join(depsRoot, container);
    if (!existsSync(srcContainer)) continue;
    for (const pkg of readdirSync(srcContainer)) {
      const srcNm = join(srcContainer, pkg, "node_modules");
      const dstPkg = join(into, container, pkg);
      if (existsSync(srcNm) && existsSync(dstPkg)) {
        rmSync(join(dstPkg, "node_modules"), { recursive: true, force: true });
        symlinkSync(srcNm, join(dstPkg, "node_modules"));
      }
    }
  }
};

export type RunnerToolCallEvent = {
  toolName: string;
  input?: Record<string, unknown>;
};

export type RunnerBlockedResult = {
  block: true;
  reason: string;
};

export type RunnerPiExtension = {
  on: (
    event: "tool_call" | "tool_result",
    handler: (call: RunnerToolCallEvent) => Promise<RunnerBlockedResult | undefined>,
  ) => void;
  registerTool?: (tool: Record<string, unknown>) => void;
};
