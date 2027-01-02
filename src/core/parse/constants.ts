/**
 * The names a TypeScript file binds to values: which name a call is assigned to, and what
 * a constant passed by name (`calls: handlers`, `doors.rpc`) was declared as. Zero I/O.
 */

import { objMember, readExpr, type StaticExpr } from "./expr-eval";
import type { LexTok } from "./lex";
import type { FileImport, FileReExport, LocalExportAlias } from "./module-edges";
import { TokenCursor } from "./static-value";

const OPENERS = new Set(["(", "[", "{", "<"]);
const CLOSERS = new Set([")", "]", "}", ">"]);
const BINDERS = new Set(["const", "let", "var", "static", "readonly", "public", "private", "protected"]);
/** No real annotation is longer; bounds the walk on hostile input. */
const MAX_ANNOTATION_TOKENS = 200;

/** The name a value starting at `at` is bound to: `x =`, `key:`, or `const x: Type =`. */
export function bindingSymbolBefore(toks: readonly LexTok[], at: number): string {
  const a = toks[at - 1];
  const b = toks[at - 2];
  if (a?.kind !== "punct" || (a.value !== "=" && a.value !== ":")) return "";
  if (a.value === "=") {
    let depth = 0;
    for (let k = at - 2; k >= Math.max(1, at - MAX_ANNOTATION_TOKENS); k--) {
      const t = toks[k]!;
      if (t.kind !== "punct") continue;
      if (CLOSERS.has(t.value)) depth++;
      else if (OPENERS.has(t.value)) {
        if (depth-- === 0) break;
      } else if (depth === 0 && (t.value === "=" || t.value === ";" || t.value === ",")) break;
      else if (depth === 0 && t.value === ":" && BINDERS.has(toks[k - 2]?.value ?? "")) return toks[k - 1]!.value;
    }
  }
  return b?.kind === "ident" ? b.value : "";
}

export interface ConstantDecl {
  readonly expr: StaticExpr;
  /** Lines of the block that declares it; the whole file at top level. */
  readonly from: number;
  readonly to: number;
}

/** Moves past a type annotation to its `=`; false when the declaration has no initializer. */
function skipAnnotation(c: TokenCursor): boolean {
  for (let depth = 0; c.peek() !== undefined; c.pos++) {
    const t = c.peek()!;
    if (t.kind !== "punct") continue;
    if (OPENERS.has(t.value)) depth++;
    else if (CLOSERS.has(t.value)) depth--;
    else if (depth === 0 && t.value === "=") return true;
    else if (depth === 0 && t.value === ";") return false;
  }
  return false;
}

/** Every `const` / `let` / `var` / `function` of a file, with the block each is visible in. */
export function collectConstants(toks: readonly LexTok[]): Map<string, ConstantDecl[]> {
  const out = new Map<string, ConstantDecl[]>();
  const blocks: { from: number; to: number }[] = [{ from: 0, to: Number.MAX_SAFE_INTEGER }];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind === "punct" && t.value === "{") blocks.push({ from: t.line, to: Number.MAX_SAFE_INTEGER });
    else if (t.kind === "punct" && t.value === "}" && blocks.length > 1) blocks.pop()!.to = t.line;
    if (t.kind !== "ident" || toks[i + 1]?.kind !== "ident") continue;
    const isFunction = t.value === "function";
    if (!isFunction && t.value !== "const" && t.value !== "let" && t.value !== "var") continue;
    const c = new TokenCursor(toks, isFunction ? i : i + 2);
    if (!isFunction) {
      if (c.isPunct(":") && !skipAnnotation(c)) continue;
      if (!c.isPunct("=")) continue;
      c.pos++;
    }
    const expr = readExpr(c);
    // An overload signature has no body and reads as no function.
    if (isFunction && expr.t !== "fn") continue;
    const name = toks[i + 1]!.value;
    const block = blocks[blocks.length - 1]!;
    // `block` is shared so that its closing line, not yet read, reaches every declaration in it.
    const decl: ConstantDecl = { expr, get from() { return block.from; }, get to() { return block.to; } };
    const known = out.get(name);
    if (known) known.push(decl);
    else out.set(name, [decl]);
  }
  return out;
}

export interface ConstantTable {
  readonly constants?: ReadonlyMap<string, readonly ConstantDecl[]>;
  readonly imports: readonly FileImport[];
  readonly reExports: readonly FileReExport[];
  readonly localExports: readonly LocalExportAlias[];
}

export interface ConstantScope {
  table(file: string): ConstantTable | undefined;
  resolveSpecifier(from: string, spec: string): string | null;
}

/** `unresolved`: declared or imported, but not readable. `null`: a parameter or member nothing declares. */
export type ConstantRef = { readonly expr: StaticExpr; readonly file: string } | "unresolved" | null;

const MAX_HOPS = 16;

/** What `name` (possibly `a.b.c`) was declared as, as seen from `line` of `file`. Without a line, top level only. */
export function resolveConstant(scope: ConstantScope, file: string, name: string, line?: number, hops = 0): ConstantRef {
  const table = scope.table(file);
  const [root, ...members] = name.split(".") as [string, ...string[]];
  if (!table || root === "this") return null;
  if (hops > MAX_HOPS) return "unresolved";
  const follow = (spec: string, target: string): ConstantRef => {
    const next = scope.resolveSpecifier(file, spec);
    return (next ? resolveConstant(scope, next, target, undefined, hops + 1) : null) ?? "unresolved";
  };

  const namespace = table.imports.find((i) => i.local === root && i.imported === "*");
  if (namespace) return members.length > 0 ? follow(namespace.from, members.join(".")) : "unresolved";

  let ref: ConstantRef = null;
  const visible = (table.constants?.get(root) ?? []).filter((d) => (line === undefined ? d.from === 0 : d.from <= line && line <= d.to));
  if (visible.length > 0) {
    const innermost = Math.max(...visible.map((d) => d.from));
    const [first, ...others] = visible.filter((d) => d.from === innermost);
    if (others.length > 0) return "unresolved";
    const { expr } = first!;
    ref = expr.t === "ident" && expr.name !== root ? resolveConstant(scope, file, expr.name, line, hops + 1) : { expr, file };
  } else {
    const renamed = table.localExports.find((e) => e.exported === root && e.local !== root);
    const imported = table.imports.find((i) => i.local === root);
    const reExported = table.reExports.find((r) => r.exported === root);
    if (renamed) ref = resolveConstant(scope, file, renamed.local, undefined, hops + 1);
    else if (imported) ref = follow(imported.from, imported.imported);
    else if (reExported) ref = follow(reExported.from, reExported.local);
    else {
      for (const star of table.reExports) {
        const next = star.exported === "*" ? scope.resolveSpecifier(file, star.from) : null;
        if (next) ref ??= resolveConstant(scope, next, root, undefined, hops + 1);
      }
    }
  }

  for (const member of members) {
    if (ref === null || ref === "unresolved") return ref;
    const value: StaticExpr | undefined = objMember(ref.expr, member);
    if (!value) return "unresolved";
    ref = value.t === "ident" ? (resolveConstant(scope, ref.file, value.name, value.line, hops + 1) ?? "unresolved") : { expr: value, file: ref.file };
  }
  return ref;
}
