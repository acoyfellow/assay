import { dlopen, FFIType, ptr } from "bun:ffi";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export type GitResult = { readonly code: number; readonly out: string; readonly err: string };

export const git = async (cwd: string, args: ReadonlyArray<string>): Promise<GitResult> => {
  const child = Bun.spawn(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "assay",
      GIT_AUTHOR_EMAIL: "assay@localhost",
      GIT_COMMITTER_NAME: "assay",
      GIT_COMMITTER_EMAIL: "assay@localhost",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out: out.trim(), err: err.trim() };
};

const must = async (cwd: string, args: ReadonlyArray<string>) => {
  const result = await git(cwd, args);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.err}`);
  return result.out;
};

const noHooks = ["-c", "core.hooksPath=/dev/null"];

export const commitAll = (cwd: string, message: string) =>
  must(cwd, [...noHooks, "commit", "-q", "--allow-empty", "-m", message]);

const SKIP_SEED_DIRS = new Set([
  ".git",
  "node_modules",
  ".tmp",
  ".wrangler",
  ".assay-runs",
  ".imprint",
  ".guardrail",
  "dist",
]);

const SEED_CACHE_DIR = join(tmpdir(), "assay-seed-cache");

let darwinClonefile:
  | ((src: ReturnType<typeof ptr>, dst: ReturnType<typeof ptr>, flags: number) => number)
  | null
  | undefined;

const tryDarwinClonefile = (from: string, into: string): boolean => {
  if (process.platform !== "darwin") return false;
  if (darwinClonefile === undefined) {
    try {
      const lib = dlopen("/usr/lib/libSystem.B.dylib", {
        clonefile: {
          args: [FFIType.ptr, FFIType.ptr, FFIType.u32],
          returns: FFIType.i32,
        },
      });
      darwinClonefile = (src, dst, flags) => lib.symbols.clonefile(src, dst, flags);
    } catch {
      darwinClonefile = null;
    }
  }
  if (!darwinClonefile) return false;
  const srcBuf = Buffer.from(`${from}\0`, "utf8");
  const dstBuf = Buffer.from(`${into}\0`, "utf8");
  const rc = darwinClonefile(ptr(srcBuf), ptr(dstBuf), 0);
  return rc === 0;
};

const cloneDirectoryCow = async (from: string, into: string): Promise<boolean> => {
  if (tryDarwinClonefile(from, into)) return true;
  const args =
    process.platform === "darwin"
      ? ["cp", "-cR", from, into]
      : process.platform === "linux"
        ? ["cp", "-a", "--reflink=auto", from, into]
        : null;
  if (!args) return false;
  const proc = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
  return (await proc.exited) === 0;
};

const readHeadCommitFast = (source: string): string | null => {
  try {
    const headPath = join(source, ".git", "HEAD");
    const raw = readFileSync(headPath, "utf8").trim();
    if (!raw.startsWith("ref:")) return /^[0-9a-f]{40}$/i.test(raw) ? raw : null;
    const refRel = raw.slice(4).trim();
    const refPath = join(source, ".git", refRel);
    if (existsSync(refPath)) {
      const sha = readFileSync(refPath, "utf8").trim();
      if (/^[0-9a-f]{40}$/i.test(sha)) return sha;
    }
    const packed = join(source, ".git", "packed-refs");
    if (existsSync(packed)) {
      for (const line of readFileSync(packed, "utf8").split("\n")) {
        if (line.endsWith(` ${refRel}`)) return line.split(" ")[0] ?? null;
      }
    }
    return null;
  } catch {
    return null;
  }
};

const gitSeedCacheKey = (source: string): { readonly key: string; readonly clean: boolean } | null => {
  if (!existsSync(join(source, ".git"))) return null;
  const headSha = readHeadCommitFast(source);
  const proc = Bun.spawnSync(
    [
      "git",
      "-c",
      "core.untrackedCache=true",
      "status",
      "--porcelain",
      "--no-renames",
      "--ignore-submodules=all",
    ],
    { cwd: source, stdout: "pipe", stderr: "pipe" },
  );
  if (proc.exitCode !== 0) return null;
  const dirtyOut = proc.stdout.toString("utf8").trim();
  const commitKey =
    headSha ??
    Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: source, stdout: "pipe", stderr: "pipe" })
      .stdout.toString("utf8")
      .trim();
  if (!commitKey) return null;
  const srcHash = createHash("sha256").update(resolve(source)).digest("hex").slice(0, 12);
  if (dirtyOut.length === 0) {
    return { key: `v5-bare-clean-${srcHash}-${commitKey}`, clean: true };
  }
  const hasher = createHash("sha256").update(commitKey).update("\n");
  for (const line of dirtyOut.split("\n").filter(Boolean)) {
    const rel = line.slice(3).trim();
    const abs = join(source, rel);
    hasher.update(line).update(":");
    if (existsSync(abs)) {
      try {
        const st = statSync(abs);
        hasher.update(`${st.size}:${Math.trunc(st.mtimeMs)}`);
      } catch {}
    }
    hasher.update("\n");
  }
  return { key: `v5-bare-dirty-${srcHash}-${hasher.digest("hex").slice(0, 24)}`, clean: false };
};

const seedFromCache = async (
  source: string,
  into: string,
  cacheKey: string,
  clean: boolean,
): Promise<string | null> => {
  mkdirSync(SEED_CACHE_DIR, { recursive: true });
  const cacheDir = join(SEED_CACHE_DIR, cacheKey);
  const headFile = `${cacheDir}.head`;
  if (existsSync(headFile) && existsSync(cacheDir)) {
    const cachedHead = readFileSync(headFile, "utf8").trim();
    if (cachedHead) {
      if (existsSync(into)) rmSync(into, { recursive: true, force: true });
      if (await cloneDirectoryCow(cacheDir, into)) {
        return cachedHead;
      }
    }
  }
  const staging = `${cacheDir}.tmp-${process.pid}-${Date.now()}`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  if (clean) {
    const archive = Bun.spawn(["git", "-C", source, "archive", "--format=tar", "HEAD"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const extract = Bun.spawn(["tar", "-x", "-C", staging], {
      stdin: archive.stdout,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [archiveCode, extractCode] = await Promise.all([archive.exited, extract.exited]);
    if (archiveCode !== 0 || extractCode !== 0) {
      rmSync(staging, { recursive: true, force: true });
      return null;
    }
  } else {
    cpSync(source, staging, {
      recursive: true,
      filter: (path) => {
        const part = path.split("/").pop() ?? "";
        return !SKIP_SEED_DIRS.has(part);
      },
    });
  }
  await must(staging, ["init", "-q", "-b", "main"]);
  rmSync(join(staging, ".git", "hooks"), { recursive: true, force: true });
  const excludeFile = join(staging, ".git", "info", "exclude");
  if (existsSync(excludeFile)) {
    appendFileSync(excludeFile, "\nnode_modules\n**/node_modules\n");
  }
  await must(staging, ["add", "-A"]);
  await commitAll(staging, "seed");
  const head = await must(staging, ["rev-parse", "HEAD"]);
  const bareStaging = `${staging}.bare`;
  rmSync(bareStaging, { recursive: true, force: true });
  await must(SEED_CACHE_DIR, ["clone", "--bare", "-q", staging, bareStaging]);
  rmSync(staging, { recursive: true, force: true });
  rmSync(join(bareStaging, "hooks"), { recursive: true, force: true });
  await git(bareStaging, ["remote", "remove", "origin"]);
  await git(bareStaging, ["gc", "--quiet"]);
  const bareExclude = join(bareStaging, "info", "exclude");
  if (existsSync(bareExclude)) {
    appendFileSync(bareExclude, "\nnode_modules\n**/node_modules\n");
  }
  rmSync(cacheDir, { recursive: true, force: true });
  const moved = Bun.spawnSync(["mv", bareStaging, cacheDir], { stdout: "pipe", stderr: "pipe" }).exitCode;
  if (moved === 0) {
    writeFileSync(headFile, `${head}\n`);
    if (existsSync(into)) rmSync(into, { recursive: true, force: true });
    if (await cloneDirectoryCow(cacheDir, into)) {
      return head;
    }
  }
  rmSync(bareStaging, { recursive: true, force: true });
  return null;
};

export const seedRepo = async (source: string, into: string): Promise<string> => {
  const cacheInfo = gitSeedCacheKey(source);
  if (cacheInfo) {
    const cowHead = await seedFromCache(source, into, cacheInfo.key, cacheInfo.clean);
    if (cowHead) return cowHead;
  }
  rmSync(into, { recursive: true, force: true });
  mkdirSync(into, { recursive: true });
  cpSync(source, into, {
    recursive: true,
    filter: (path) => {
      const part = path.split("/").pop() ?? "";
      return !SKIP_SEED_DIRS.has(part);
    },
  });
  await must(into, ["init", "-q", "-b", "main"]);
  const excludeFile = join(into, ".git", "info", "exclude");
  if (existsSync(excludeFile)) {
    appendFileSync(excludeFile, "\nnode_modules\n**/node_modules\n");
  }
  await must(into, ["add", "-A"]);
  await commitAll(into, "seed");
  return must(into, ["rev-parse", "HEAD"]);
};

export const addWorktree = async (repo: string, path: string, base: string, branch: string) => {
  if (existsSync(path)) await git(repo, ["worktree", "remove", "--force", path]);
  await must(repo, ["worktree", "add", "-q", "-b", branch, path, base]);
};

export const commitSeat = async (worktree: string, seat: string) => {
  await must(worktree, ["add", "-A"]);
  const status = await must(worktree, ["status", "--porcelain"]);
  if (status === "" && (await git(worktree, ["diff", "--cached", "--quiet"])).code === 0) {
    return { changed: false, sha: await must(worktree, ["rev-parse", "HEAD"]) };
  }
  await commitAll(worktree, `assay seat ${seat}`);
  return { changed: true, sha: await must(worktree, ["rev-parse", "HEAD"]) };
};

export const diffStat = (worktree: string, base: string) =>
  must(worktree, ["diff", "--numstat", base, "HEAD"]).then((text) =>
    text
      .split("\n")
      .filter(Boolean)
      .reduce((total, line) => {
        const [added, removed] = line.split("\t");
        return total + Number(added || 0) + Number(removed || 0);
      }, 0),
  );

export const repoPath = (runDir: string) => join(runDir, "repo.git");
