import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureRelayEnv, inferRepo, slugifyPrompt } from "../src/quick.ts";
import { inScope } from "../src/scope-guard.ts";

describe("zero-config daily driver (assay quick mode)", () => {
  test("slugifyPrompt builds safe short git branch slugs", () => {
    expect(slugifyPrompt("Fix the flaky retry backoff!!")).toBe("fix-the-flaky-retry-backoff");
    expect(slugifyPrompt("   ")).toBe("task");
  });

  test("inScope allows wildcard '*' and '.' while preserving exact and directory rules", () => {
    expect(inScope("src/foo.ts", ["*"])).toBe(true);
    expect(inScope("src/foo.ts", ["."])).toBe(true);
    expect(inScope("src/foo.ts", ["src/"])).toBe(true);
    expect(inScope("other/foo.ts", ["src/"])).toBe(false);
  });

  test("inferRepo detects package.json test script, standalone worker, and standalone tsconfig", async () => {
    const dir = join(tmpdir(), `assay-infer-${Date.now().toString(36)}`);
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "demo", scripts: { test: "node --test" } }),
      );
      writeFileSync(join(dir, "worker.js"), "export default { fetch: () => new Response('ok') };\n");
      writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { noEmit: true } }));

      const info = await inferRepo(dir);
      expect(info.testCommand).toBe("npm test");
      expect(info.hasStandaloneWorker).toBe(true);
      expect(info.hasStandaloneTsconfig).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ensureRelayEnv respects existing ASSAY_UPSTREAM_URL and ANTHROPIC_API_KEY", () => {
    const env1: NodeJS.ProcessEnv = { ASSAY_UPSTREAM_URL: "https://example.test" };
    expect(ensureRelayEnv(env1).source).toBe("env");
  });
});
