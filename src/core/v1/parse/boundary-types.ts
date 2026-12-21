/**
 * Boundary type-expression resolver: unwraps `Promise<...>`, `Effect.Effect<A, E, R>`,
 * arrays, unions, and registered `@pragma:wire` envelopes to extract `@pragma:obj` SRNs
 * and detect untyped or unresolvable boundary signatures. Zero I/O.
 */

import {
  parseGenericType,
  PRIMITIVE_SCALAR_TYPES,
  splitTopLevel,
  UNTYPED_BOUNDARY_NAMES,
  VOID_LIKE_TYPES,
} from "./ts-types";

export interface BoundaryTypeResolution {
  readonly objects: readonly string[];
  readonly envelopes: readonly string[];
  readonly untyped: readonly string[];
  readonly unresolved: readonly { readonly name: string; readonly reason: "cycle" | "unresolvable"; readonly detail: string }[];
}

export type SymbolLookup = (
  fromFile: string,
  name: string,
) =>
  | { readonly ok: true; readonly entry: { readonly kind: "obj" | "wire"; readonly srn: string } }
  | { readonly ok: false; readonly reason: "cycle" | "unresolvable"; readonly detail: string };

const WRAPPER_GENERICS = new Set([
  "Promise", "PromiseLike", "Effect", "Effect.Effect", "Array", "ReadonlyArray",
  "Set", "ReadonlySet", "Iterable", "AsyncIterable", "Readonly", "Partial", "Required", "Awaited",
  "list", "List", "Sequence", "Optional", "Awaitable", "Coroutine",
]);

export function resolveBoundaryTypeExpr(
  lookup: SymbolLookup,
  fromFile: string,
  rawType: string,
): BoundaryTypeResolution {
  const objects = new Set<string>();
  const envelopes = new Set<string>();
  const untyped = new Set<string>();
  const unresolved: { name: string; reason: "cycle" | "unresolvable"; detail: string }[] = [];

  const visit = (expr: string, depth: number): void => {
    if (depth > 12) return;
    let s = expr.trim().replace(/^readonly\s+/, "");
    while (s.startsWith("(") && s.endsWith(")")) s = s.slice(1, -1).trim();
    while (s.endsWith("[]")) s = s.slice(0, -2).trim();
    if (!s || VOID_LIKE_TYPES.has(s)) return;

    const arms = splitTopLevel(s, "|");
    if (arms.length > 1) {
      for (const arm of arms) visit(arm, depth + 1);
      return;
    }
    if (s.startsWith("{")) {
      untyped.add(s);
      return;
    }

    const pyGen = /^([A-Za-z_][A-Za-z0-9_.]*)\[(.+)\]$/.exec(s);
    const gen = pyGen ? { base: pyGen[1]!, args: splitTopLevel(pyGen[2]!, ",") } : parseGenericType(s);
    if (gen) {
      if (gen.base === "Record" || gen.base === "dict" || gen.base === "Dict") {
        untyped.add(s);
        return;
      }
      const resolvedBase = lookup(fromFile, gen.base);
      if (resolvedBase.ok) {
        if (resolvedBase.entry.kind === "wire") {
          envelopes.add(resolvedBase.entry.srn);
          if (gen.args[0]) visit(gen.args[0], depth + 1);
          return;
        }
        objects.add(resolvedBase.entry.srn);
        return;
      }
      if (WRAPPER_GENERICS.has(gen.base)) {
        if (gen.args[0]) visit(gen.args[0], depth + 1);
        return;
      }
      unresolved.push({ name: gen.base, reason: resolvedBase.reason, detail: resolvedBase.detail });
      return;
    }

    if (UNTYPED_BOUNDARY_NAMES.has(s) || PRIMITIVE_SCALAR_TYPES.has(s)) {
      untyped.add(s);
      return;
    }
    const res = lookup(fromFile, s);
    if (res.ok) {
      if (res.entry.kind === "obj") objects.add(res.entry.srn);
      else envelopes.add(res.entry.srn);
    } else {
      unresolved.push({ name: s, reason: res.reason, detail: res.detail });
    }
  };

  visit(rawType, 0);
  return { objects: [...objects], envelopes: [...envelopes], untyped: [...untyped], unresolved };
}
