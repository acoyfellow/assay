import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { git } from "../src/git.ts";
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

  test("pi extension resolves runner cli.ts through a symlinked extensions directory", async () => {
    const tmp = join(tmpdir(), `assay-ext-link-${Date.now().toString(36)}`);
    mkdirSync(tmp, { recursive: true });
    const link = join(tmp, "assay");
    symlinkSync(resolve(import.meta.dir, "../../pi-extension"), link);
    try {
      const mod = (await import(join(link, "index.ts"))) as { CLI_PATH: string };
      expect(existsSync(mod.CLI_PATH)).toBe(true);
      expect(mod.CLI_PATH.endsWith("/packages/runner/src/cli.ts")).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("patch with trailing blank context line preserves spacing for git apply", async () => {
    const repo = join(tmpdir(), `assay-patch-trailing-${Date.now().toString(36)}`);
    const workdir = join(tmpdir(), `assay-patch-work-${Date.now().toString(36)}`);
    mkdirSync(repo, { recursive: true });
    mkdirSync(workdir, { recursive: true });
    try {
      await git(repo, ["init", "-q", "-b", "main"]);
      await git(repo, ["-c", "user.name=test", "-c", "user.email=test@test", "config", "user.name", "test"]);
      await git(repo, ["-c", "user.email=test@test", "config", "user.email", "test@test"]);

      const file = join(repo, "test.txt");
      writeFileSync(file, "line1\nline2\nline3\n\n");
      await git(repo, ["add", "test.txt"]);
      await git(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "initial"]);

      const base = (await git(repo, ["rev-parse", "HEAD"])).out;

      writeFileSync(file, "line1\nMODIFIED\nline3\n\n");
      await git(repo, ["add", "test.txt"]);
      await git(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "modify"]);

      const head = (await git(repo, ["rev-parse", "HEAD"])).out;

      const patchFile = join(repo, "test.patch");
      const diffRes = await git(repo, ["diff", "--binary", `--output=${patchFile}`, `${base}..${head}`]);

      expect(diffRes.code).toBe(0);
      expect(existsSync(patchFile)).toBe(true);
      expect(readFileSync(patchFile, "utf8").trim().length).toBeGreaterThan(0);

      await git(workdir, ["clone", "-q", repo, "."]);
      await git(workdir, ["checkout", "-q", base]);
      const checkRes = await git(workdir, ["apply", "--check", patchFile]);
      expect(checkRes.code).toBe(0);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(workdir, { recursive: true, force: true });
    }
  });
});
