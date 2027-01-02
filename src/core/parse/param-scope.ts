/**
 * Parameter binding extraction for TypeScript functions, arrows, and methods, so a
 * parameter shadowing a module constant resolves as a parameter instead of reading
 * the outer constant. Zero I/O.
 */

import { readExpr } from "./expr-eval";
import type { LexTok } from "./lex";
import { TokenCursor } from "./static-value";

const OPENERS = new Set(["(", "[", "{", "<"]);
const CLOSERS = new Set([")", "]", "}", ">"]);
const DEFAULT_END = new Set([","]);
const TYPE_CLOSERS = new Set([",", ")", "="]);
/** No real pattern nests this far; bounds the recursion on hostile input. */
const MAX_PATTERN_DEPTH = 32;

export const CONTROL_WORDS = new Set(["if", "for", "while", "switch", "with", "catch", "function", "return", "throw", "else", "do", "try"]);
export const METHOD_PREFIXES = new Set(["async", "static", "public", "private", "protected", "override", "get", "set", "readonly", "abstract"]);

/** At the `{` or `[` of `{ a, b: c = d }` or `[e, ...f]`: the names it binds, moving past it. */
export function patternNames(c: TokenCursor, names: string[] = [], depth = 0): string[] {
  if (depth > MAX_PATTERN_DEPTH) {
    c.skipGroup();
    return names;
  }
  const object = c.isPunct("{");
  c.pos++;
  while (c.peek() !== undefined && !c.isPunct("}") && !c.isPunct("]")) {
    const t = c.peek()!;
    if (object && c.isPunct("[")) c.skipGroup(); // a computed key reads a name and binds none
    else if (c.isPunct("{") || c.isPunct("[")) patternNames(c, names, depth + 1);
    else if (c.isPunct("=")) { c.pos++; c.skipUntil(DEFAULT_END); }
    else if (c.isPunct(":")) {
      c.pos++;
      if (c.isPunct("{") || c.isPunct("[")) patternNames(c, names, depth + 1);
    } else {
      if (t.kind === "ident" && !c.isPunct(":", 1)) names.push(t.value);
      c.pos++;
    }
  }
  c.pos++;
  return names;
}

/** Moves past a parameter type annotation without stopping on nested `=>` arrows. */
function skipParamType(c: TokenCursor): void {
  for (let depth = 0; c.peek() !== undefined; c.pos++) {
    const t = c.peek()!;
    if (t.kind !== "punct") continue;
    if (OPENERS.has(t.value)) depth++;
    else if (CLOSERS.has(t.value)) {
      if (depth === 0) return;
      depth--;
    } else if (depth === 0 && TYPE_CLOSERS.has(t.value)) return;
  }
}

/** Reads binding names from `(...)`, plus `: <type>` ranges so nested function types don't shadow. */
export function readParamList(c: TokenCursor): { names: string[]; typeRanges: [number, number][] } | null {
  if (!c.isPunct("(")) return null;
  c.pos++;
  const names: string[] = [];
  const typeRanges: [number, number][] = [];
  while (c.peek() !== undefined && !c.isPunct(")")) {
    if (c.isPunct(",") || c.isPunct("...")) { c.pos++; continue; }
    if (c.isPunct("@")) {
      c.pos++;
      while (c.peek()?.kind === "ident" || c.isPunct(".")) c.pos++;
      if (c.isPunct("(")) c.skipGroup();
      continue;
    }
    if (c.isPunct("{") || c.isPunct("[")) patternNames(c, names);
    else if (c.peek()?.kind === "ident") { names.push(c.peek()!.value); c.pos++; }
    else return null;
    if (c.isPunct("?")) c.pos++;
    if (c.isPunct(":")) {
      const start = c.pos;
      c.pos++;
      skipParamType(c);
      typeRanges.push([start, c.pos]);
    }
    if (c.isPunct("=")) { c.pos++; c.skipUntil(DEFAULT_END); }
  }
  if (!c.isPunct(")")) return null;
  c.pos++;
  return { names, typeRanges };
}

/** Line span of a function or arrow body after `)` (or `=>`), or null for a TS function type annotation. */
export function fnBodySpan(c: TokenCursor, arrow: boolean): { from: number; to: number } | null {
  if (c.isPunct(":")) {
    c.pos++;
    for (let depth = 0; c.peek() !== undefined; c.pos++) {
      const t = c.peek()!;
      if (t.kind !== "punct") continue;
      if (OPENERS.has(t.value)) depth++;
      else if (CLOSERS.has(t.value)) { if (depth === 0) break; depth--; }
      else if (depth === 0 && (t.value === (arrow ? "=>" : "{") || t.value === ";" || t.value === ",")) break;
    }
  }
  if (arrow) {
    if (!c.isPunct("=>")) return null;
    const arrowLine = c.peek()!.line;
    c.pos++;
    if (c.isPunct("{")) {
      const from = c.peek()!.line;
      c.skipGroup();
      return { from, to: c.peek(-1)?.line ?? from };
    }
    readExpr(c);
    if (c.isPunct("=")) return null;
    return { from: arrowLine, to: c.peek(-1)?.line ?? arrowLine };
  }
  if (!c.isPunct("{")) return null;
  const from = c.peek()!.line;
  c.skipGroup();
  return { from, to: c.peek(-1)?.line ?? from };
}

/** True when a token sits before a method definition (`foo(a) {` or `async foo(a) {`). */
export function isMethodPrefix(prev: LexTok | undefined): boolean {
  return (
    !prev ||
    (prev.kind === "punct" && (prev.value === "{" || prev.value === "," || prev.value === ";" || prev.value === "}" || prev.value === "*")) ||
    (prev.kind === "ident" && METHOD_PREFIXES.has(prev.value))
  );
}
