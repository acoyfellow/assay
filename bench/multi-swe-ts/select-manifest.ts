import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

interface RawMultiSweRow {
  readonly org: string;
  readonly repo: string;
  readonly number: number;
  readonly instance_id?: string;
  readonly title: string;
  readonly body?: string;
  readonly base: { readonly sha: string; readonly ref?: string };
  readonly resolved_issues?: ReadonlyArray<{
    readonly number?: number;
    readonly title?: string;
    readonly body?: string;
  }>;
  readonly fix_patch?: string;
  readonly test_patch?: string;
  readonly f2p_tests?: Record<string, unknown>;
  readonly p2p_tests?: Record<string, unknown>;
  readonly fixed_tests?: Record<string, unknown>;
}

export interface PinnedInstance {
  readonly instance_id: string;
  readonly org: string;
  readonly repo: string;
  readonly number: number;
  readonly base_sha: string;
  readonly title: string;
  readonly dataset_file: string;
  readonly fix_files: readonly string[];
  readonly test_files: readonly string[];
  readonly f2p_count: number;
  readonly p2p_count: number;
  readonly fixed_count: number;
  readonly fix_patch_bytes: number;
  readonly test_patch_bytes: number;
}

const root = resolve(import.meta.dir, "../..");
const cacheDir = join(root, ".tmp", "multi-swe-ts-cache");
const manifestOut = join(import.meta.dir, "manifest.json");
mkdirSync(cacheDir, { recursive: true });

const DATASETS = [
  {
    name: "darkreader/darkreader",
    file: "ts/darkreader__darkreader_dataset.jsonl",
    url: "https://huggingface.co/datasets/ByteDance-Seed/Multi-SWE-bench/resolve/main/ts/darkreader__darkreader_dataset.jsonl",
  },
  {
    name: "vuejs/core",
    file: "ts/vuejs__core_dataset.jsonl",
    url: "https://huggingface.co/datasets/ByteDance-Seed/Multi-SWE-bench/resolve/main/ts/vuejs__core_dataset.jsonl",
  },
] as const;

const extractPatchFiles = (patch: string): string[] => {
  const files = new Set<string>();
  for (const line of patch.split("\n")) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (m?.[2]) files.add(m[2]);
  }
  return [...files].sort();
};

const mulberry32 = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const deterministicShuffle = <T>(items: readonly T[], seed: number): T[] => {
  const out = [...items];
  const rand = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = out[i];
    const swap = out[j];
    if (tmp !== undefined && swap !== undefined) {
      out[i] = swap;
      out[j] = tmp;
    }
  }
  return out;
};

const ensureCached = async (
  file: string,
  url: string,
): Promise<{ path: string; sha256: string; bytes: number }> => {
  const localName = file.replaceAll("/", "__");
  const localPath = join(cacheDir, localName);
  if (!existsSync(localPath)) {
    console.log(`downloading ${file}...`);
    const proc = Bun.spawn(["curl", "-sSL", "-o", localPath, url], { stdout: "pipe", stderr: "pipe" });
    const code = await proc.exited;
    if (code !== 0) {
      const err = await new Response(proc.stderr).text();
      throw new Error(`failed to download ${url}: ${err}`);
    }
  }
  const hasher = createHash("sha256");
  const stream = createReadStream(localPath);
  for await (const chunk of stream) {
    hasher.update(chunk as Buffer);
  }
  return { path: localPath, sha256: hasher.digest("hex"), bytes: statSync(localPath).size };
};

const scanDataset = async (
  file: string,
  localPath: string,
): Promise<{ total: number; eligible: PinnedInstance[] }> => {
  let total = 0;
  const eligible: PinnedInstance[] = [];
  const rl = createInterface({
    input: createReadStream(localPath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    if (!line.trim()) continue;
    total += 1;
    const row = JSON.parse(line) as RawMultiSweRow;
    const fixPatch = row.fix_patch ?? "";
    const testPatch = row.test_patch ?? "";
    const fixFiles = extractPatchFiles(fixPatch);
    const testFiles = extractPatchFiles(testPatch);
    const hasTsFix = fixFiles.some((f) => f.endsWith(".ts") || f.endsWith(".tsx"));
    const hasTestFile = testFiles.length > 0;
    const f2pCount = Object.keys(row.f2p_tests ?? {}).length;
    const p2pCount = Object.keys(row.p2p_tests ?? {}).length;
    const fixedCount = Object.keys(row.fixed_tests ?? {}).length;
    const hasProblemText = Boolean(
      (row.resolved_issues ?? []).some((i) => (i.title ?? "").length > 0 || (i.body ?? "").length > 0) ||
        (row.title ?? "").length > 0,
    );
    if (!row.base?.sha || !fixPatch || !testPatch || !hasTsFix || !hasTestFile || !hasProblemText) {
      continue;
    }
    if (f2pCount + fixedCount === 0) continue;
    const instanceId = row.instance_id ?? `${row.org}__${row.repo}-${row.number}`;
    eligible.push({
      instance_id: instanceId,
      org: row.org,
      repo: row.repo,
      number: row.number,
      base_sha: row.base.sha,
      title: row.title,
      dataset_file: file,
      fix_files: fixFiles,
      test_files: testFiles,
      f2p_count: f2pCount,
      p2p_count: p2pCount,
      fixed_count: fixedCount,
      fix_patch_bytes: Buffer.byteLength(fixPatch, "utf8"),
      test_patch_bytes: Buffer.byteLength(testPatch, "utf8"),
    });
  }
  return { total, eligible };
};

const SEED = 20260416;
const TARGET_N = 30;
const datasetMeta: Record<
  string,
  { sha256: string; bytes: number; totalRows: number; eligibleRows: number }
> = {};
const byRepo = new Map<string, PinnedInstance[]>();

for (const ds of DATASETS) {
  const cached = await ensureCached(ds.file, ds.url);
  const { total, eligible } = await scanDataset(ds.file, cached.path);
  datasetMeta[ds.file] = {
    sha256: cached.sha256,
    bytes: cached.bytes,
    totalRows: total,
    eligibleRows: eligible.length,
  };
  eligible.sort((a, b) => a.instance_id.localeCompare(b.instance_id));
  byRepo.set(ds.name, deterministicShuffle(eligible, SEED));
  console.log(`${ds.name}: total=${total}, eligible=${eligible.length}`);
}

const darkreaderAll = byRepo.get("darkreader/darkreader") ?? [];
const vueAll = byRepo.get("vuejs/core") ?? [];
const takeDarkreader = Math.min(darkreaderAll.length, 6);
const takeVue = Math.min(vueAll.length, TARGET_N - takeDarkreader);

const selected: PinnedInstance[] = [...darkreaderAll.slice(0, takeDarkreader), ...vueAll.slice(0, takeVue)];

const smokeIds = [
  selected.find((i) => i.org === "vuejs")?.instance_id,
  selected.find((i) => i.org === "darkreader")?.instance_id ?? selected[1]?.instance_id,
].filter((x): x is string => Boolean(x));

const manifest = {
  schemaVersion: 1,
  benchmark: "ByteDance-Seed/Multi-SWE-bench (ts)",
  generatedAt: new Date().toISOString(),
  seed: SEED,
  targetN: TARGET_N,
  selectionPolicy: {
    stratification:
      "All eligible darkreader/darkreader instances up to 6, remainder from vuejs/core, shuffled with Mulberry32(seed=20260416) after sorting by instance_id.",
    eligibilityFilters: [
      "non-empty base.sha, fix_patch, and test_patch",
      "fix_patch modifies at least one .ts or .tsx file",
      "test_patch modifies at least one test file",
      "f2p_tests + fixed_tests count >= 1",
      "non-empty issue/PR problem description",
    ],
    excludedRepos: [
      "mui/material-ui (750MB JSONL, heavy browser/karma/monorepo build excluded from native Node-20 local run; documented in docs/bench-plan.md)",
    ],
  },
  datasets: datasetMeta,
  smokeInstanceIds: smokeIds,
  instances: selected,
};

writeFileSync(manifestOut, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`wrote ${selected.length} pinned instances to ${manifestOut}`);
console.log("smoke instances:", smokeIds);
