import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import vm from "node:vm";

const AQBC_MAGIC = Buffer.from([0x41, 0x51, 0x42, 0x43]);
const AQBC_CACHE_DIR = join(tmpdir(), "assay-bytecode-cache");

export type CompiledBytecodeGrader = {
  readonly id: string;
  readonly sourceSha256: string;
  readonly transpiledJs: string;
  readonly v8BytecodePath: string | null;
  readonly v8BytecodeBytes: number;
  readonly script: vm.Script;
  readonly compileMs: number;
};

export type BytecodeGradeResult = {
  readonly passed: boolean;
  readonly output: string;
  readonly ms: number;
  readonly bytecodeBytes: number;
  readonly portableQjs: boolean;
};

export type PreflightResult = {
  readonly ok: boolean;
  readonly ms: number;
  readonly errors: ReadonlyArray<string>;
};

const scriptCache = new Map<string, CompiledBytecodeGrader>();

const wrapGraderSource = (transpiledJs: string): string =>
  `(function(workspace, assert, log) {\n"use strict";\n${transpiledJs}\n})`;

const emitV8Bytecode = (wrappedJs: string, sha: string): { path: string; bytes: number } | null => {
  mkdirSync(AQBC_CACHE_DIR, { recursive: true });
  const outPath = join(AQBC_CACHE_DIR, `${sha}.aqbc`);
  if (existsSync(outPath)) {
    const buf = readFileSync(outPath);
    if (buf.length > 40 && buf.subarray(0, 4).equals(AQBC_MAGIC)) {
      return { path: outPath, bytes: buf.length - 40 };
    }
  }
  const helperPath = join(AQBC_CACHE_DIR, "emit-v8.cjs");
  if (!existsSync(helperPath)) {
    writeFileSync(
      helperPath,
      [
        'const fs = require("node:fs");',
        'const vm = require("node:vm");',
        'const crypto = require("node:crypto");',
        'const src = fs.readFileSync(process.argv[2], "utf8");',
        'const script = new vm.Script(src, { filename: "assay-grader.js" });',
        "const bc = script.createCachedData();",
        "const magic = Buffer.from([0x41, 0x51, 0x42, 0x43]);",
        'const hash = crypto.createHash("sha256").update(src).digest();',
        "const header = Buffer.allocUnsafe(40);",
        "magic.copy(header, 0);",
        "header.writeUInt32LE(bc.length, 4);",
        "hash.copy(header, 8);",
        "fs.writeFileSync(process.argv[3], Buffer.concat([header, bc]));",
      ].join("\n"),
    );
  }
  const srcFile = join(AQBC_CACHE_DIR, `${sha}.js`);
  writeFileSync(srcFile, wrappedJs);
  const proc = Bun.spawnSync(["node", helperPath, srcFile, outPath], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0 || !existsSync(outPath)) return null;
  const buf = readFileSync(outPath);
  return { path: outPath, bytes: Math.max(0, buf.length - 40) };
};

export const compileBytecodeGrader = (
  source: string,
  options: { readonly id?: string; readonly loader?: "js" | "ts"; readonly emitV8?: boolean } = {},
): CompiledBytecodeGrader => {
  const loader = options.loader ?? "js";
  const sourceSha256 = createHash("sha256").update(`${loader}:${source}`).digest("hex");
  const cached = scriptCache.get(sourceSha256);
  if (cached) return cached;

  const t0 = performance.now();
  const transpiler = new Bun.Transpiler({ loader });
  const transpiledJs = loader === "ts" ? transpiler.transformSync(source) : source;
  const wrapped = wrapGraderSource(transpiledJs);
  const script = new vm.Script(wrapped, { filename: `${options.id ?? "grader"}.aqbc.js` });
  const v8 = options.emitV8 === false ? null : emitV8Bytecode(wrapped, sourceSha256);
  const compiled: CompiledBytecodeGrader = {
    id: options.id ?? sourceSha256.slice(0, 12),
    sourceSha256,
    transpiledJs,
    v8BytecodePath: v8?.path ?? null,
    v8BytecodeBytes: v8?.bytes ?? Buffer.byteLength(wrapped, "utf8"),
    script,
    compileMs: Number((performance.now() - t0).toFixed(3)),
  };
  scriptCache.set(sourceSha256, compiled);
  return compiled;
};

const createAssert = () => {
  const eq = (actual: unknown, expected: unknown, message?: string) => {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) {
      throw new Error(message ?? `assert.deepEqual failed: got ${a}, expected ${e}`);
    }
  };
  return Object.freeze({
    ok: (cond: unknown, message?: string) => {
      if (!cond) throw new Error(message ?? "assert.ok failed");
    },
    equal: (actual: unknown, expected: unknown, message?: string) => {
      if (actual !== expected) {
        throw new Error(
          message ?? `assert.equal failed: got ${String(actual)}, expected ${String(expected)}`,
        );
      }
    },
    deepEqual: eq,
    throws: (fn: () => unknown, message?: string) => {
      let threw = false;
      try {
        fn();
      } catch {
        threw = true;
      }
      if (!threw) throw new Error(message ?? "assert.throws expected function to throw");
    },
  });
};

export const runBytecodeGrader = (
  compiled: CompiledBytecodeGrader,
  files: Readonly<Record<string, string>>,
  timeoutMs = 250,
): BytecodeGradeResult => {
  const t0 = performance.now();
  const logs: string[] = [];
  const moduleCache = new Map<string, Record<string, unknown>>();
  const normalized: Record<string, string> = {};
  for (const [k, v] of Object.entries(files)) {
    normalized[k.replace(/^[.][/]/, "")] = v;
  }

  const sandbox = vm.createContext(
    Object.freeze({
      Object,
      Array,
      Map,
      Set,
      Math,
      JSON,
      Number,
      String,
      Boolean,
      RegExp,
      Date,
      Error,
      TypeError,
      RangeError,
      Uint8Array,
      Int32Array,
      Float64Array,
    }),
  );

  const loadModule = (relPath: string): Record<string, unknown> => {
    const clean = relPath.replace(/^[.][/]/, "");
    const hit = moduleCache.get(clean);
    if (hit) return hit;
    const raw = normalized[clean];
    if (raw === undefined) throw new Error(`workspace file not found: ${clean}`);
    const isTs = /\.tsx?$/.test(clean);
    const transpiled = isTs ? new Bun.Transpiler({ loader: "ts" }).transformSync(raw) : raw;
    const exportedNames: string[] = [];
    const cjsBody = transpiled
      .replace(/^\s*export\s+default\s+/gm, "exports.default = ")
      .replace(
        /^\s*export\s+(async\s+)?function\s+([A-Za-z0-9_$]+)/gm,
        (_, asyncKw: string | undefined, name: string) => {
          exportedNames.push(name);
          return `${asyncKw ?? ""}function ${name}`;
        },
      )
      .replace(/^\s*export\s+(const|let|var)\s+([A-Za-z0-9_$]+)\s*=/gm, (_, kind: string, name: string) => {
        exportedNames.push(name);
        return `${kind} ${name} =`;
      })
      .replace(/^\s*export\s*\{([^}]+)\}\s*;?/gm, (_, names: string) =>
        names
          .split(",")
          .map((n) => n.trim())
          .filter(Boolean)
          .map((pair) => {
            const [local, exported] = pair.split(/\s+as\s+/).map((s) => s.trim());
            return `exports.${exported ?? local} = ${local};`;
          })
          .join("\n"),
      )
      .replace(
        /^\s*import\s+\{([^}]+)\}\s+from\s+["']([^"']+)["']\s*;?/gm,
        (_, names: string, spec: string) => {
          const target = spec.startsWith(".") ? join(dirname(clean), spec).replace(/^[.][/]/, "") : spec;
          return `const {${names}} = require(${JSON.stringify(target)});`;
        },
      );
    const exportTail = exportedNames.map((n) => `exports.${n} = ${n};`).join("\n");
    const cjs = `${cjsBody}\n${exportTail}`;
    const exportsObj: Record<string, unknown> = {};
    const moduleObj = { exports: exportsObj };
    const req = (spec: string) => {
      const candidates = [spec, `${spec}.js`, `${spec}.ts`, `${spec}.mjs`];
      for (const c of candidates) {
        if (normalized[c] !== undefined) return loadModule(c);
      }
      throw new Error(`cannot resolve module ${spec} inside sandbox`);
    };
    const fn = new vm.Script(`(function(exports, module, require) {\n"use strict";\n${cjs}\n})`, {
      filename: clean,
    }).runInContext(sandbox, { timeout: timeoutMs }) as (
      e: Record<string, unknown>,
      m: { exports: Record<string, unknown> },
      r: (s: string) => Record<string, unknown>,
    ) => void;
    fn(exportsObj, moduleObj, req);
    moduleCache.set(clean, moduleObj.exports);
    return moduleObj.exports;
  };

  const workspace = Object.freeze({
    files: () => Object.keys(normalized).sort(),
    read: (relPath: string) => normalized[relPath.replace(/^[.][/]/, "")] ?? null,
    load: loadModule,
  });

  try {
    const runner = compiled.script.runInContext(sandbox, { timeout: timeoutMs }) as (
      ws: typeof workspace,
      assert: ReturnType<typeof createAssert>,
      log: (line: string) => void,
    ) => void;
    runner(workspace, createAssert(), (line: string) => logs.push(String(line)));
    return {
      passed: true,
      output: logs.join("\n") || "PASS",
      ms: Number((performance.now() - t0).toFixed(3)),
      bytecodeBytes: compiled.v8BytecodeBytes,
      portableQjs: true,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      output: [...logs, `FAIL: ${message}`].join("\n"),
      ms: Number((performance.now() - t0).toFixed(3)),
      bytecodeBytes: compiled.v8BytecodeBytes,
      portableQjs: true,
    };
  }
};

export const readWorktreeFilesForGrader = (
  worktree: string,
  paths: ReadonlyArray<string>,
): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (dir: string, prefix: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (/\.(?:ts|tsx|js|mjs|cjs|json)$/.test(entry.name)) {
        out[rel] = readFileSync(abs, "utf8");
      }
    }
  };
  walk(join(worktree, "src"), "src");
  for (const rel of paths) {
    const clean = rel.replace(/^[.][/]/, "");
    const abs = join(worktree, clean);
    if (existsSync(abs) && !out[clean]) {
      try {
        out[clean] = readFileSync(abs, "utf8");
      } catch {}
    }
  }
  return out;
};

export const preflightEditBytecode = (
  filePath: string,
  content: string,
  repoDir: string,
): PreflightResult => {
  const t0 = performance.now();
  const ext = extname(filePath).toLowerCase();
  const loader =
    ext === ".ts"
      ? "ts"
      : ext === ".tsx"
        ? "tsx"
        : ext === ".jsx"
          ? "jsx"
          : ext === ".js" || ext === ".mjs" || ext === ".cjs"
            ? "js"
            : null;
  if (!loader) {
    return { ok: true, ms: Number((performance.now() - t0).toFixed(3)), errors: [] };
  }
  const errors: string[] = [];
  try {
    const transpiler = new Bun.Transpiler({ loader });
    transpiler.transformSync(content);
    const imports = transpiler.scanImports(content);
    const absDir = dirname(resolve(repoDir, filePath));
    for (const imp of imports) {
      if (!imp.path.startsWith(".")) continue;
      const base = resolve(absDir, imp.path);
      const candidates = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.js`,
        `${base}.mjs`,
        join(base, "index.ts"),
        join(base, "index.js"),
      ];
      if (!candidates.some((c) => existsSync(c))) {
        errors.push(`unresolved local import "${imp.path}" in ${filePath}`);
      }
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  return {
    ok: errors.length === 0,
    ms: Number((performance.now() - t0).toFixed(3)),
    errors,
  };
};
