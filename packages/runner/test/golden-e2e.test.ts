import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { addWorktree, commitSeat, git, seedRepo } from "../src/git.ts";
import { prepareBaseImprint } from "../src/imprint.ts";
import { inferRepo } from "../src/quick.ts";
import { linkWorkspaceDeps, trimSlash } from "../src/shared.ts";
import { createSeatWarden } from "../src/warden.ts";

describe("golden-path E2E verification", () => {
  test("quick-cli + fleet-run: seedRepo, workspace deps, Imprint budget, commitSeat, and Warden cold boot all pass", async () => {
    const tmp = join(tmpdir(), `assay-golden-e2e-${Date.now().toString(36)}`);
    const src = join(tmp, "repo");
    const bare = join(tmp, "bare");
    const wt = join(tmp, "wt");
    mkdirSync(join(src, "packages", "sub"), { recursive: true });
    mkdirSync(join(src, "node_modules", "fake-dep"), { recursive: true });
    mkdirSync(join(src, "packages", "sub", "node_modules", "sub-dep"), { recursive: true });
    writeFileSync(join(src, ".gitignore"), "node_modules\n");
    writeFileSync(
      join(src, "package.json"),
      JSON.stringify({ name: "golden", scripts: { test: "bun test" } }),
    );
    writeFileSync(join(src, "index.js"), "export const answer = () => 42;\n");
    writeFileSync(join(src, "packages", "sub", "mod.js"), "export const sub = () => 1;\n");

    try {
      await git(src, ["init", "-q", "-b", "main"]);
      await git(src, ["add", "-A"]);
      await git(src, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "init"]);

      const inferred = await inferRepo(src);
      expect(inferred.isGit).toBe(true);
      expect(inferred.hasNodeModules).toBe(true);

      const base = await seedRepo(src, bare);
      const imp = await prepareBaseImprint(bare, base, src, []);
      const prompt = await imp.promptForSeat(["*"], { maxMapBytes: 4096, maxSliceBytes: 8192 });
      expect(Buffer.byteLength(prompt, "utf8")).toBeLessThanOrEqual(6144);

      await addWorktree(bare, wt, base, "seat/e2e");
      linkWorkspaceDeps(src, wt);
      expect(existsSync(join(wt, "node_modules", "fake-dep"))).toBe(true);
      expect(existsSync(join(wt, "packages", "sub", "node_modules", "sub-dep"))).toBe(true);

      writeFileSync(join(wt, "index.js"), "export const answer = () => 43;\n");
      const committed = await commitSeat(wt, "e2e");
      expect(committed.changed).toBe(true);

      const t0 = performance.now();
      const w = createSeatWarden({ maxSteps: 64 });
      expect(w.evaluate("bash", "bun test").action).toBe("ALLOW");
      expect(performance.now() - t0).toBeLessThan(100);
      expect(trimSlash("https://assay.customer0.dev///")).toBe("https://assay.customer0.dev");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("pi-extension: symlinked extension resolves real runner CLI path", async () => {
    const tmp = join(tmpdir(), `assay-golden-pi-${Date.now().toString(36)}`);
    mkdirSync(tmp, { recursive: true });
    const link = join(tmp, "assay");
    symlinkSync(resolve(import.meta.dir, "../../pi-extension"), link);
    try {
      const mod = (await import(join(link, "index.ts"))) as { CLI_PATH: string };
      expect(existsSync(mod.CLI_PATH)).toBe(true);
      expect(readFileSync(mod.CLI_PATH, "utf8")).toContain("runQuickAssay");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
