import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneAssayRuns } from "../src/quick.ts";

describe("pruneAssayRuns worktree & temp-dir cleanup", () => {
  test("strips heavy worktrees while keeping receipts and prunes old run directories", () => {
    const workRoot = mkdtempSync(join(tmpdir(), "assay-prune-test-"));
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      for (let i = 0; i < 6; i++) {
        const dir = join(workRoot, `run-${i}`);
        mkdirSync(join(dir, "repo.git"), { recursive: true });
        mkdirSync(join(dir, "land"), { recursive: true });
        mkdirSync(join(dir, "seat-1", "repo"), { recursive: true });
        writeFileSync(join(dir, "assay.json"), `{"id":"run-${i}"}`);
        writeFileSync(join(dir, "seat-1", "receipt.json"), `{"passed":true}`);
        const t = nowSec - (6 - i) * 60;
        utimesSync(dir, t, t);
      }

      const latest = join(workRoot, "run-5");
      const res = pruneAssayRuns(workRoot, { keepDirs: 3, pruneWorktreesIn: latest });

      expect(res.removedWorktrees).toBe(3);
      expect(res.removedRuns).toBe(3);
      expect(existsSync(join(latest, "repo.git"))).toBe(false);
      expect(existsSync(join(latest, "land"))).toBe(false);
      expect(existsSync(join(latest, "seat-1", "repo"))).toBe(false);
      expect(existsSync(join(latest, "assay.json"))).toBe(true);
      expect(existsSync(join(latest, "seat-1", "receipt.json"))).toBe(true);
      for (let i = 0; i < 3; i++) {
        expect(existsSync(join(workRoot, `run-${i}`))).toBe(false);
      }
      for (let i = 3; i < 6; i++) {
        expect(existsSync(join(workRoot, `run-${i}`))).toBe(true);
      }
    } finally {
      rmSync(workRoot, { recursive: true, force: true });
    }
  });
});
