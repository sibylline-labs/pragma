/**
 * Static Export Type Index (O(files), pure AST/lexer, zero `tsc`, zero I/O).
 * Joins the per-language file indexes (`ts-index.ts`, `py-index.ts`) and
 * follows `import` / `export ... from` chains per file with a strict cycle cap.
 */

import { resolveBoundaryTypeExpr, type BoundaryTypeResolution } from "./boundary-types";
import { resolveConstant, type ConstantDecl, type ConstantRef } from "./constants";
import { indexPyFile, resolvePySpecifier } from "./py-index";
import { objStateSrn } from "./srn-expr";
import { indexTsFile, type DescriptorAlias } from "./ts-index";
import type { FileImport, FileReExport, LocalExportAlias } from "./ts-types";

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
  /** The payload type of a concrete `EnvelopeOf` alias, as written in `file`. */
  readonly payload?: string;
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
  readonly aliases?: readonly DescriptorAlias[];
  /** Resolved aliases. TypeScript keeps types apart from values, so one may share a constant's name. */
  readonly types?: Map<string, TypeIndexEntry>;
  /** Door constants; null when the file gives two doors one name. */
  readonly doors?: ReadonlyMap<string, string | null>;
  readonly constants?: ReadonlyMap<string, readonly ConstantDecl[]>;
  readonly imports: readonly FileImport[];
  readonly reExports: readonly FileReExport[];
  readonly localExports: readonly LocalExportAlias[];
}

/** What a name is looked up as. */
type NameSpace = "value" | "type";

function declOf(table: FileTypeTable, name: string, space: NameSpace): TypeIndexEntry | undefined {
  return (space === "type" ? table.types?.get(name) : undefined) ?? table.decls.get(name);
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
  private readonly services = new Map<string, string>();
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
      this.services.set(norm, f.service);
      this.tables.set(norm, f.lang === "py" ? indexPyFile({ ...f, path: norm }) : indexTsFile({ ...f, path: norm }));
    }
    for (const [file, table] of this.tables) for (const alias of table.aliases ?? []) this.addAlias(file, table, alias);
  }

  private addAlias(file: string, table: FileTypeTable, { symbol, line, descriptor, state, payload, generic }: DescriptorAlias): void {
    const kind = state === undefined ? "wire" : "obj";
    const res = this.resolveSymbol(file, descriptor);
    if (!res.ok || res.entry.kind !== kind) return;
    const srn = state === undefined ? res.entry.srn : objStateSrn(res.entry.srn, state);
    if (srn) table.types?.set(symbol, { kind, srn, file, line, symbol, ...(generic ? { generic } : {}), ...(payload ? { payload } : {}) });
  }

  /** Every object and envelope entry. Doors reach the graph through their own declarations. */
  allEntries(): TypeIndexEntry[] {
    return [...this.tables.values()].flatMap((t) => [...t.decls.values(), ...(t.types?.values() ?? [])]);
  }

  /** The door constant `name` refers to in `file`, following imports. */
  resolveDoor(file: string, name: string): string | null {
    return this.doorIn(normalizePosix(file), name, 0);
  }

  private doorIn(file: string, name: string, depth: number): string | null {
    const table = this.tables.get(file);
    if (!table || depth > MAX_REEXPORT_DEPTH) return null;
    const follow = (from: string, target: string): string | null => {
      const next = this.resolveSpecifier(file, from);
      return next ? this.doorIn(next, target, depth + 1) : null;
    };
    const [root, member] = name.split(".");
    const ns = member ? table.imports.find((i) => i.local === root && i.imported === "*") : undefined;
    if (member) return ns ? follow(ns.from, member) : null;
    const own = table.doors?.get(name);
    if (own !== undefined) return own;
    const renamed = table.localExports.find((e) => e.exported === name && e.local !== name);
    if (renamed) return this.doorIn(file, renamed.local, depth + 1);
    const imp = table.imports.find((i) => i.local === name) ?? table.reExports.find((r) => r.exported === name);
    if (imp) return follow(imp.from, "imported" in imp ? imp.imported : imp.local);
    for (const star of table.reExports) {
      const hit = star.exported === "*" ? follow(star.from, name) : null;
      if (hit) return hit;
    }
    return null;
  }

  /** What the constant `name` was declared as, seen from `line` of `file`. */
  resolveConstant(file: string, name: string, line: number, isRef?: (name: string, file: string) => boolean): ConstantRef {
    const scope = { table: (f: string) => this.tables.get(f), resolveSpecifier: (f: string, s: string) => this.resolveSpecifier(f, s) };
    return resolveConstant(scope, normalizePosix(file), name, line, isRef);
  }

  serviceOf = (file: string): string => this.services.get(file) ?? "";

  /** True for a name two doors of `file` share. */
  mayNameDoor(file: string, name: string): boolean {
    return this.tables.get(normalizePosix(file))?.doors?.has(name) === true;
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

  resolveSymbol(fromFile: string, name: string, space: NameSpace = "value", visited: Set<string> = new Set(), depth = 0): TypeResolveResult {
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
      return this.resolveExport(target, member, space, new Set(visited), depth + 1);
    }

    const local = declOf(table, name, space);
    if (local) return { ok: true, entry: local };

    const localAlias = table.localExports.find((e) => e.exported === name && e.local !== name);
    if (localAlias) return this.resolveSymbol(norm, localAlias.local, space, visited, depth + 1);

    const imp = table.imports.find((i) => i.local === name && i.imported !== "*");
    if (imp) {
      const target = this.resolveSpecifier(norm, imp.from);
      if (!target) return { ok: false, reason: "unresolvable", detail: `cannot resolve module '${imp.from}' for type '${name}' in ${norm}` };
      return this.resolveExport(target, imp.imported, space, new Set(visited), depth + 1);
    }

    let sawCycle: TypeResolveResult | null = null;
    for (const star of table.imports) {
      if (star.local !== "*" || star.imported !== "*") continue;
      const target = this.resolveSpecifier(norm, star.from);
      if (!target) continue;
      const res = this.resolveExport(target, name, space, new Set(visited), depth + 1);
      if (res.ok) return res;
      if (res.reason === "cycle") sawCycle = res;
    }
    return sawCycle ?? { ok: false, reason: "unresolvable", detail: `type '${name}' has no @pragma:obj/@pragma:wire declaration or import in ${norm}` };
  }

  private resolveExport(file: string, name: string, space: NameSpace, visited: Set<string>, depth: number): TypeResolveResult {
    const key = `${file}#${name}`;
    if (visited.has(key) || depth > MAX_REEXPORT_DEPTH) {
      return { ok: false, reason: "cycle", detail: `re-export cycle or depth limit resolving '${name}' in ${file}` };
    }
    visited.add(key);

    const table = this.tables.get(file);
    if (!table) return { ok: false, reason: "unresolvable", detail: `missing module ${file}` };
    const direct = declOf(table, name, space);
    if (direct) return { ok: true, entry: direct };

    const alias = table.localExports.find((e) => e.exported === name);
    if (alias) {
      const localDecl = declOf(table, alias.local, space);
      if (localDecl) return { ok: true, entry: localDecl };
      const imp = table.imports.find((i) => i.local === alias.local);
      if (imp) {
        const target = this.resolveSpecifier(file, imp.from);
        if (target) return this.resolveExport(target, imp.imported, space, visited, depth + 1);
      }
    }
    for (const re of table.reExports) {
      if (re.exported === name) {
        const target = this.resolveSpecifier(file, re.from);
        if (!target) return { ok: false, reason: "unresolvable", detail: `unresolved re-export '${re.from}' in ${file}` };
        return this.resolveExport(target, re.local, space, visited, depth + 1);
      }
    }
    let sawCycle: TypeResolveResult | null = null;
    for (const re of table.reExports) {
      if (re.exported !== "*") continue;
      const target = this.resolveSpecifier(file, re.from);
      if (!target) continue;
      const res = this.resolveExport(target, name, space, new Set(visited), depth + 1);
      if (res.ok) return res;
      if (res.reason === "cycle") sawCycle = res;
    }
    return sawCycle ?? { ok: false, reason: "unresolvable", detail: `export '${name}' not found in ${file}` };
  }

  resolveBoundaryType(fromFile: string, rawType: string): BoundaryTypeResolution {
    return resolveBoundaryTypeExpr((f, n) => this.resolveSymbol(f, n, "type"), fromFile, rawType);
  }
}
