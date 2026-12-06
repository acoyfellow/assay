import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

type RegistryPath = {
  id: string;
  core: boolean;
  owners: string[];
  e2eTest: string;
  unitTests: string[];
  fuzzTests: string[];
};

type Registry = {
  protectedGuards: string[];
  paths: RegistryPath[];
};

const ROOT = resolve(import.meta.dir, "..");
const registry = JSON.parse(readFileSync(join(ROOT, "golden", "registry.json"), "utf8")) as Registry;

export const routeAffectedPaths = (changedFiles: ReadonlyArray<string>) => {
  const clean = changedFiles.map((f) => f.trim()).filter(Boolean);
  const guardSet = new Set(registry.protectedGuards);
  const touchesGuard = clean.some((f) => guardSet.has(f));
  const matched = registry.paths.filter((p) =>
    p.owners.some((owner) => clean.includes(owner)) ||
    [p.e2eTest, ...p.unitTests, ...p.fuzzTests].some((t) => clean.includes(t)),
  );
  const touchesCore = touchesGuard || matched.some((p) => p.core);
  const tests = new Set<string>();
  const targetPaths = touchesCore ? registry.paths : matched;
  for (const path of targetPaths) {
    for (const t of [path.e2eTest, ...path.unitTests, ...path.fuzzTests]) tests.add(t);
  }
  return {
    mode: touchesCore ? "full" : matched.length > 0 ? "targeted" : "fast-noop",
    touchesCore,
    touchesGuard,
    matchedPaths: matched.map((p) => p.id),
    tests: [...tests],
  };
};

const changedFromGit = async (): Promise<string[]> => {
  const res = Bun.spawn(["git", "diff", "--name-only", "HEAD"], { cwd: ROOT, stdout: "pipe" });
  const text = await new Response(res.stdout).text();
  return text.split("\n").map((s) => s.trim()).filter(Boolean);
};

const main = async () => {
  if (process.argv.includes("--self-test")) {
    const unrelated = routeAffectedPaths(["README.md"]);
    if (unrelated.mode !== "fast-noop" || unrelated.tests.length !== 0) {
      throw new Error(`expected fast-noop for README.md, got ${JSON.stringify(unrelated)}`);
    }
    const targeted = routeAffectedPaths(["packages/pi-extension/index.ts"]);
    if (targeted.mode !== "targeted" || !targeted.matchedPaths.includes("pi-extension")) {
      throw new Error(`expected targeted pi-extension, got ${JSON.stringify(targeted)}`);
    }
    const core = routeAffectedPaths(["packages/runner/src/run.ts"]);
    if (core.mode !== "full" || core.matchedPaths.length === 0) {
      throw new Error(`expected full run for core file, got ${JSON.stringify(core)}`);
    }
    const guard = routeAffectedPaths(["scripts/guard-laws.ts"]);
    if (guard.mode !== "full" || !guard.touchesGuard) {
      throw new Error(`expected full run for protected guard, got ${JSON.stringify(guard)}`);
    }
    console.log(
      `AFFECTED ROUTER PASS  unrelated=${unrelated.mode} · pi-extension=${targeted.mode}(${targeted.tests.length} tests) · core=${core.mode}(${core.tests.length} tests) · guard=${guard.mode}`,
    );
    return;
  }

  const filesArgIdx = process.argv.indexOf("--files");
  const files =
    filesArgIdx >= 0 && process.argv[filesArgIdx + 1]
      ? (process.argv[filesArgIdx + 1] ?? "").split(",")
      : await changedFromGit();

  const plan = routeAffectedPaths(files);
  console.log(JSON.stringify(plan, null, 2));
  if (process.argv.includes("--run") && plan.tests.length > 0) {
    const bunTests = plan.tests.filter((t) => t.endsWith(".test.ts") && !t.startsWith("packages/domain/"));
    if (bunTests.length > 0) {
      const child = Bun.spawn(["bun", "test", ...bunTests], { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] });
      const code = await child.exited;
      if (code !== 0) process.exit(code);
    }
  }
};

main();
