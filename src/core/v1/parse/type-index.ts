/**
 * Static Export Type Index (O(files), pure AST/lexer, zero `tsc`, zero I/O).
 * Indexes `@pragma:obj`, `@pragma:wire`, `defineObject`, `defineEnvelope`, and
 * follows `import` / `export ... from` chains per file with a strict cycle cap.
 */

import { parseSrn } from "../../../contracts/v1/index";
import { lexTs } from "../../events/lex";
import { resolveBoundaryTypeExpr, type BoundaryTypeResolution } from "./boundary-types";
import { findPrimitiveCalls, objMember } from "./expr-eval";
import { extractJsDocs, extractModuleEdges, parseObjTag, parseWireTag, type FileImport, type FileReExport, type LocalExportAlias } from "./ts-types";

export type { BoundaryTypeResolution } from "./boundary-types";

const MAX_REEXPORT_DEPTH = 16;

export interface SourceFileInput {
  readonly path: string;
  readonly service: string;
  readonly lang: "ts" | "py";
  readonly source: string;
}

export interface TypeIndexEntry {
  readonly kind: "obj" | "wire";
  readonly srn: string;
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly stateKind?: "entry" | "minted";
  readonly owner?: string;
  readonly independent?: boolean;
  readonly terminal?: boolean;
}

export type TypeResolveResult =
  | { readonly ok: true; readonly entry: TypeIndexEntry }
  | { readonly ok: false; readonly reason: "cycle" | "unresolvable"; readonly detail: string };

export interface TypeIndexOptions {
  readonly packageEntrypoints?: ReadonlyMap<string, string>;
  readonly tsPathAliases?: readonly { readonly prefix: string; readonly targetDir: string }[];
}

interface FileTypeTable {
  readonly decls: Map<string, TypeIndexEntry>;
  readonly imports: readonly FileImport[];
  readonly reExports: readonly FileReExport[];
  readonly localExports: readonly LocalExportAlias[];
}

function normalizePosix(p: string): string {
  const parts: string[] = [];
  for (const seg of p.replace(/\\/g, "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

const dirnamePosix = (p: string): string => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

function indexTsFile(file: SourceFileInput): FileTypeTable {
  const decls = new Map<string, TypeIndexEntry>();
  const jsDocs = extractJsDocs(file.source);
  const toks = lexTs(file.source);
  if (!toks) return { decls, imports: [], reExports: [], localExports: [] };

  const declKeywords = new Set(["type", "interface", "class"]);
  let depth = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind === "punct") {
      if (t.value === "{" || t.value === "(" || t.value === "[") depth++;
      else if (t.value === "}" || t.value === ")" || t.value === "]") depth--;
      continue;
    }
    if (depth !== 0 || t.kind !== "ident" || !declKeywords.has(t.value)) continue;
    const prev = toks[i - 1];
    if (prev?.kind === "punct" && (prev.value === "." || prev.value === "?.")) continue;
    const nameTok = toks[i + 1];
    if (!nameTok || nameTok.kind !== "ident") continue;

    const declLine = prev?.kind === "ident" && prev.value === "export" ? prev.line : t.line;
    const doc = jsDocs.find((d) => d.endLine >= declLine - 2 && d.endLine < declLine);
    if (!doc) continue;

    const objTag = parseObjTag(doc.text);
    if (objTag) {
      decls.set(nameTok.value, {
        kind: "obj", srn: objTag.srn, file: file.path, line: nameTok.line, symbol: nameTok.value,
        ...(objTag.stateKind ? { stateKind: objTag.stateKind } : {}),
        ...(objTag.owner ? { owner: objTag.owner } : {}),
        ...(objTag.independent ? { independent: objTag.independent } : {}),
        ...(objTag.terminal ? { terminal: objTag.terminal } : {}),
      });
      continue;
    }
    const wireSrn = parseWireTag(doc.text);
    if (wireSrn) decls.set(nameTok.value, { kind: "wire", srn: wireSrn, file: file.path, line: nameTok.line, symbol: nameTok.value });
  }

  for (const call of findPrimitiveCalls(toks, new Set(["defineObject", "defineEnvelope"]))) {
    if (!call.symbol) continue;
    const idExpr = objMember(call.args[0], "id");
    if (idExpr?.t !== "str") continue;
    const parsed = parseSrn(idExpr.v);
    if (!parsed) continue;
    if (call.callee === "defineObject" && parsed.kind === "obj") {
      decls.set(call.symbol, { kind: "obj", srn: idExpr.v, file: file.path, line: call.line, symbol: call.symbol, owner: parsed.owner });
    } else if (call.callee === "defineEnvelope" && parsed.kind === "wire") {
      decls.set(call.symbol, { kind: "wire", srn: idExpr.v, file: file.path, line: call.line, symbol: call.symbol, owner: parsed.owner });
    }
  }

  return { decls, ...extractModuleEdges(toks) };
}

function indexPyFile(file: SourceFileInput): FileTypeTable {
  const decls = new Map<string, TypeIndexEntry>();
  const imports: FileImport[] = [];
  const lines = file.source.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fromImp = /^\s*from\s+([A-Za-z0-9_.]+)\s+import\s+(.+)$/.exec(line);
    if (fromImp) {
      const mod = fromImp[1]!;
      for (const item of fromImp[2]!.replace(/[()]/g, "").split(",")) {
        const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?\s*$/.exec(item);
        if (m) imports.push({ imported: m[1]!, local: m[2] ?? m[1]!, from: mod, line: i + 1 });
      }
      continue;
    }
    const declM = /^\s*(?:class\s+([A-Za-z_][A-Za-z0-9_]*)\b|([A-Za-z_][A-Za-z0-9_]*)\s*=\s*NewType\()/.exec(line);
    const sym = declM?.[1] ?? declM?.[2];
    if (!sym) continue;
    const commentLines: string[] = [];
    for (let k = i - 1; k >= 0; k--) {
      const t = lines[k]!.trim();
      if (t.startsWith("#")) commentLines.unshift(t);
      else if (t === "" || t.startsWith("@")) continue;
      else break;
    }
    const block = commentLines.join("\n");
    const objTag = parseObjTag(block);
    if (objTag) {
      decls.set(sym, {
        kind: "obj", srn: objTag.srn, file: file.path, line: i + 1, symbol: sym,
        ...(objTag.stateKind ? { stateKind: objTag.stateKind } : {}),
        ...(objTag.owner ? { owner: objTag.owner } : {}),
        ...(objTag.independent ? { independent: objTag.independent } : {}),
        ...(objTag.terminal ? { terminal: objTag.terminal } : {}),
      });
    } else {
      const wireSrn = parseWireTag(block);
      if (wireSrn) decls.set(sym, { kind: "wire", srn: wireSrn, file: file.path, line: i + 1, symbol: sym });
    }
  }
  return { decls, imports, reExports: [], localExports: [] };
}

export class WorkspaceTypeIndex {
  private readonly tables = new Map<string, FileTypeTable>();
  private readonly knownFiles: ReadonlySet<string>;
  private readonly pkgEntries: ReadonlyMap<string, string>;
  private readonly tsAliases: readonly { readonly prefix: string; readonly targetDir: string }[];

  constructor(files: readonly SourceFileInput[], opts: TypeIndexOptions = {}) {
    this.knownFiles = new Set(files.map((f) => normalizePosix(f.path)));
    this.pkgEntries = opts.packageEntrypoints ?? new Map();
    this.tsAliases = opts.tsPathAliases ?? [];
    for (const f of files) {
      const norm = normalizePosix(f.path);
      this.tables.set(norm, f.lang === "py" ? indexPyFile({ ...f, path: norm }) : indexTsFile({ ...f, path: norm }));
    }
  }

  allEntries(): TypeIndexEntry[] {
    const out: TypeIndexEntry[] = [];
    for (const table of this.tables.values()) out.push(...table.decls.values());
    return out;
  }

  resolveSpecifier(fromFile: string, spec: string): string | null {
    const normFrom = normalizePosix(fromFile);
    const candidates: string[] = [];
    if (spec.startsWith(".")) {
      const base = spec.replace(/\.(?:[cm]?js|jsx)$/, "");
      candidates.push(normalizePosix(`${dirnamePosix(normFrom)}/${base}`));
    } else if (this.pkgEntries.has(spec)) {
      candidates.push(normalizePosix(this.pkgEntries.get(spec)!));
    } else {
      for (const [pkg, target] of this.pkgEntries) {
        if (spec.startsWith(`${pkg}/`)) {
          const rest = spec.slice(pkg.length + 1).replace(/\.(?:[cm]?js|jsx)$/, "");
          candidates.push(normalizePosix(`${dirnamePosix(target)}/${rest}`));
        }
      }
      for (const alias of this.tsAliases) {
        if (spec.startsWith(alias.prefix)) {
          const rest = spec.slice(alias.prefix.length).replace(/\.(?:[cm]?js|jsx)$/, "");
          candidates.push(normalizePosix(`${alias.targetDir}/${rest}`));
        }
      }
      if (normFrom.endsWith(".py") && /^[A-Za-z0-9_.]+$/.test(spec)) {
        const pyPath = spec.replace(/\./g, "/");
        candidates.push(pyPath, normalizePosix(`${dirnamePosix(normFrom)}/${pyPath}`));
      }
    }

    const suffixes = ["", ".ts", ".tsx", ".mts", "/index.ts", "/index.tsx", ".py", "/__init__.py"];
    for (const base of candidates) {
      for (const suf of suffixes) {
        const hit = normalizePosix(`${base}${suf}`);
        if (this.knownFiles.has(hit)) return hit;
      }
    }
    return null;
  }

  resolveSymbol(fromFile: string, name: string): TypeResolveResult {
    const norm = normalizePosix(fromFile);
    const table = this.tables.get(norm);
    if (!table) return { ok: false, reason: "unresolvable", detail: `unknown file ${norm}` };

    if (name.includes(".")) {
      const [ns, ...rest] = name.split(".");
      const member = rest.join(".");
      const imp = table.imports.find((i) => i.local === ns && i.imported === "*");
      if (!imp) return { ok: false, reason: "unresolvable", detail: `namespace '${ns}' is not imported in ${norm}` };
      const target = this.resolveSpecifier(norm, imp.from);
      if (!target) return { ok: false, reason: "unresolvable", detail: `cannot resolve module '${imp.from}' from ${norm}` };
      return this.resolveExport(target, member, new Set(), 0);
    }

    const local = table.decls.get(name);
    if (local) return { ok: true, entry: local };

    const imp = table.imports.find((i) => i.local === name);
    if (!imp) return { ok: false, reason: "unresolvable", detail: `type '${name}' has no @pragma:obj/@pragma:wire declaration or import in ${norm}` };
    const target = this.resolveSpecifier(norm, imp.from);
    if (!target) return { ok: false, reason: "unresolvable", detail: `cannot resolve module '${imp.from}' for type '${name}' in ${norm}` };
    return this.resolveExport(target, imp.imported, new Set(), 0);
  }

  private resolveExport(file: string, name: string, visited: Set<string>, depth: number): TypeResolveResult {
    const key = `${file}#${name}`;
    if (visited.has(key) || depth > MAX_REEXPORT_DEPTH) {
      return { ok: false, reason: "cycle", detail: `re-export cycle or depth limit resolving '${name}' in ${file}` };
    }
    visited.add(key);

    const table = this.tables.get(file);
    if (!table) return { ok: false, reason: "unresolvable", detail: `missing module ${file}` };
    const direct = table.decls.get(name);
    if (direct) return { ok: true, entry: direct };

    const alias = table.localExports.find((e) => e.exported === name);
    if (alias) {
      const localDecl = table.decls.get(alias.local);
      if (localDecl) return { ok: true, entry: localDecl };
      const imp = table.imports.find((i) => i.local === alias.local);
      if (imp) {
        const target = this.resolveSpecifier(file, imp.from);
        if (target) return this.resolveExport(target, imp.imported, visited, depth + 1);
      }
    }
    for (const re of table.reExports) {
      if (re.exported === name) {
        const target = this.resolveSpecifier(file, re.from);
        if (!target) return { ok: false, reason: "unresolvable", detail: `unresolved re-export '${re.from}' in ${file}` };
        return this.resolveExport(target, re.local, visited, depth + 1);
      }
    }
    let sawCycle: TypeResolveResult | null = null;
    for (const re of table.reExports) {
      if (re.exported !== "*") continue;
      const target = this.resolveSpecifier(file, re.from);
      if (!target) continue;
      const res = this.resolveExport(target, name, new Set(visited), depth + 1);
      if (res.ok) return res;
      if (res.reason === "cycle") sawCycle = res;
    }
    return sawCycle ?? { ok: false, reason: "unresolvable", detail: `export '${name}' not found in ${file}` };
  }

  resolveBoundaryType(fromFile: string, rawType: string): BoundaryTypeResolution {
    return resolveBoundaryTypeExpr((f, n) => this.resolveSymbol(f, n), fromFile, rawType);
  }
}
