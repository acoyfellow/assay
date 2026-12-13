import { relative, resolve } from "node:path";
import { Imprint } from "@acoyfellow/imprint";
import { git } from "./git.ts";
import {
  type BinaryImprintData,
  loadBinaryImprint,
  parseMapToBinaryFiles,
  queryBinaryImprintSlice,
  saveBinaryImprint,
} from "./imprint-bytecode.ts";

export type ImprintPlanConfig = {
  readonly map?: boolean | undefined;
  readonly slice?: boolean | undefined;
  readonly targetedSlice?: boolean | undefined;
  readonly keywords?: ReadonlyArray<string> | undefined;
  readonly depth?: number | undefined;
  readonly maxMapBytes?: number | undefined;
  readonly maxSliceBytes?: number | undefined;
};

export type ImprintSummary = {
  readonly commit: string;
  readonly verified: boolean;
  readonly contentSha256: string;
  readonly manifestDigest: string;
  readonly mapDigest: string;
  readonly trackedFiles: number;
  readonly mappedFiles: number;
  readonly mapBytes: number;
  readonly fromBinaryCache?: boolean;
};

export type LandImprint = ImprintSummary & {
  readonly changedFiles: {
    readonly added: ReadonlyArray<string>;
    readonly modified: ReadonlyArray<string>;
    readonly removed: ReadonlyArray<string>;
  };
};

export type BaseImprint = {
  readonly summary: ImprintSummary;
  readonly promptForSeat: (writable: ReadonlyArray<string>, config?: ImprintPlanConfig) => Promise<string>;
};

export const contentDigestOf = (manifestDigest: string, mapDigest: string): string =>
  `sha256:${new Bun.CryptoHasher("sha256").update(`${manifestDigest}:${mapDigest}`).digest("hex")}`;

const normalizeRel = (value: string): string =>
  value
    .split("\\")
    .join("/")
    .replace(/^[.][/]/, "");

const hiddenPrefixesInRepo = (sourceRepoDir: string, hiddenAbsPaths: ReadonlyArray<string>): string[] => {
  const root = resolve(sourceRepoDir);
  const prefixes: string[] = [];
  for (const hidden of hiddenAbsPaths) {
    const rel = normalizeRel(relative(root, resolve(hidden)));
    if (!rel || rel.startsWith("..")) continue;
    prefixes.push(rel.endsWith("/") ? rel : `${rel}/`);
    prefixes.push(rel.replace(/[/]$/, ""));
  }
  return prefixes;
};

const isHiddenPath = (relPath: string, prefixes: ReadonlyArray<string>): boolean => {
  const clean = normalizeRel(relPath);
  return prefixes.some((prefix) =>
    prefix.endsWith("/") ? clean.startsWith(prefix) : clean === prefix || clean.startsWith(`${prefix}/`),
  );
};

const filterMapText = (mapText: string, hiddenPrefixes: ReadonlyArray<string>, maxBytes: number): string => {
  const lines = mapText.split("\n");
  const kept: string[] = [];
  let skippingFile = false;
  for (const line of lines) {
    if (line.startsWith("#")) {
      skippingFile = false;
      kept.push(line);
      continue;
    }
    if (line.startsWith("- ")) {
      const bulletPath = line.slice(2).split(/\s+/)[0] ?? "";
      if (isHiddenPath(bulletPath, hiddenPrefixes)) continue;
      kept.push(line);
      continue;
    }
    if (line.length > 0 && !line.startsWith(" ")) {
      const filePath = line.split(/\s+/)[0] ?? "";
      skippingFile = isHiddenPath(filePath, hiddenPrefixes);
    }
    if (skippingFile) continue;
    if (hiddenPrefixes.length > 0 && hiddenPrefixes.some((prefix) => line.includes(prefix))) continue;
    kept.push(line);
  }
  const joined = kept.join("\n").trim();
  const bytes = Buffer.byteLength(joined, "utf8");
  if (bytes <= maxBytes) return joined;
  return `${Buffer.from(joined, "utf8").subarray(0, maxBytes).toString("utf8")}\n... (map truncated at ${maxBytes} bytes)`;
};

const toGlobs = (writable: ReadonlyArray<string>): string[] =>
  writable
    .map((entry) => normalizeRel(entry))
    .filter(Boolean)
    .map((entry) => (entry.endsWith("/") ? `${entry}**` : entry));

const exactWritableFiles = (
  writable: ReadonlyArray<string>,
  manifestPaths: ReadonlySet<string>,
): string[] => {
  const exact: string[] = [];
  for (const raw of writable) {
    const clean = normalizeRel(raw);
    if (!clean.endsWith("/") && manifestPaths.has(clean)) exact.push(clean);
  }
  return exact;
};

export const prepareBaseImprint = async (
  repoDir: string,
  baseCommit: string,
  sourceRepoDir: string,
  hiddenAbsPaths: ReadonlyArray<string>,
): Promise<BaseImprint> => {
  const hiddenPrefixes = hiddenPrefixesInRepo(sourceRepoDir, hiddenAbsPaths);
  const directHit = /^[0-9a-f]{40}$/i.test(baseCommit) ? loadBinaryImprint(baseCommit) : null;

  let binaryData: BinaryImprintData;
  let openedLazy: Awaited<ReturnType<Imprint["open"]>> | null = null;
  let fromBinaryCache = false;

  if (directHit) {
    binaryData = directHit;
    fromBinaryCache = true;
  } else {
    const treeLookup = await git(repoDir, ["rev-parse", `${baseCommit}^{tree}`]);
    const treeSha = treeLookup.code === 0 ? treeLookup.out : "";
    const treeHit = treeSha ? loadBinaryImprint(treeSha) : null;
    if (treeHit) {
      binaryData = treeHit;
      fromBinaryCache = true;
      if (/^[0-9a-f]{40}$/i.test(baseCommit)) {
        saveBinaryImprint({ ...treeHit, treeSha: baseCommit });
      }
    } else {
      const imprint = new Imprint({ directory: repoDir });
      const release = await imprint.imprint(baseCommit);
      openedLazy = await imprint.open(release.commit);
      const rawMap = openedLazy.renderMap();
      binaryData = {
        commit: release.commit,
        treeSha: treeSha || release.commit,
        verified: release.proof.verified,
        manifestDigest: release.sourceDigest,
        mapDigest: release.map.digest,
        trackedFiles: release.coverage.tracked,
        mappedFiles: release.map.stats.mappedFiles,
        rawMap,
        manifestPaths: release.manifest.map((entry) => entry.path),
        files: parseMapToBinaryFiles(rawMap),
      };
      if (treeSha) saveBinaryImprint(binaryData);
      if (/^[0-9a-f]{40}$/i.test(baseCommit)) {
        saveBinaryImprint({ ...binaryData, treeSha: baseCommit });
      }
    }
  }

  const manifestPaths = new Set(binaryData.manifestPaths);
  const rawMap = binaryData.rawMap;

  const summary: ImprintSummary = {
    commit: binaryData.commit,
    verified: binaryData.verified,
    contentSha256: contentDigestOf(binaryData.manifestDigest, binaryData.mapDigest),
    manifestDigest: binaryData.manifestDigest,
    mapDigest: binaryData.mapDigest,
    trackedFiles: binaryData.trackedFiles,
    mappedFiles: binaryData.mappedFiles,
    mapBytes: Buffer.byteLength(rawMap, "utf8"),
    fromBinaryCache,
  };

  const ensureOpened = async () => {
    if (openedLazy) return openedLazy;
    const imprint = new Imprint({ directory: repoDir });
    const release = await imprint.imprint(baseCommit);
    openedLazy = await imprint.open(release.commit);
    return openedLazy;
  };

  const promptForSeat = async (
    writable: ReadonlyArray<string>,
    config: ImprintPlanConfig = {},
  ): Promise<string> => {
    const sections: string[] = [];
    const maxMapBytes = config.maxMapBytes ?? 24_000;
    const maxSliceBytes = config.maxSliceBytes ?? 24_000;
    const depth = config.depth ?? 1;

    if (config.targetedSlice) {
      const targeted = queryBinaryImprintSlice(
        binaryData,
        writable,
        config.keywords ?? [],
        hiddenPrefixes,
        Math.min(maxMapBytes, 1_500),
      );
      if (targeted) {
        sections.push(
          [
            `Targeted symbol slice (.imp binary index, ${binaryData.mappedFiles}/${binaryData.trackedFiles} files):`,
            "```text",
            targeted,
            "```",
          ].join("\n"),
        );
      }
    } else if (config.map !== false) {
      const safeMap = filterMapText(rawMap, hiddenPrefixes, maxMapBytes);
      if (safeMap) {
        sections.push(
          [
            `Repo AST map at base commit ${binaryData.commit.slice(0, 12)} (${binaryData.mappedFiles}/${binaryData.trackedFiles} files mapped):`,
            "```text",
            safeMap,
            "```",
          ].join("\n"),
        );
      }
    }

    const exactFiles = exactWritableFiles(writable, manifestPaths);
    const shouldSlice = config.slice === true || (config.slice !== false && exactFiles.length > 0);
    if (shouldSlice && writable.length > 0) {
      const opened = await ensureOpened();
      const paths = config.slice === true ? toGlobs(writable) : exactFiles;
      const slice = await opened.slice({
        ...(paths.length > 0 ? { paths } : {}),
        ...(exactFiles.length > 0 ? { depsOf: exactFiles, depth } : {}),
        maxBytes: maxSliceBytes,
      });
      const visibleFiles = slice.files.filter((file) => !isHiddenPath(file.path, hiddenPrefixes));
      if (visibleFiles.length > 0) {
        const blocks = visibleFiles.map(
          (file) => `### ${file.path} (${file.bytes} B)\n\`\`\`\n${file.content}\n\`\`\``,
        );
        const omittedNote =
          slice.truncation.omitted.length > 0
            ? `\n(${slice.truncation.omitted.length} additional files omitted by ${maxSliceBytes}B budget)`
            : "";
        sections.push(`Scoped context for your writable files:\n\n${blocks.join("\n\n")}${omittedNote}`);
      }
    }

    return sections.length > 0 ? `\n\n${sections.join("\n\n")}` : "";
  };

  return { summary, promptForSeat };
};

export const imprintLand = async (
  landDir: string,
  baseCommit: string,
  headCommit: string,
): Promise<LandImprint> => {
  const imprint = new Imprint({ directory: landDir });
  const release = await imprint.imprint(headCommit);
  const diff = await imprint.diff(baseCommit, headCommit);
  return {
    commit: release.commit,
    verified: release.proof.verified,
    contentSha256: contentDigestOf(release.sourceDigest, release.map.digest),
    manifestDigest: release.sourceDigest,
    mapDigest: release.map.digest,
    trackedFiles: release.coverage.tracked,
    mappedFiles: release.map.stats.mappedFiles,
    mapBytes: release.map.stats.textBytes,
    changedFiles: {
      added: diff.added,
      modified: diff.changed,
      removed: diff.deleted,
    },
  };
};
