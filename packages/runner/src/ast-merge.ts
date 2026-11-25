import { parseSync } from "oxc-parser";

export type MergeOutcome =
  | { readonly ok: true; readonly content: string }
  | { readonly ok: false; readonly reason: string };

type Edit = { readonly start: number; readonly end: number; readonly text: string };

type AstNode = {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
};

type Context = {
  readonly baseText: string;
  readonly oursText: string;
  readonly theirsText: string;
  readonly edits: Edit[];
};

const raw = (node: AstNode, text: string) => text.slice(node.start, node.end);

const norm = (node: AstNode, text: string) => raw(node, text).replace(/\s+/g, " ").trim();

const indentAt = (text: string, pos: number) => {
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  let end = lineStart;
  while (end < pos && (text[end] === " " || text[end] === "\t")) end++;
  return text.slice(lineStart, end);
};

const asNode = (value: unknown): AstNode | null =>
  value !== null &&
  typeof value === "object" &&
  "type" in value &&
  typeof (value as { type: unknown }).type === "string"
    ? (value as AstNode)
    : null;

const asNodeList = (value: unknown): AstNode[] =>
  Array.isArray(value) ? value.map(asNode).filter((item): item is AstNode => item !== null) : [];

const unwrapDecl = (stmt: AstNode): AstNode => {
  if (stmt.type === "ExportNamedDeclaration") {
    const inner = asNode(stmt.declaration);
    if (inner) return inner;
  }
  return stmt;
};

const stmtKey = (stmt: AstNode, text: string): string | null => {
  if (stmt.type === "ImportDeclaration") {
    const source = asNode(stmt.source);
    const value = source && typeof source.value === "string" ? source.value : null;
    return value !== null ? `import:${value}` : null;
  }
  const inner = unwrapDecl(stmt);
  const id = asNode(inner.id);
  if (id && typeof id.name === "string") {
    return `${inner.type}:${id.name}`;
  }
  if (inner.type === "VariableDeclaration") {
    const decls = asNodeList(inner.declarations);
    const names = decls
      .map((decl) => {
        const declId = asNode(decl.id);
        return declId && typeof declId.name === "string" ? declId.name : norm(decl, text);
      })
      .join(",");
    return `var:${names}`;
  }
  return null;
};

const propKey = (prop: AstNode, text: string): string | null => {
  if (prop.type === "SpreadElement") {
    const arg = asNode(prop.argument);
    return arg ? `...${norm(arg, text)}` : null;
  }
  if (prop.type === "Property" || prop.type === "MethodDefinition") {
    const key = asNode(prop.key);
    if (!key) return null;
    if (key.type === "Identifier" && typeof key.name === "string") return key.name;
    if (key.type === "Literal" && (typeof key.value === "string" || typeof key.value === "number")) {
      return String(key.value);
    }
    return norm(key, text);
  }
  return null;
};

const insertBeforeClose = (
  ctx: Context,
  firstStart: number,
  closePos: number,
  existingCount: number,
  lastEnd: number,
  additions: ReadonlyArray<string>,
  multiline: boolean,
) => {
  if (additions.length === 0) return;
  const text = ctx.oursText;
  const between = existingCount > 0 ? text.slice(lastEnd, closePos) : "";
  const hasTrailingComma = between.trimStart().startsWith(",");
  if (multiline) {
    const closeIndent = indentAt(text, closePos);
    const itemIndent = existingCount > 0 ? indentAt(text, firstStart) : `${closeIndent}  `;
    const prefix = existingCount === 0 ? "\n" : hasTrailingComma ? "" : ",";
    const formatted = additions
      .map((item) => {
        const lines = item.split("\n");
        const first = lines[0]?.trimStart() ?? "";
        const rest = lines.slice(1);
        return `\n${itemIndent}${[first, ...rest].join("\n")},`;
      })
      .join("");
    const anchor =
      existingCount > 0 ? (hasTrailingComma ? lastEnd + between.indexOf(",") + 1 : lastEnd) : closePos;
    ctx.edits.push({ start: anchor, end: anchor, text: `${prefix}${formatted}` });
    return;
  }
  const joined = additions.join(", ");
  if (existingCount === 0) {
    ctx.edits.push({ start: closePos, end: closePos, text: joined });
  } else if (hasTrailingComma) {
    const commaPos = lastEnd + between.indexOf(",") + 1;
    ctx.edits.push({ start: commaPos, end: commaPos, text: ` ${joined}` });
  } else {
    ctx.edits.push({ start: lastEnd, end: lastEnd, text: `, ${joined}` });
  }
};

const mergeArrays = (ctx: Context, b: AstNode, o: AstNode, t: AstNode): string | null => {
  const bEls = asNodeList(b.elements);
  const oEls = asNodeList(o.elements);
  const tEls = asNodeList(t.elements);
  const bSet = new Set(bEls.map((el) => norm(el, ctx.baseText)));
  const oSet = new Set(oEls.map((el) => norm(el, ctx.oursText)));
  const tSet = new Set(tEls.map((el) => norm(el, ctx.theirsText)));

  if ([...bSet].some((item) => !tSet.has(item))) return "array element removal conflicted";

  const additions = tEls
    .filter((el) => {
      const key = norm(el, ctx.theirsText);
      return !bSet.has(key) && !oSet.has(key);
    })
    .map((el) => raw(el, ctx.theirsText));

  const multiline = raw(o, ctx.oursText).includes("\n");
  const firstEl = oEls[0];
  const lastEl = oEls[oEls.length - 1];
  insertBeforeClose(
    ctx,
    firstEl ? firstEl.start : o.end - 1,
    o.end - 1,
    oEls.length,
    lastEl ? lastEl.end : o.end - 1,
    additions,
    multiline,
  );
  return null;
};

const mergeObjects = (ctx: Context, b: AstNode, o: AstNode, t: AstNode): string | null => {
  const mapOf = (obj: AstNode, text: string) => {
    const map = new Map<string, AstNode>();
    for (const prop of asNodeList(obj.properties)) {
      const key = propKey(prop, text);
      if (key === null) return null;
      map.set(key, prop);
    }
    return map;
  };
  const bMap = mapOf(b, ctx.baseText);
  const oMap = mapOf(o, ctx.oursText);
  const tMap = mapOf(t, ctx.theirsText);
  if (!bMap || !oMap || !tMap) return "unkeyed object property";

  const additions: string[] = [];
  for (const [key, tProp] of tMap) {
    const bProp = bMap.get(key);
    const oProp = oMap.get(key);
    if (!bProp && !oProp) {
      additions.push(raw(tProp, ctx.theirsText));
      continue;
    }
    if (!bProp && oProp) {
      if (norm(oProp, ctx.oursText) !== norm(tProp, ctx.theirsText)) {
        return `both sides added property ${key} differently`;
      }
      continue;
    }
    if (bProp && !oProp) {
      if (norm(tProp, ctx.theirsText) !== norm(bProp, ctx.baseText)) {
        return `ours removed property ${key} that theirs modified`;
      }
      continue;
    }
    if (bProp && oProp) {
      const bv = asNode(bProp.value);
      const ov = asNode(oProp.value);
      const tv = asNode(tProp.value);
      const err =
        bProp.type === "Property" && oProp.type === "Property" && tProp.type === "Property" && bv && ov && tv
          ? mergeNode(ctx, bv, ov, tv)
          : mergeNode(ctx, bProp, oProp, tProp);
      if (err) return err;
    }
  }
  for (const [key, bProp] of bMap) {
    if (!tMap.has(key)) {
      const oProp = oMap.get(key);
      if (oProp && norm(oProp, ctx.oursText) !== norm(bProp, ctx.baseText)) {
        return `theirs removed property ${key} that ours modified`;
      }
      if (oProp) return `property removal (${key}) requires manual merge`;
    }
  }

  const oProps = asNodeList(o.properties);
  const multiline = raw(o, ctx.oursText).includes("\n");
  const firstProp = oProps[0];
  const lastProp = oProps[oProps.length - 1];
  insertBeforeClose(
    ctx,
    firstProp ? firstProp.start : o.end - 1,
    o.end - 1,
    oProps.length,
    lastProp ? lastProp.end : o.end - 1,
    additions,
    multiline,
  );
  return null;
};

const mergeBlocks = (ctx: Context, b: AstNode, o: AstNode, t: AstNode): string | null => {
  const bStmts = asNodeList(b.body);
  const oStmts = asNodeList(o.body);
  const tStmts = asNodeList(t.body);

  let bIdx = 0;
  let oIdx = 0;
  let tIdx = 0;

  while (bIdx < bStmts.length && oIdx < oStmts.length && tIdx < tStmts.length) {
    const bs = bStmts[bIdx];
    const os = oStmts[oIdx];
    const tsNode = tStmts[tIdx];
    if (!bs || !os || !tsNode) break;
    const bNorm = norm(bs, ctx.baseText);
    const oNorm = norm(os, ctx.oursText);
    const tNorm = norm(tsNode, ctx.theirsText);

    if (oNorm === bNorm && tNorm === bNorm) {
      bIdx++;
      oIdx++;
      tIdx++;
      continue;
    }
    if (oNorm === bNorm && tNorm !== bNorm) {
      const nextT = tStmts[tIdx + 1];
      if (nextT && norm(nextT, ctx.theirsText) === bNorm) {
        const ind = indentAt(ctx.oursText, os.start);
        ctx.edits.push({ start: os.start, end: os.start, text: `${raw(tsNode, ctx.theirsText)}\n${ind}` });
        tIdx++;
        continue;
      }
      ctx.edits.push({ start: os.start, end: os.end, text: raw(tsNode, ctx.theirsText) });
      bIdx++;
      oIdx++;
      tIdx++;
      continue;
    }
    if (tNorm === bNorm && oNorm !== bNorm) {
      const nextO = oStmts[oIdx + 1];
      if (nextO && norm(nextO, ctx.oursText) === bNorm) {
        oIdx++;
        continue;
      }
      bIdx++;
      oIdx++;
      tIdx++;
      continue;
    }
    const err = mergeNode(ctx, bs, os, tsNode);
    if (err) return err;
    bIdx++;
    oIdx++;
    tIdx++;
  }

  if (bIdx < bStmts.length) return "block statement alignment failed";
  if (tIdx < tStmts.length) {
    const closePos = o.end - 1;
    const lastO = oStmts[oStmts.length - 1];
    const ind = lastO ? indentAt(ctx.oursText, lastO.start) : `${indentAt(ctx.oursText, closePos)}  `;
    const extra = tStmts
      .slice(tIdx)
      .map((st) => `\n${ind}${raw(st, ctx.theirsText)}`)
      .join("");
    const anchor = lastO ? lastO.end : closePos;
    ctx.edits.push({ start: anchor, end: anchor, text: extra });
  }
  return null;
};

const mergeNode = (ctx: Context, b: AstNode, o: AstNode, t: AstNode): string | null => {
  const bNorm = norm(b, ctx.baseText);
  const oNorm = norm(o, ctx.oursText);
  const tNorm = norm(t, ctx.theirsText);

  if (tNorm === bNorm || oNorm === tNorm) return null;
  if (oNorm === bNorm) {
    ctx.edits.push({ start: o.start, end: o.end, text: raw(t, ctx.theirsText) });
    return null;
  }

  if (b.type !== o.type || b.type !== t.type) {
    return `node kind conflict at ${o.type}`;
  }

  if (b.type === "ObjectExpression") return mergeObjects(ctx, b, o, t);
  if (b.type === "ArrayExpression") return mergeArrays(ctx, b, o, t);
  if (b.type === "BlockStatement") return mergeBlocks(ctx, b, o, t);

  if (b.type === "ExportNamedDeclaration") {
    const bd = asNode(b.declaration);
    const od = asNode(o.declaration);
    const td = asNode(t.declaration);
    if (bd && od && td) return mergeNode(ctx, bd, od, td);
    return "export declaration conflict";
  }

  if (b.type === "VariableDeclaration") {
    const bd = asNodeList(b.declarations);
    const od = asNodeList(o.declarations);
    const td = asNodeList(t.declarations);
    if (bd.length === 1 && od.length === 1 && td.length === 1) {
      const bi = bd[0] ? asNode(bd[0].init) : null;
      const oi = od[0] ? asNode(od[0].init) : null;
      const ti = td[0] ? asNode(td[0].init) : null;
      if (bi && oi && ti) return mergeNode(ctx, bi, oi, ti);
    }
    return "variable declaration conflict";
  }

  if (b.type === "CallExpression") {
    const bc = asNode(b.callee);
    const oc = asNode(o.callee);
    const tc = asNode(t.callee);
    if (!bc || !oc || !tc) return "call expression conflict";
    if (
      norm(bc, ctx.baseText) !== norm(oc, ctx.oursText) ||
      norm(bc, ctx.baseText) !== norm(tc, ctx.theirsText)
    ) {
      return "call callee conflict";
    }
    const ba = asNodeList(b.arguments);
    const oa = asNodeList(o.arguments);
    const ta = asNodeList(t.arguments);
    if (ba.length !== oa.length || ba.length !== ta.length) return "call arity conflict";
    for (let i = 0; i < ba.length; i++) {
      const bArg = ba[i];
      const oArg = oa[i];
      const tArg = ta[i];
      if (!bArg || !oArg || !tArg) continue;
      const err = mergeNode(ctx, bArg, oArg, tArg);
      if (err) return err;
    }
    return null;
  }

  if (b.type === "ArrowFunctionExpression" || b.type === "FunctionExpression") {
    const bp = asNodeList(b.params)
      .map((p) => norm(p, ctx.baseText))
      .join(",");
    const op = asNodeList(o.params)
      .map((p) => norm(p, ctx.oursText))
      .join(",");
    const tp = asNodeList(t.params)
      .map((p) => norm(p, ctx.theirsText))
      .join(",");
    if (bp !== op && bp !== tp && op !== tp) return "function parameter conflict";
    const bb = asNode(b.body);
    const ob = asNode(o.body);
    const tb = asNode(t.body);
    if (bb && ob && tb) return mergeNode(ctx, bb, ob, tb);
    return "function body conflict";
  }

  if (b.type === "ClassDeclaration") {
    const bs = asNode(b.superClass);
    const os = asNode(o.superClass);
    const tsNode = asNode(t.superClass);
    if (bs && os && tsNode) {
      const err = mergeNode(ctx, bs, os, tsNode);
      if (err) return err;
    } else if (Boolean(bs) !== Boolean(os) || Boolean(bs) !== Boolean(tsNode)) {
      return "class superclass conflict";
    }
    const bb = asNode(b.body);
    const ob = asNode(o.body);
    const tb = asNode(t.body);
    if (bb && ob && tb) {
      if (
        norm(bb, ctx.baseText) !== norm(ob, ctx.oursText) &&
        norm(bb, ctx.baseText) !== norm(tb, ctx.theirsText)
      ) {
        if (norm(ob, ctx.oursText) !== norm(tb, ctx.theirsText)) return "class body conflict";
      }
    }
    return null;
  }

  if (
    b.type === "ParenthesizedExpression" ||
    b.type === "ExpressionStatement" ||
    b.type === "TSAsExpression" ||
    b.type === "TSSatisfiesExpression"
  ) {
    const be = asNode(b.expression);
    const oe = asNode(o.expression);
    const te = asNode(t.expression);
    if (be && oe && te) return mergeNode(ctx, be, oe, te);
    return `${b.type} conflict`;
  }

  if (b.type === "ReturnStatement") {
    const ba = asNode(b.argument);
    const oa = asNode(o.argument);
    const ta = asNode(t.argument);
    if (ba && oa && ta) return mergeNode(ctx, ba, oa, ta);
    return "return statement conflict";
  }

  if (b.type === "ConditionalExpression") {
    const bt = asNode(b.test);
    const ot = asNode(o.test);
    const tt = asNode(t.test);
    const bc = asNode(b.consequent);
    const oc = asNode(o.consequent);
    const tc = asNode(t.consequent);
    const ba = asNode(b.alternate);
    const oa = asNode(o.alternate);
    const ta = asNode(t.alternate);
    if (bt && ot && tt && bc && oc && tc && ba && oa && ta) {
      return mergeNode(ctx, bt, ot, tt) ?? mergeNode(ctx, bc, oc, tc) ?? mergeNode(ctx, ba, oa, ta);
    }
    return "conditional expression conflict";
  }

  return `semantic conflict in ${o.type}`;
};

const mergeImportSpecifiers = (ctx: Context, b: AstNode | null, o: AstNode, t: AstNode): string | null => {
  const bSpecs = b ? asNodeList(b.specifiers).filter((s) => s.type === "ImportSpecifier") : [];
  const oSpecs = asNodeList(o.specifiers).filter((s) => s.type === "ImportSpecifier");
  const tSpecs = asNodeList(t.specifiers).filter((s) => s.type === "ImportSpecifier");
  if (oSpecs.length === 0 || tSpecs.length === 0) return "non-named import conflict";

  const bSet = new Set(bSpecs.map((s) => norm(s, ctx.baseText)));
  const oSet = new Set(oSpecs.map((s) => norm(s, ctx.oursText)));
  const additions = tSpecs
    .filter((s) => {
      const key = norm(s, ctx.theirsText);
      return !bSet.has(key) && !oSet.has(key);
    })
    .map((s) => raw(s, ctx.theirsText));
  if (additions.length === 0) return null;

  const first = oSpecs[0];
  const last = oSpecs[oSpecs.length - 1];
  const closePos = ctx.oursText.indexOf("}", last ? last.end : o.start);
  if (closePos < 0 || !first || !last) return "malformed import braces";
  const multiline = ctx.oursText.slice(o.start, closePos).includes("\n");
  insertBeforeClose(ctx, first.start, closePos, oSpecs.length, last.end, additions, multiline);
  return null;
};

const applyEdits = (source: string, edits: ReadonlyArray<Edit>): MergeOutcome => {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (prev && curr && curr.end > prev.start) {
      return { ok: false, reason: "overlapping AST edits" };
    }
  }
  let out = source;
  for (const edit of sorted) {
    out = `${out.slice(0, edit.start)}${edit.text}${out.slice(edit.end)}`;
  }
  return { ok: true, content: out };
};

export const mergeTypeScript = (baseText: string, oursText: string, theirsText: string): MergeOutcome => {
  if (oursText === baseText) return { ok: true, content: theirsText };
  if (theirsText === baseText || oursText === theirsText) return { ok: true, content: oursText };

  const baseParsed = parseSync("base.ts", baseText);
  const oursParsed = parseSync("ours.ts", oursText);
  const theirsParsed = parseSync("theirs.ts", theirsText);
  if (baseParsed.errors.length > 0 || oursParsed.errors.length > 0 || theirsParsed.errors.length > 0) {
    return { ok: false, reason: "input TypeScript failed to parse" };
  }

  const baseStmts = asNodeList(baseParsed.program.body);
  const oursStmts = asNodeList(oursParsed.program.body);
  const theirsStmts = asNodeList(theirsParsed.program.body);
  const ctx: Context = { baseText, oursText, theirsText, edits: [] };

  const indexOf = (stmts: ReadonlyArray<AstNode>, text: string) => {
    const map = new Map<string, AstNode>();
    for (const stmt of stmts) {
      const key = stmtKey(stmt, text);
      if (key) map.set(key, stmt);
    }
    return map;
  };

  const bMap = indexOf(baseStmts, baseText);
  const oMap = indexOf(oursStmts, oursText);
  const tMap = indexOf(theirsStmts, theirsText);

  const newImports: string[] = [];
  const newTopLevel: string[] = [];

  for (const stmt of theirsStmts) {
    const key = stmtKey(stmt, theirsText);
    if (!key) {
      const text = norm(stmt, theirsText);
      const inBase = baseStmts.some((s) => norm(s, baseText) === text);
      const inOurs = oursStmts.some((s) => norm(s, oursText) === text);
      if (!inBase && !inOurs) newTopLevel.push(raw(stmt, theirsText));
      continue;
    }
    const bStmt = bMap.get(key);
    const oStmt = oMap.get(key);
    if (!bStmt && !oStmt) {
      if (stmt.type === "ImportDeclaration") newImports.push(raw(stmt, theirsText));
      else newTopLevel.push(raw(stmt, theirsText));
      continue;
    }
    if (!bStmt && oStmt) {
      if (stmt.type === "ImportDeclaration" && oStmt.type === "ImportDeclaration") {
        const err = mergeImportSpecifiers(ctx, null, oStmt, stmt);
        if (err && norm(oStmt, oursText) !== norm(stmt, theirsText)) return { ok: false, reason: err };
      } else if (norm(oStmt, oursText) !== norm(stmt, theirsText)) {
        return { ok: false, reason: `both sides added ${key} differently` };
      }
      continue;
    }
    if (bStmt && oStmt) {
      if (
        norm(stmt, theirsText) === norm(bStmt, baseText) ||
        norm(oStmt, oursText) === norm(stmt, theirsText)
      ) {
        continue;
      }
      if (norm(oStmt, oursText) === norm(bStmt, baseText)) {
        ctx.edits.push({ start: oStmt.start, end: oStmt.end, text: raw(stmt, theirsText) });
        continue;
      }
      if (
        bStmt.type === "ImportDeclaration" &&
        oStmt.type === "ImportDeclaration" &&
        stmt.type === "ImportDeclaration"
      ) {
        const err = mergeImportSpecifiers(ctx, bStmt, oStmt, stmt);
        if (err) return { ok: false, reason: err };
        continue;
      }
      const err = mergeNode(ctx, bStmt, oStmt, stmt);
      if (err) return err ? { ok: false, reason: err } : { ok: true, content: oursText };
    }
  }

  for (const [key, bStmt] of bMap) {
    if (!tMap.has(key) && oMap.has(key)) {
      return { ok: false, reason: `theirs removed top-level ${key}` };
    }
    if (!oMap.has(key) && tMap.has(key)) {
      const tStmt = tMap.get(key);
      if (tStmt && norm(tStmt, theirsText) !== norm(bStmt, baseText)) {
        return { ok: false, reason: `ours removed top-level ${key} modified by theirs` };
      }
    }
  }

  if (newImports.length > 0) {
    const lastImport = [...oursStmts].reverse().find((s) => s.type === "ImportDeclaration");
    const anchor = lastImport ? lastImport.end : 0;
    const prefix = lastImport ? "\n" : "";
    const suffix = lastImport ? "" : "\n";
    ctx.edits.push({ start: anchor, end: anchor, text: `${prefix}${newImports.join("\n")}${suffix}` });
  }

  if (newTopLevel.length > 0) {
    const anchor = oursText.length;
    const prefix = oursText.endsWith("\n") ? "\n" : "\n\n";
    ctx.edits.push({ start: anchor, end: anchor, text: `${prefix}${newTopLevel.join("\n\n")}\n` });
  }

  const applied = applyEdits(oursText, ctx.edits);
  if (!applied.ok) return applied;

  const reparsed = parseSync("merged.ts", applied.content);
  if (reparsed.errors.length > 0) {
    return { ok: false, reason: "merged TypeScript has syntax errors" };
  }
  return applied;
};
