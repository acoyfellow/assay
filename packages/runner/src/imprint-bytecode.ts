import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const IMP_MAGIC = Buffer.from([0x49, 0x4d, 0x50, 0x31]);
const IMP_VERSION = 1;
const IMP_CACHE_DIR = join(tmpdir(), "assay-imprint-cache");

export type BinaryImprintFile = {
  readonly path: string;
  readonly exports: ReadonlyArray<string>;
  readonly imports: ReadonlyArray<string>;
};

export type BinaryImprintData = {
  readonly commit: string;
  readonly treeSha: string;
  readonly verified: boolean;
  readonly manifestDigest: string;
  readonly mapDigest: string;
  readonly trackedFiles: number;
  readonly mappedFiles: number;
  readonly rawMap: string;
  readonly manifestPaths: ReadonlyArray<string>;
  readonly files: ReadonlyArray<BinaryImprintFile>;
};

const writeU16 = (chunks: Buffer[], value: number) => {
  const buf = Buffer.allocUnsafe(2);
  buf.writeUInt16LE(value, 0);
  chunks.push(buf);
};

const writeU32 = (chunks: Buffer[], value: number) => {
  const buf = Buffer.allocUnsafe(4);
  buf.writeUInt32LE(value >>> 0, 0);
  chunks.push(buf);
};

const writeStr = (chunks: Buffer[], text: string) => {
  const raw = Buffer.from(text, "utf8");
  writeU32(chunks, raw.length);
  chunks.push(raw);
};

class BinaryReader {
  private offset = 0;
  constructor(private readonly buf: Buffer) {}

  u16(): number {
    if (this.offset + 2 > this.buf.length) throw new Error("unexpected EOF reading u16");
    const v = this.buf.readUInt16LE(this.offset);
    this.offset += 2;
    return v;
  }

  u32(): number {
    if (this.offset + 4 > this.buf.length) throw new Error("unexpected EOF reading u32");
    const v = this.buf.readUInt32LE(this.offset);
    this.offset += 4;
    return v;
  }

  str(): string {
    const len = this.u32();
    if (this.offset + len > this.buf.length) throw new Error("unexpected EOF reading string");
    const out = this.buf.subarray(this.offset, this.offset + len).toString("utf8");
    this.offset += len;
    return out;
  }
}

export const parseMapToBinaryFiles = (rawMap: string): BinaryImprintFile[] => {
  const files: BinaryImprintFile[] = [];
  let current: { path: string; exports: string[]; imports: string[] } | null = null;
  for (const line of rawMap.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (!line.startsWith(" ") && !line.startsWith("- ")) {
      if (current) files.push(current);
      const path = line.trim().split(/\s+/)[0] ?? "";
      current = { path, exports: [], imports: [] };
      continue;
    }
    const trimmed = line.trim();
    if (!current) continue;
    if (trimmed.startsWith("imports:") || trimmed.startsWith("->")) {
      const rest = (trimmed.startsWith("imports:") ? trimmed.slice(8) : trimmed.slice(2)).trim();
      for (const token of rest.split(/[,\s]+/).filter(Boolean)) current.imports.push(token);
    } else if (trimmed.startsWith("exports:") || trimmed.startsWith("+")) {
      const rest = (trimmed.startsWith("exports:") ? trimmed.slice(8) : trimmed.slice(1)).trim();
      for (const token of rest.split(/[,\s]+/).filter(Boolean)) current.exports.push(token);
    } else {
      current.exports.push(trimmed.slice(0, 80));
    }
  }
  if (current) files.push(current);
  return files;
};

export const encodeBinaryImprint = (data: BinaryImprintData): Buffer => {
  const poolIndex = new Map<string, number>();
  const pool: string[] = [];
  const intern = (value: string): number => {
    const existing = poolIndex.get(value);
    if (existing !== undefined) return existing;
    const idx = pool.length;
    pool.push(value);
    poolIndex.set(value, idx);
    return idx;
  };

  for (const path of data.manifestPaths) intern(path);
  for (const f of data.files) {
    intern(f.path);
    for (const exp of f.exports) intern(exp);
    for (const imp of f.imports) intern(imp);
  }

  const payload: Buffer[] = [];
  writeStr(payload, data.commit);
  writeStr(payload, data.treeSha);
  writeU16(payload, data.verified ? 1 : 0);
  writeStr(payload, data.manifestDigest);
  writeStr(payload, data.mapDigest);
  writeU32(payload, data.trackedFiles);
  writeU32(payload, data.mappedFiles);
  writeStr(payload, data.rawMap);

  writeU32(payload, pool.length);
  for (const item of pool) writeStr(payload, item);

  writeU32(payload, data.manifestPaths.length);
  for (const path of data.manifestPaths) writeU32(payload, intern(path));

  writeU32(payload, data.files.length);
  for (const file of data.files) {
    writeU32(payload, intern(file.path));
    writeU32(payload, file.exports.length);
    for (const exp of file.exports) writeU32(payload, intern(exp));
    writeU32(payload, file.imports.length);
    for (const imp of file.imports) writeU32(payload, intern(imp));
  }

  const body = Buffer.concat(payload);
  const digest = createHash("sha256").update(body).digest();
  const header = Buffer.allocUnsafe(8);
  IMP_MAGIC.copy(header, 0);
  header.writeUInt16LE(IMP_VERSION, 4);
  header.writeUInt16LE(0, 6);
  return Buffer.concat([header, digest, body]);
};

export const decodeBinaryImprint = (buf: Buffer): BinaryImprintData => {
  if (buf.length < 40 || !buf.subarray(0, 4).equals(IMP_MAGIC)) {
    throw new Error("invalid .imp magic header");
  }
  const version = buf.readUInt16LE(4);
  if (version !== IMP_VERSION) throw new Error(`unsupported .imp version ${version}`);
  const expectedDigest = buf.subarray(8, 40);
  const body = buf.subarray(40);
  const actualDigest = createHash("sha256").update(body).digest();
  if (!expectedDigest.equals(actualDigest)) {
    throw new Error("corrupted .imp digest mismatch");
  }

  const reader = new BinaryReader(body);
  const commit = reader.str();
  const treeSha = reader.str();
  const verified = reader.u16() === 1;
  const manifestDigest = reader.str();
  const mapDigest = reader.str();
  const trackedFiles = reader.u32();
  const mappedFiles = reader.u32();
  const rawMap = reader.str();

  const poolLen = reader.u32();
  const pool: string[] = new Array(poolLen);
  for (let i = 0; i < poolLen; i++) pool[i] = reader.str();

  const manifestLen = reader.u32();
  const manifestPaths: string[] = new Array(manifestLen);
  for (let i = 0; i < manifestLen; i++) manifestPaths[i] = pool[reader.u32()] ?? "";

  const filesLen = reader.u32();
  const files: BinaryImprintFile[] = new Array(filesLen);
  for (let i = 0; i < filesLen; i++) {
    const path = pool[reader.u32()] ?? "";
    const expLen = reader.u32();
    const exports: string[] = new Array(expLen);
    for (let j = 0; j < expLen; j++) exports[j] = pool[reader.u32()] ?? "";
    const impLen = reader.u32();
    const imports: string[] = new Array(impLen);
    for (let j = 0; j < impLen; j++) imports[j] = pool[reader.u32()] ?? "";
    files[i] = { path, exports, imports };
  }

  return {
    commit,
    treeSha,
    verified,
    manifestDigest,
    mapDigest,
    trackedFiles,
    mappedFiles,
    rawMap,
    manifestPaths,
    files,
  };
};

export const binaryImprintPath = (treeSha: string): string => join(IMP_CACHE_DIR, `${treeSha}.imp`);

export const saveBinaryImprint = (data: BinaryImprintData): string => {
  mkdirSync(IMP_CACHE_DIR, { recursive: true });
  const target = binaryImprintPath(data.treeSha);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  const encoded = encodeBinaryImprint(data);
  try {
    writeFileSync(tmp, encoded);
    renameSync(tmp, target);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  return target;
};

export const loadBinaryImprint = (treeSha: string): BinaryImprintData | null => {
  const target = binaryImprintPath(treeSha);
  if (!existsSync(target)) return null;
  try {
    return decodeBinaryImprint(readFileSync(target));
  } catch {
    return null;
  }
};

export const queryBinaryImprintSlice = (
  data: BinaryImprintData,
  writable: ReadonlyArray<string>,
  keywords: ReadonlyArray<string>,
  hiddenPrefixes: ReadonlyArray<string>,
  maxBytes = 1_500,
): string => {
  const isHidden = (p: string) =>
    hiddenPrefixes.some((prefix) =>
      prefix.endsWith("/") ? p.startsWith(prefix) : p === prefix || p.startsWith(`${prefix}/`),
    );
  const lowerKw = keywords.map((k) => k.toLowerCase()).filter((k) => k.length >= 3);
  const scored = data.files
    .filter((f) => f.path && !isHidden(f.path))
    .map((f) => {
      let score = 0;
      const lowerPath = f.path.toLowerCase();
      for (const w of writable) {
        const clean = w.replace(/^[.][/]/, "");
        if (clean === "*" || clean === ".") score += 1;
        else if (clean.endsWith("/") ? f.path.startsWith(clean) : f.path === clean) score += 10;
      }
      for (const kw of lowerKw) {
        if (lowerPath.includes(kw)) score += 6;
        if (f.exports.some((e) => e.toLowerCase().includes(kw))) score += 4;
        if (f.imports.some((i) => i.toLowerCase().includes(kw))) score += 2;
      }
      return { f, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.f.path.localeCompare(b.f.path));

  const lines: string[] = [];
  let bytes = 0;
  for (const { f } of scored) {
    const exp = f.exports.slice(0, 6).join(", ");
    const imp = f.imports.slice(0, 4).join(", ");
    const line = `${f.path}${exp ? ` | ${exp}` : ""}${imp ? ` -> ${imp}` : ""}`;
    const lineBytes = Buffer.byteLength(line, "utf8") + 1;
    if (bytes + lineBytes > maxBytes) break;
    lines.push(line);
    bytes += lineBytes;
  }
  return lines.join("\n");
};
