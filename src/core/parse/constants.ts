/**
 * The names a TypeScript file binds to values: which name a call is assigned to, and what
 * a constant passed by name (`calls: handlers`, `doors.rpc`) was declared as. Zero I/O.
 */

import { objMember, readExpr, type StaticExpr } from "./expr-eval";
import type { LexTok } from "./lex";
import type { FileImport, FileReExport, LocalExportAlias } from "./module-edges";
import { ARROW_RET_END, CLOSERS, CONTROL_WORDS, FN_RET_END, fnBodySpan, isMethodPrefix, OPENERS, patternNames, readParamList, skipTypeUntil } from "./param-scope";
import { TokenCursor } from "./static-value";

const ANNOTATION_END = new Set(["=", ";"]);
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
  /** Null for a destructured name or parameter: declared, so it shadows, but not readable. */
  readonly expr: StaticExpr | null;
  /** True for a parameter: shadows outer constants and resolves to `null` (not `"unresolved"`). */
  readonly param?: boolean;
  /** Lines of the block that declares it; the whole file at top level. */
  readonly from: number;
  readonly to: number;
}

/** Every `const` / `let` / `var` / `function` and parameter binding of a file, with the block each is visible in. */
export function collectConstants(toks: readonly LexTok[]): Map<string, ConstantDecl[]> {
  const out = new Map<string, ConstantDecl[]>();
  const blocks: { from: number; to: number }[] = [{ from: 0, to: Number.MAX_SAFE_INTEGER }];
  const typeRanges: [number, number][] = [];
  const inTypePos = (idx: number): boolean => typeRanges.some(([s, e]) => idx >= s && idx < e);
  const pushDecl = (name: string, decl: ConstantDecl): void => {
    const known = out.get(name);
    if (known) known.push(decl);
    else out.set(name, [decl]);
  };
  const declareParams = (names: readonly string[], span: { from: number; to: number } | null): void => {
    if (!span) return;
    for (const name of names) pushDecl(name, { expr: null, param: true, from: span.from, to: span.to });
  };
  const handledParamOpens = new Set<number>();
  const readHeader = (c: TokenCursor, arrow: boolean): void => {
    if (!arrow) handledParamOpens.add(c.pos);
    const p = readParamList(c);
    if (!p) return;
    const retStart = c.pos;
    if (c.isPunct(":")) {
      c.pos++;
      skipTypeUntil(c, arrow ? ARROW_RET_END : FN_RET_END);
    }
    const retEnd = c.pos;
    const span = fnBodySpan(c, arrow);
    if (!arrow || span) {
      typeRanges.push(...p.typeRanges);
      if (retEnd > retStart) typeRanges.push([retStart, retEnd]);
    }
    if (span) declareParams(p.names, span);
  };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind === "punct" && t.value === "{") blocks.push({ from: t.line, to: Number.MAX_SAFE_INTEGER });
    else if (t.kind === "punct" && t.value === "}" && blocks.length > 1) blocks.pop()!.to = t.line;
    if (inTypePos(i)) continue;
    const prev = toks[i - 1];
    if (t.kind === "punct" && t.value === "(") {
      if (!handledParamOpens.has(i)) readHeader(new TokenCursor(toks, i), true);
      continue;
    }
    const next = toks[i + 1];
    if (t.kind !== "ident" || !next) continue;
    if (next.kind === "punct" && next.value === "=>" && prev?.value !== "." && prev?.value !== "?.") {
      declareParams([t.value], fnBodySpan(new TokenCursor(toks, i + 1), true));
      continue;
    }
    if (isMethodPrefix(prev) && !CONTROL_WORDS.has(t.value) && (next.value === "(" || next.value === "<")) {
      const c = new TokenCursor(toks, i + 1);
      if ((!c.isPunct("<") || c.skipAngles()) && !handledParamOpens.has(c.pos)) readHeader(c, false);
    }
    const isFunction = t.value === "function";
    if (!isFunction && t.value !== "const" && t.value !== "let" && t.value !== "var") continue;
    const block = blocks[blocks.length - 1]!;
    // `block` is shared so that its closing line, not yet read, reaches every declaration in it.
    const declare = (name: string, expr: StaticExpr | null): void => {
      pushDecl(name, { expr, get from() { return block.from; }, get to() { return block.to; } });
    };
    if (next.kind === "punct" && (next.value === "{" || next.value === "[")) {
      // A loop head binds its names inside the loop, not in the block around it.
      const inLoopHead = toks[i - 1]?.value === "(" && (toks[i - 2]?.value === "for" || toks[i - 2]?.value === "await");
      if (!inLoopHead) for (const name of patternNames(new TokenCursor(toks, i + 1))) declare(name, null);
      continue;
    }
    let declName = next.kind === "ident" ? next.value : null;
    if (isFunction) {
      const fc = new TokenCursor(toks, i + 1);
      if (fc.isPunct("*")) fc.pos++;
      declName = fc.peek()?.kind === "ident" ? fc.peek()!.value : null;
      if (declName !== null) fc.pos++;
      if ((!fc.isPunct("<") || fc.skipAngles()) && !handledParamOpens.has(fc.pos)) readHeader(fc, false);
    }
    if (declName === null) continue;
    const c = new TokenCursor(toks, isFunction ? i : i + 2);
    if (!isFunction) {
      if (c.isPunct(":")) {
        const annotStart = c.pos;
        if (skipTypeUntil(c, ANNOTATION_END)?.value !== "=") continue;
        typeRanges.push([annotStart, c.pos]);
      }
      if (!c.isPunct("=")) continue;
      c.pos++;
    }
    const expr = readExpr(c);
    // An overload signature has no body and reads as no function.
    if (isFunction && expr.t !== "fn") continue;
    declare(declName, expr);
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
    const { expr, param } = first!;
    if (others.length === 0 && param) return null;
    if (others.length > 0 || !expr) return "unresolved";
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
