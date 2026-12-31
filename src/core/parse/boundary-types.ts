/**
 * Boundary type-expression resolver: unwraps `Promise<...>`, `Effect.Effect<A, E, R>`,
 * arrays, unions, and registered `@pragma:wire` envelopes to extract `@pragma:obj` SRNs
 * and detect untyped or unresolvable boundary signatures. Zero I/O.
 */

import {
  parseBracketGeneric,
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
  | { readonly ok: true; readonly entry: { readonly kind: "obj" | "wire"; readonly srn: string; readonly file: string; readonly generic?: boolean; readonly payload?: string } }
  | { readonly ok: false; readonly reason: "cycle" | "unresolvable"; readonly detail: string };

const WRAPPER_GENERICS = new Set([
  "Promise", "PromiseLike", "Effect", "Effect.Effect", "Array", "ReadonlyArray",
  "Set", "ReadonlySet", "Iterable", "AsyncIterable", "Iterator", "AsyncIterator",
  "Generator", "AsyncGenerator", "Readonly", "Partial", "Required", "Awaited",
  "list", "List", "Sequence", "MutableSequence", "Collection", "set", "frozenset", "FrozenSet",
  "Optional", "Awaitable", "Annotated",
]);

const UNTYPED_MAP_GENERICS = new Set(["Record", "dict", "Dict", "Mapping", "MutableMapping", "defaultdict", "OrderedDict"]);
const MULTI_ARM_GENERICS = new Set(["Union", "tuple", "Tuple"]);

/** A type nested deeper than this is reported as untyped rather than read. */
const MAX_TYPE_NESTING = 12;

const stripTypingPrefix = (name: string): string =>
  name.replace(/^(?:typing|typing_extensions|collections\.abc)\./, "");

export function resolveBoundaryTypeExpr(
  lookup: SymbolLookup,
  fromFile: string,
  rawType: string,
): BoundaryTypeResolution {
  const objects = new Set<string>();
  const envelopes = new Set<string>();
  const untyped = new Set<string>();
  const unresolved: { name: string; reason: "cycle" | "unresolvable"; detail: string }[] = [];

  const visit = (expr: string, depth: number, from = fromFile): void => {
    if (depth > MAX_TYPE_NESTING) {
      untyped.add(expr.trim());
      return;
    }
    let s = expr.trim().replace(/^readonly\s+/, "");
    while ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      s = s.slice(1, -1).trim();
    }
    while (s.startsWith("(") && s.endsWith(")")) s = s.slice(1, -1).trim();
    while (s.endsWith("[]")) s = s.slice(0, -2).trim();
    if (!s || s === "..." || VOID_LIKE_TYPES.has(s) || VOID_LIKE_TYPES.has(stripTypingPrefix(s))) return;

    const arms = splitTopLevel(s, "|");
    if (arms.length > 1) {
      for (const arm of arms) visit(arm, depth + 1, from);
      return;
    }
    if (s.startsWith("{")) {
      untyped.add(s);
      return;
    }

    const gen = parseBracketGeneric(s) ?? parseGenericType(s);
    if (gen) {
      const normBase = stripTypingPrefix(gen.base);
      if (UNTYPED_MAP_GENERICS.has(normBase)) {
        untyped.add(s);
        return;
      }
      if (MULTI_ARM_GENERICS.has(normBase)) {
        for (const arg of gen.args) visit(arg, depth + 1, from);
        return;
      }
      if (normBase === "Coroutine") {
        const retArg = gen.args.length >= 3 ? gen.args[2] : gen.args[0];
        if (retArg) visit(retArg, depth + 1, from);
        return;
      }
      const resolvedBase = lookup(from, gen.base);
      if (resolvedBase.ok) {
        if (resolvedBase.entry.kind === "wire") {
          envelopes.add(resolvedBase.entry.srn);
          if (gen.args[0]) visit(gen.args[0], depth + 1, from);
          return;
        }
        objects.add(resolvedBase.entry.srn);
        return;
      }
      if (WRAPPER_GENERICS.has(normBase)) {
        if (gen.args[0]) visit(gen.args[0], depth + 1, from);
        return;
      }
      unresolved.push({ name: gen.base, reason: resolvedBase.reason, detail: resolvedBase.detail });
      return;
    }

    const normBare = stripTypingPrefix(s);
    if (UNTYPED_BOUNDARY_NAMES.has(s) || UNTYPED_BOUNDARY_NAMES.has(normBare) || PRIMITIVE_SCALAR_TYPES.has(s)) {
      untyped.add(s);
      return;
    }
    const res = lookup(from, s);
    if (res.ok) {
      if (res.entry.kind === "obj") {
        objects.add(res.entry.srn);
      } else if (res.entry.generic) {
        untyped.add(s);
      } else {
        envelopes.add(res.entry.srn);
        if (res.entry.payload) visit(res.entry.payload, depth + 1, res.entry.file);
      }
    } else {
      unresolved.push({ name: s, reason: res.reason, detail: res.detail });
    }
  };

  visit(rawType, 0);
  return { objects: [...objects], envelopes: [...envelopes], untyped: [...untyped], unresolved };
}
