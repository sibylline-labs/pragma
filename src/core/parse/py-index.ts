/**
 * Pure static Python type indexer and module-specifier resolver for
 * `WorkspaceTypeIndex` (zero I/O, zero `mypy`). Handles multi-line, relative,
 * `if TYPE_CHECKING:`, and `*` imports, `__init__.py` re-export barrels,
 * `# @pragma:obj`/`# @pragma:wire`, `Generic[T]`, `define_object`/`define_envelope`,
 * and local type aliases.
 */

import { parseSrn } from "../../contracts/index";
import type { ConstantDecl } from "./constants";
import { objMember } from "./expr-eval";
import { collectPyConstants } from "./py-constants";
import type { FileImport, FileReExport, LocalExportAlias } from "./module-edges";
import { PyCursor, readPyCallConfig } from "./py-expr";
import { lexPy, type PyTok } from "./py-lex";
import { parseObjTag, parseWireTag } from "./ts-types";
import type { SourceFileInput, TypeIndexEntry } from "./type-index";

export interface PyFileTypeTable {
  readonly decls: Map<string, TypeIndexEntry>;
  readonly imports: readonly FileImport[];
  readonly reExports: readonly FileReExport[];
  readonly localExports: readonly LocalExportAlias[];
  readonly constants?: ReadonlyMap<string, readonly ConstantDecl[]>;
}

export function normalizePosix(p: string): string {
  const parts: string[] = [];
  for (const seg of p.replace(/\\/g, "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

export function dirnamePosix(p: string): string { return p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ""; }

/** Extract all `import` and `from ... import` statements anywhere in `toks` (including `TYPE_CHECKING` and function bodies). */
export function extractPyImports(toks: readonly PyTok[]): { readonly imports: FileImport[]; readonly reExports: FileReExport[] } {
  const imports: FileImport[] = [];
  const reExports: FileReExport[] = [];
  const c = new PyCursor(toks, 0);

  while (c.pos < toks.length) {
    const t = c.peek()!;
    const prev = c.peek(-1);
    const atStmt = prev === undefined || prev.kind === "newline" || (prev.kind === "punct" && (prev.value === ";" || prev.value === ":"));
    if (!atStmt || t.kind !== "ident") { c.pos++; continue; }

    if (t.value === "from") {
      const line = t.line;
      c.pos++;
      let mod = "";
      while (c.isPunct(".")) { mod += "."; c.pos++; }
      while (c.isIdent()) {
        mod += c.peek()!.value;
        c.pos++;
        if (c.isPunct(".")) { mod += "."; c.pos++; } else break;
      }
      if (!c.isIdent("import")) continue;
      c.pos++;
      const parens = c.isPunct("(");
      if (parens) c.pos++;
      while (c.peek() !== undefined) {
        if (parens && c.isPunct(")")) { c.pos++; break; }
        if (!parens && (c.peek()!.kind === "newline" || c.isPunct(";"))) break;
        if (c.isPunct(",")) { c.pos++; continue; }
        if (c.isPunct("*")) {
          c.pos++;
          imports.push({ imported: "*", local: "*", from: mod, line });
          reExports.push({ exported: "*", local: "*", from: mod, line });
          continue;
        }
        if (c.isIdent()) {
          const imported = c.peek()!.value;
          c.pos++;
          let local = imported;
          if (c.isIdent("as") && c.isIdent(undefined, 1)) { local = c.peek(1)!.value; c.pos += 2; }
          imports.push({ imported, local, from: mod, line });
          reExports.push({ exported: local, local: imported, from: mod, line });
          continue;
        }
        c.pos++;
      }
      continue;
    }

    if (t.value === "import") {
      const line = t.line;
      c.pos++;
      while (c.peek() !== undefined && c.peek()!.kind !== "newline" && !c.isPunct(";")) {
        if (c.isPunct(",")) { c.pos++; continue; }
        if (!c.isIdent()) break;
        const parts = [c.peek()!.value];
        c.pos++;
        while (c.isPunct(".") && c.isIdent(undefined, 1)) { parts.push(c.peek(1)!.value); c.pos += 2; }
        let local = parts[0]!;
        if (c.isIdent("as") && c.isIdent(undefined, 1)) { local = c.peek(1)!.value; c.pos += 2; }
        imports.push({ imported: "*", local, from: parts.join("."), line });
      }
      continue;
    }
    c.pos++;
  }
  return { imports, reExports };
}

function leadingPyCommentBlock(declLine: number, comments: ReadonlyMap<number, string>, lines: readonly string[]): string {
  const collected: string[] = [];
  let blankSeen = 0;
  for (let ln = declLine - 1; ln >= 1; ln--) {
    const trimmed = (lines[ln - 1] ?? "").trim();
    const comment = comments.get(ln);
    if (comment !== undefined) {
      if (collected.length === 0 && /^#\s*(?:class|def|async\s+def|[A-Za-z_][A-Za-z0-9_]*\s*[:=])/.test(comment)) break;
      collected.unshift(comment);
      blankSeen = 0;
      continue;
    }
    if (trimmed.startsWith("@")) { blankSeen = 0; continue; }
    if (trimmed === "") { if (++blankSeen > 1) break; continue; }
    break;
  }
  return collected.join("\n");
}

function classDeclHasGenericBase(toks: readonly PyTok[], classNameIdx: number): boolean {
  const c = new PyCursor(toks, classNameIdx + 1);
  if (!c.isPunct("(")) return false;
  c.pos++;
  let depth = 1;
  while (c.pos < toks.length && depth > 0) {
    const t = toks[c.pos++]!;
    if (t.kind === "punct") { if (t.value === "(") depth++; else if (t.value === ")") depth--; }
    else if (t.kind === "ident" && t.value === "Generic") return true;
  }
  return false;
}

/** Index a Python file's `@pragma:obj`, `@pragma:wire`, `define_object`/`define_envelope`, imports, re-exports, and local aliases. */
export function indexPyFile(file: SourceFileInput): PyFileTypeTable {
  const decls = new Map<string, TypeIndexEntry>();
  const localExports: LocalExportAlias[] = [];
  const lex = lexPy(file.source);
  if (!lex) return { decls, imports: [], reExports: [], localExports };

  const { toks, comments } = lex;
  const { imports, reExports } = extractPyImports(toks);
  const lines = file.source.split(/\r?\n/);

  const registerCommentDecl = (sym: string, declLine: number, isGeneric: boolean): void => {
    const block = leadingPyCommentBlock(declLine, comments, lines);
    if (!block) return;
    const objTag = parseObjTag(block);
    if (objTag) {
      decls.set(sym, {
        kind: "obj", srn: objTag.srn, file: file.path, line: declLine, symbol: sym,
        ...(objTag.stateKind ? { stateKind: objTag.stateKind } : {}),
        ...(objTag.owner ? { owner: objTag.owner } : {}),
        ...(objTag.independent ? { independent: objTag.independent } : {}),
        ...(objTag.terminal ? { terminal: objTag.terminal } : {}),
      });
      return;
    }
    const wireSrn = parseWireTag(block);
    if (wireSrn) decls.set(sym, { kind: "wire", srn: wireSrn, file: file.path, line: declLine, symbol: sym, ...(isGeneric ? { generic: true } : {}) });
  };

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    const prev = toks[i - 1];
    if ((prev !== undefined && prev.kind !== "newline") || t.col !== 0 || t.kind !== "ident") continue;

    if (t.value === "class" && toks[i + 1]?.kind === "ident") {
      registerCommentDecl(toks[i + 1]!.value, t.line, classDeclHasGenericBase(toks, i + 1));
      continue;
    }
    if (t.value === "type" && toks[i + 1]?.kind === "ident" && toks[i + 2]?.kind === "punct" && toks[i + 2]!.value === "=") {
      registerCommentDecl(toks[i + 1]!.value, t.line, false);
      if (toks[i + 3]?.kind === "ident" && (toks[i + 4] === undefined || toks[i + 4]!.kind === "newline")) {
        localExports.push({ exported: toks[i + 1]!.value, local: toks[i + 3]!.value, line: t.line });
      }
      continue;
    }
    if (toks[i + 1]?.value === ":" && toks[i + 2]?.value === "TypeAlias" && toks[i + 3]?.value === "=") {
      registerCommentDecl(t.value, t.line, false);
      if (toks[i + 4]?.kind === "ident" && (toks[i + 5] === undefined || toks[i + 5]!.kind === "newline")) {
        localExports.push({ exported: t.value, local: toks[i + 4]!.value, line: t.line });
      }
      continue;
    }
    if (toks[i + 1]?.kind === "punct" && toks[i + 1]!.value === "=") {
      let k = i + 2;
      const chain: string[] = [];
      while (toks[k]?.kind === "ident") {
        chain.push(toks[k]!.value);
        if (toks[k + 1]?.kind === "punct" && toks[k + 1]!.value === ".") k += 2;
        else { k++; break; }
      }
      const callee = chain.at(-1) ?? "";
      if (callee === "NewType" && toks[k]?.value === "(") {
        registerCommentDecl(t.value, t.line, false);
      } else if ((callee === "define_object" || callee === "define_envelope") && toks[k]?.value === "(") {
        const idExpr = objMember(readPyCallConfig(new PyCursor(toks, k)).config, "id");
        const parsed = idExpr?.t === "str" ? parseSrn(idExpr.v) : null;
        if (callee === "define_object" && parsed?.kind === "obj") {
          decls.set(t.value, { kind: "obj", srn: idExpr!.t === "str" ? idExpr!.v : "", file: file.path, line: t.line, symbol: t.value, owner: parsed.owner });
        } else if (callee === "define_envelope" && parsed?.kind === "wire") {
          decls.set(t.value, { kind: "wire", srn: idExpr!.t === "str" ? idExpr!.v : "", file: file.path, line: t.line, symbol: t.value, owner: parsed.owner });
        }
      } else if (chain.length === 1 && (toks[k] === undefined || toks[k]!.kind === "newline")) {
        registerCommentDecl(t.value, t.line, false);
        localExports.push({ exported: t.value, local: chain[0]!, line: t.line });
      }
    }
  }
  return { decls, imports, reExports, localExports, constants: collectPyConstants(toks) };
}

/** Resolve a Python import specifier (relative `.foo` / `..bar` or dotted package path) against known workspace files. */
export function resolvePySpecifier(
  normFrom: string,
  spec: string,
  knownFiles: ReadonlySet<string>,
  pySourceRoots: readonly string[],
): string | null {
  const candidates: string[] = [];
  if (spec.startsWith(".")) {
    let dots = 0;
    while (dots < spec.length && spec[dots] === ".") dots++;
    let dir = dirnamePosix(normFrom);
    for (let up = 1; up < dots; up++) dir = dirnamePosix(dir);
    const rest = spec.slice(dots).replace(/\./g, "/");
    candidates.push(normalizePosix(rest ? (dir ? `${dir}/${rest}` : rest) : dir));
  } else if (/^[A-Za-z0-9_.]+$/.test(spec)) {
    const pyPath = spec.replace(/\./g, "/");
    candidates.push(normalizePosix(pyPath));
    const fromDir = dirnamePosix(normFrom);
    if (fromDir) candidates.push(normalizePosix(`${fromDir}/${pyPath}`));
    for (const root of pySourceRoots) candidates.push(normalizePosix(root ? `${root}/${pyPath}` : pyPath));
  }
  for (const base of candidates) {
    for (const suf of [".py", "/__init__.py", ""]) {
      const hit = normalizePosix(`${base}${suf}`);
      if (hit && knownFiles.has(hit)) return hit;
    }
  }
  return null;
}
