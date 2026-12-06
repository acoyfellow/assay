import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

type Registry = {
  protectedGuards: string[];
  budgets: {
    wardenColdBootMs: number;
    seedRepoMs: number;
    quickSeatPromptBytes: number;
  };
  paths: Array<{
    id: string;
    owners: string[];
    spec: string;
    e2eTest: string;
    unitTests: string[];
    fuzzTests: string[];
  }>;
};

const ROOT = resolve(import.meta.dir, "..");
const REGISTRY_FILE = join(ROOT, "golden", "registry.json");

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  ".tmp",
  ".wrangler",
  ".assay-runs",
  "examples",
  "public",
]);

const CODE_EXTS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".sh"]);

const walkCode = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkCode(full, out);
    } else if (st.isFile()) {
      const dot = entry.lastIndexOf(".");
      const ext = dot >= 0 ? entry.slice(dot) : "";
      if (CODE_EXTS.has(ext)) out.push(full);
    }
  }
  return out;
};

const FORBIDDEN_PATTERNS: ReadonlyArray<{
  readonly name: string;
  readonly regex: RegExp;
  readonly fix: string;
}> = [
  {
    name: "disable-comment",
    regex: /\b(?:biome-ignore|eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck)\b/,
    fix: "Fix the underlying type or lint error instead of suppressing the checker (ADR 0004).",
  },
  {
    name: "skipped-or-focused-test",
    regex: /\b(?:test|it|describe)\.(?:skip|only)\s*\(/,
    fix: "Remove .skip/.only so every test runs in CI (ADR 0004).",
  },
  {
    name: "git-bypass-flag",
    regex: /--no-verify\b/,
    fix: "Remove --no-verify; hooks and law guards are unbypassable (ADR 0004).",
  },
];

const main = () => {
  const problems: string[] = [];
  if (!existsSync(REGISTRY_FILE)) {
    console.error("FAIL  missing golden/registry.json — restore the golden path registry (ADR 0001).");
    process.exit(1);
  }
  const registry = JSON.parse(readFileSync(REGISTRY_FILE, "utf8")) as Registry;

  for (const guardFile of registry.protectedGuards) {
    if (!existsSync(join(ROOT, guardFile))) {
      problems.push(`protected guard missing: ${guardFile} — restore protected guard file (ADR 0004).`);
    }
  }

  for (const path of registry.paths) {
    for (const owner of path.owners) {
      if (!existsSync(join(ROOT, owner))) {
        problems.push(
          `golden path "${path.id}" owner missing: ${owner} — update golden/registry.json or restore file (ADR 0001).`,
        );
      }
    }
    for (const testFile of [path.e2eTest, ...path.unitTests, ...path.fuzzTests]) {
      if (!existsSync(join(ROOT, testFile))) {
        problems.push(
          `golden path "${path.id}" test missing: ${testFile} — restore test or update registry (ADR 0003).`,
        );
      }
    }
  }

  const requiredAdrs = [
    "docs/adr/0001-one-canonical-path.md",
    "docs/adr/0002-one-owner-per-concept.md",
    "docs/adr/0003-golden-paths-require-proofs.md",
    "docs/adr/0004-unbypassable-guards.md",
    "docs/adr/0005-speed-and-cost-budgets.md",
    "AGENTS.md",
  ];
  for (const doc of requiredAdrs) {
    if (!existsSync(join(ROOT, doc))) {
      problems.push(`missing required governance doc: ${doc} — restore ADR or AGENTS.md.`);
    }
  }

  const runnerSrc = join(ROOT, "packages", "runner", "src");
  for (const file of walkCode(runnerSrc)) {
    const rel = relative(ROOT, file);
    if (rel === "packages/runner/src/shared.ts") continue;
    const content = readFileSync(file, "utf8");
    if (/\bconst\s+trimSlash\s*=/.test(content)) {
      problems.push(
        `${rel}: duplicate trimSlash definition — import trimSlash from "./shared.ts" (ADR 0002).`,
      );
    }
    if (/\bconst\s+linkWorkspaceDeps\s*=/.test(content)) {
      problems.push(
        `${rel}: duplicate linkWorkspaceDeps definition — import linkWorkspaceDeps from "./shared.ts" (ADR 0002).`,
      );
    }
    if (rel !== "packages/runner/src/board-tool.ts" && /\btype\s+PiExtension\s*=/.test(content)) {
      problems.push(
        `${rel}: duplicate PiExtension type — import RunnerPiExtension from "./shared.ts" (ADR 0002).`,
      );
    }
  }

  for (const file of walkCode(ROOT)) {
    const rel = relative(ROOT, file);
    if (rel === "scripts/guard-laws.ts") continue;
    const lines = readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      for (const rule of FORBIDDEN_PATTERNS) {
        if (rule.regex.test(line)) {
          problems.push(`${rel}:${i + 1} [${rule.name}] — ${rule.fix}`);
        }
      }
    }
  }

  const afterPerf = join(ROOT, ".tmp", "perf", "after.json");
  if (existsSync(afterPerf)) {
    const perf = JSON.parse(readFileSync(afterPerf, "utf8")) as {
      wardenColdBootMs: number;
      seedRepoMs: number;
      seatPromptBytes: number;
    };
    if (perf.wardenColdBootMs > registry.budgets.wardenColdBootMs) {
      problems.push(
        `speed budget exceeded: wardenColdBootMs=${perf.wardenColdBootMs}ms > ${registry.budgets.wardenColdBootMs}ms (ADR 0005).`,
      );
    }
    if (perf.seedRepoMs > registry.budgets.seedRepoMs) {
      problems.push(
        `speed budget exceeded: seedRepoMs=${perf.seedRepoMs}ms > ${registry.budgets.seedRepoMs}ms (ADR 0005).`,
      );
    }
    if (perf.seatPromptBytes > registry.budgets.quickSeatPromptBytes) {
      problems.push(
        `cost budget exceeded: seatPromptBytes=${perf.seatPromptBytes}B > ${registry.budgets.quickSeatPromptBytes}B (ADR 0005).`,
      );
    }
  }

  if (problems.length > 0) {
    for (const problem of problems) console.error(`LAW VIOLATION  ${problem}`);
    process.exit(1);
  }
  console.log("LAW GUARDS PASS (ADRs 0001-0005 enforced, 0 bypasses, 0 duplicates)");
};

main();
