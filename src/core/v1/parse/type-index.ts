/**
 * Static Export Type Index (O(files), pure AST/lexer, zero `tsc`, zero I/O).
 * Indexes `@pragma:obj`, `@pragma:wire`, `defineObject`, `defineEnvelope`, and
 * follows `import` / `export ... from` chains per file with a strict cycle cap.
 */

import { parseSrn } from "../../../contracts/v1/index";
import { lexTs } from "../../events/lex";
import { resolveBoundaryTypeExpr, type BoundaryTypeResolution } from "./boundary-types";
import { findPrimitiveCalls, objMember } from "./expr-eval";
import { indexPyFile, resolvePySpecifier } from "./py-index";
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
  readonly generic?: boolean;
}

export type TypeResolveResult =
  | { readonly ok: true; readonly entry: TypeIndexEntry }
  | { readonly ok: false; readonly reason: "cycle" | "unresolvable"; readonly detail: string };

export interface TypeIndexOptions {
  readonly packageEntrypoints?: ReadonlyMap<string, string>;
  readonly tsPathAliases?: readonly { readonly prefix: string; readonly targetDir: string }[];
  readonly pySourceRoots?: readonly string[];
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

function inferImplicitPyRoots(files: readonly SourceFileInput[]): string[] {
  const roots = new Set<string>();
  for (const f of files) {
    if (f.lang !== "py") continue;
    const parts = normalizePosix(f.path).split("/");
    if ((parts[0] === "apps" || parts[0] === "services" || parts[0] === "packages") && parts[1]) {
      roots.add(`${parts[0]}/${parts[1]}`);
      if (parts[2] === "src") roots.add(`${parts[0]}/${parts[1]}/src`);
    } else if (parts[0] === "src") {
      roots.add("src");
    }
  }
  return [...roots].sort();
}

export class WorkspaceTypeIndex {
  private readonly tables = new Map<string, FileTypeTable>();
  private readonly knownFiles: ReadonlySet<string>;
  private readonly pkgEntries: ReadonlyMap<string, string>;
  private readonly tsAliases: readonly { readonly prefix: string; readonly targetDir: string }[];
  private readonly pySourceRoots: readonly string[];

  constructor(files: readonly SourceFileInput[], opts: TypeIndexOptions = {}) {
    this.knownFiles = new Set(files.map((f) => normalizePosix(f.path)));
    this.pkgEntries = opts.packageEntrypoints ?? new Map();
    this.tsAliases = opts.tsPathAliases ?? [];
    this.pySourceRoots = [...new Set([...(opts.pySourceRoots ?? []), ...inferImplicitPyRoots(files)])];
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
    if (normFrom.endsWith(".py")) {
      return resolvePySpecifier(normFrom, spec, this.knownFiles, this.pySourceRoots);
    }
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

  resolveSymbol(fromFile: string, name: string, visited: Set<string> = new Set(), depth = 0): TypeResolveResult {
    const norm = normalizePosix(fromFile);
    const key = `sym:${norm}#${name}`;
    if (visited.has(key) || depth > MAX_REEXPORT_DEPTH) {
      return { ok: false, reason: "cycle", detail: `alias/import cycle resolving '${name}' in ${norm}` };
    }
    visited.add(key);

    const table = this.tables.get(norm);
    if (!table) return { ok: false, reason: "unresolvable", detail: `unknown file ${norm}` };

    if (name.includes(".")) {
      const [ns, ...rest] = name.split(".");
      const member = rest.join(".");
      const imp = table.imports.find((i) => i.local === ns && i.imported === "*");
      if (!imp) return { ok: false, reason: "unresolvable", detail: `namespace '${ns}' is not imported in ${norm}` };
      const target = this.resolveSpecifier(norm, imp.from);
      if (!target) return { ok: false, reason: "unresolvable", detail: `cannot resolve module '${imp.from}' from ${norm}` };
      return this.resolveExport(target, member, new Set(visited), depth + 1);
    }

    const local = table.decls.get(name);
    if (local) return { ok: true, entry: local };

    const localAlias = table.localExports.find((e) => e.exported === name && e.local !== name);
    if (localAlias) return this.resolveSymbol(norm, localAlias.local, visited, depth + 1);

    const imp = table.imports.find((i) => i.local === name && i.imported !== "*");
    if (imp) {
      const target = this.resolveSpecifier(norm, imp.from);
      if (!target) return { ok: false, reason: "unresolvable", detail: `cannot resolve module '${imp.from}' for type '${name}' in ${norm}` };
      return this.resolveExport(target, imp.imported, new Set(visited), depth + 1);
    }

    let sawCycle: TypeResolveResult | null = null;
    for (const star of table.imports) {
      if (star.local !== "*" || star.imported !== "*") continue;
      const target = this.resolveSpecifier(norm, star.from);
      if (!target) continue;
      const res = this.resolveExport(target, name, new Set(visited), depth + 1);
      if (res.ok) return res;
      if (res.reason === "cycle") sawCycle = res;
    }
    return sawCycle ?? { ok: false, reason: "unresolvable", detail: `type '${name}' has no @pragma:obj/@pragma:wire declaration or import in ${norm}` };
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
