import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { modelCheck } from "../specs/checker.ts";
import { GOLDEN_SPEC_PAIRS } from "../specs/paths.ts";

type RegistryPath = {
  id: string;
  owners: string[];
  spec: string;
};

type Registry = {
  paths: RegistryPath[];
};

type DriftLock = {
  version: number;
  specDigest: string;
  entries: Record<string, { spec: string; ownerDigests: Record<string, string> }>;
};

const ROOT = resolve(import.meta.dir, "..");
const REGISTRY_FILE = join(ROOT, "golden", "registry.json");
const LOCK_FILE = join(ROOT, "specs", "drift-lock.json");

const sha256File = (relPath: string): string => {
  const full = join(ROOT, relPath);
  if (!existsSync(full)) throw new Error(`missing tracked file: ${relPath}`);
  return createHash("sha256").update(readFileSync(full)).digest("hex").slice(0, 16);
};

const buildLock = (registry: Registry): DriftLock => {
  const entries: DriftLock["entries"] = {};
  for (const path of registry.paths) {
    const ownerDigests: Record<string, string> = {};
    for (const owner of [...path.owners].sort()) {
      ownerDigests[owner] = sha256File(owner);
    }
    entries[path.id] = { spec: path.spec, ownerDigests };
  }
  return {
    version: 1,
    specDigest: sha256File("specs/paths.ts"),
    entries,
  };
};

const main = () => {
  const registry = JSON.parse(readFileSync(REGISTRY_FILE, "utf8")) as Registry;
  const specIds = new Set(GOLDEN_SPEC_PAIRS.map((p) => p.id));
  const problems: string[] = [];

  for (const path of registry.paths) {
    if (!specIds.has(path.id)) {
      problems.push(`golden path "${path.id}" has no formal spec in specs/paths.ts`);
    }
  }

  for (const pair of GOLDEN_SPEC_PAIRS) {
    const validRes = modelCheck(pair.valid);
    if (!validRes.ok) {
      problems.push(
        `spec "${pair.id}" violated invariant "${validRes.violatedInvariant}" after ${validRes.explored} states`,
      );
      continue;
    }
    const brokenRes = modelCheck(pair.broken);
    if (brokenRes.ok) {
      problems.push(`broken config for "${pair.id}" unexpectedly passed model checking`);
      continue;
    }
    if (brokenRes.violatedInvariant !== pair.expectedBrokenInvariant) {
      problems.push(
        `broken config for "${pair.id}" violated "${brokenRes.violatedInvariant}", expected "${pair.expectedBrokenInvariant}"`,
      );
      continue;
    }
    console.log(
      `SPEC PASS  ${pair.id.padEnd(16)} valid=${validRes.explored} states · broken caught "${brokenRes.violatedInvariant}" in ${brokenRes.trace.length} steps`,
    );
  }

  const currentLock = buildLock(registry);
  if (process.argv.includes("--write-lock")) {
    writeFileSync(LOCK_FILE, `${JSON.stringify(currentLock, null, 2)}\n`);
    console.log(`DRIFT LOCK UPDATED: ${LOCK_FILE}`);
  } else {
    if (!existsSync(LOCK_FILE)) {
      problems.push("missing specs/drift-lock.json — run `bun scripts/verify-specs.ts --write-lock`");
    } else {
      const saved = JSON.parse(readFileSync(LOCK_FILE, "utf8")) as DriftLock;
      for (const [id, entry] of Object.entries(currentLock.entries)) {
        const prev = saved.entries?.[id];
        if (!prev) {
          problems.push(
            `drift lock missing golden path "${id}" — review specs/paths.ts#${id} and run \`bun scripts/verify-specs.ts --write-lock\``,
          );
          continue;
        }
        for (const [owner, digest] of Object.entries(entry.ownerDigests)) {
          if (prev.ownerDigests?.[owner] !== digest) {
            problems.push(
              `DRIFT LOCK BLOCKED: ${owner} (path "${id}") changed without updating spec/drift-lock — verify specs/paths.ts#${id} and run \`bun scripts/verify-specs.ts --write-lock\``,
            );
          }
        }
      }
      if (saved.specDigest !== currentLock.specDigest) {
        problems.push(
          "DRIFT LOCK BLOCKED: specs/paths.ts changed without updating specs/drift-lock.json — run `bun scripts/verify-specs.ts --write-lock`",
        );
      }
    }
  }

  if (problems.length > 0) {
    for (const p of problems) console.error(`FAIL  ${p}`);
    process.exit(1);
  }
  console.log("SPECS & DRIFT LOCK PASS");
};

main();
