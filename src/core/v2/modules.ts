/** Finds the declaration an import names, in the files of the repository. Read from tokens alone. */

import type { LexTok } from "../parse/lex";
import { extractModuleEdges } from "../parse/module-edges";
import type { SourceUnit } from "./ir";
import { dirName } from "./paths";
import { Scopes, type Decl } from "./scopes";

/** The file a relative specifier names, or undefined for a package and for a file that is not there. */
export function relativeModule(path: string, from: string, has: (path: string) => boolean): string | undefined {
  if (!from.startsWith(".")) return undefined;
  const parts = dirName(path).split("/").filter(Boolean);
  for (const part of from.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  const base = parts.join("/");
  const stem = base.replace(/\.([cm]?)[jt]sx?$/, "");
  return [base, ...["ts", "tsx", "mts", "cts", "js", "jsx", "mjs"].flatMap((x) => [`${stem}.${x}`, `${base}.${x}`]), `${base}/index.ts`, `${base}/index.tsx`].find(has);
}

const word = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "ident" && (values.length === 0 || values.includes(t.value));
/** Words between `export` and the keyword that declares a name. */
const BEFORE_DECL = new Set(["abstract", "async", "declare", "default"]);

export class SourceFile {
  readonly scopes: Scopes;
  /** Local name by exported name. An anonymous default export is absent. */
  readonly exports: ReadonlyMap<string, string>;

  constructor(readonly path: string, readonly toks: readonly LexTok[]) {
    this.scopes = new Scopes(toks);
    const out = new Map<string, string>();
    for (const d of this.scopes.decls) {
      if (d.at < 0 || d.kind === "param" || d.scope.from !== 0) continue;
      let i = d.at - 2;
      while (word(toks[i]) && BEFORE_DECL.has(toks[i]!.value)) i--;
      if (word(toks[i], "export")) out.set(word(toks[i + 1], "default") ? "default" : d.name, d.name);
    }
    toks.forEach((t, i) => {
      if (word(t, "export") && word(toks[i + 1], "default") && word(toks[i + 2]) && this.scopes.find(toks[i + 2]!.value, i)) out.set("default", toks[i + 2]!.value);
    });
    for (const e of extractModuleEdges(toks).localExports) out.set(e.exported, e.local);
    this.exports = out;
  }
}

export interface Found {
  readonly file: SourceFile;
  readonly decl: Decl;
}

/** Re-exports followed from one import. */
const MAX_HOPS = 8;

export class Modules {
  private readonly units: ReadonlyMap<string, SourceUnit>;
  private readonly files = new Map<string, SourceFile>();
  private byExport: Map<string, string[]> | undefined;

  constructor(private readonly sources: readonly SourceUnit[]) {
    this.units = new Map(sources.map((s) => [s.path, s]));
  }

  file(path: string): SourceFile | undefined {
    const toks = this.units.get(path)?.toks;
    if (!toks) return undefined;
    const known = this.files.get(path) ?? new SourceFile(path, toks);
    this.files.set(path, known);
    return known;
  }

  /** What `name` at `pos`, or `name.member` for a namespace import, is declared as, through imports. An import that leaves the repository is undefined. */
  declOf(file: SourceFile, name: string, pos: number, member?: string): Found | undefined {
    const decl = file.scopes.find(name, pos);
    if (!decl) return undefined;
    if (!decl.imported) return { file, decl };
    const wanted = decl.imported.name === "*" ? member : decl.imported.name;
    return wanted === undefined ? undefined : this.exported(file.path, decl.imported.from, wanted);
  }

  /** The declaration behind the export `name` of the module `from`, imported by the file at `path`. */
  exported(path: string, from: string, name: string, hops = 0): Found | undefined {
    const target = from.startsWith(".") ? relativeModule(path, from, (p) => this.units.has(p)) : this.packageFile(name);
    const file = target === undefined || hops > MAX_HOPS ? undefined : this.file(target);
    if (!file) return undefined;
    const local = file.exports.get(name);
    if (local !== undefined) return this.declOf(file, local, file.toks.length - 1);
    for (const e of extractModuleEdges(file.toks).reExports) {
      if (e.exported !== name && e.exported !== "*") continue;
      const found = this.exported(file.path, e.from, e.exported === "*" ? name : e.local, hops + 1);
      if (found) return found;
    }
    return undefined;
  }

  /** A workspace package is not resolved by name, so its export counts only when one file in the repository declares it. */
  private packageFile(name: string): string | undefined {
    if (!this.byExport) {
      this.byExport = new Map();
      for (const { path, toks } of this.sources) {
        toks?.forEach((t, i) => {
          if (!word(t, "class", "const", "function")) return;
          let k = i - 1;
          while (word(toks[k]) && BEFORE_DECL.has(toks[k]!.value)) k--;
          const declared = toks[i + 1]?.value;
          if (!word(toks[k], "export") || !word(toks[i + 1]) || declared === undefined) return;
          const at = this.byExport!.get(declared);
          if (at) at.push(path);
          else this.byExport!.set(declared, [path]);
        });
      }
    }
    const files = this.byExport.get(name);
    return files?.length === 1 ? files[0] : undefined;
  }
}
