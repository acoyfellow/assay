import { appendFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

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

const SKIP_SEED_DIRS = new Set([".git", "node_modules", ".tmp", ".wrangler", ".assay-runs", ".imprint"]);

const copyViaGitArchive = async (source: string, into: string): Promise<boolean> => {
  if (!existsSync(join(source, ".git"))) return false;
  const dirty = await git(source, ["status", "--porcelain"]);
  if (dirty.code !== 0 || dirty.out.length > 0) return false;
  const archive = Bun.spawn(["git", "-C", source, "archive", "--format=tar", "HEAD"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const extract = Bun.spawn(["tar", "-x", "-C", into], {
    stdin: archive.stdout,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [archiveCode, extractCode] = await Promise.all([archive.exited, extract.exited]);
  return archiveCode === 0 && extractCode === 0;
};

export const seedRepo = async (source: string, into: string): Promise<string> => {
  rmSync(into, { recursive: true, force: true });
  mkdirSync(into, { recursive: true });
  const archived = await copyViaGitArchive(source, into);
  if (!archived) {
    cpSync(source, into, {
      recursive: true,
      filter: (path) => {
        const part = path.split("/").pop() ?? "";
        return !SKIP_SEED_DIRS.has(part);
      },
    });
  }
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
