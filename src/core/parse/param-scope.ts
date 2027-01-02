/**
 * Parameter binding extraction for TypeScript functions, arrows, and methods, so a
 * parameter shadowing a module constant resolves as a parameter instead of reading
 * the outer constant. Zero I/O.
 */

import { readExpr } from "./expr-eval";
import type { LexTok } from "./lex";
import { TokenCursor } from "./static-value";

export const OPENERS = new Set(["(", "[", "{", "<"]);
export const CLOSERS = new Set([")", "]", "}", ">"]);
const DEFAULT_END = new Set([","]);
const PARAM_TYPE_END = new Set([",", "="]);
export const ARROW_RET_END = new Set(["=>", ";", ","]);
export const FN_RET_END = new Set(["{", ";", ","]); // "{" stops at the function body unless isTypeObjectBrace sees type position
const TYPE_BRACE_PREV_PUNCT = new Set([":", "|", "&", "?", "=>"]);
const TYPE_BRACE_PREV_KW = new Set(["is", "keyof", "extends", "readonly"]);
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

/** True when a depth-0 `{` in a function return type opens an object type literal, not the body. */
function isTypeObjectBrace(c: TokenCursor): boolean {
  const prev = c.peek(-1);
  if (prev?.kind === "punct") return TYPE_BRACE_PREV_PUNCT.has(prev.value);
  return prev?.kind === "ident" && TYPE_BRACE_PREV_KW.has(prev.value) && !(prev.value === "is" && c.isPunct(":", -2));
}

/** True when `)` at `closePos` closes a TS function-type parameter list rather than a parenthesized type. */
function isFnParamListBefore(toks: readonly LexTok[], closePos: number): boolean {
  let depth = 0;
  let openPos = -1;
  for (let i = closePos - 1; i >= 0; i--) {
    const t = toks[i]!;
    if (t.kind !== "punct") continue;
    if (CLOSERS.has(t.value)) depth++;
    else if (OPENERS.has(t.value)) {
      if (depth === 0) {
        openPos = t.value === "(" ? i : -1;
        break;
      }
      depth--;
    }
  }
  if (openPos < 0) return false;
  if (openPos + 1 === closePos) return true;
  for (let i = openPos + 1, d = 0; i < closePos; i++) {
    const t = toks[i]!;
    if (t.kind === "punct") {
      if (OPENERS.has(t.value)) { d++; continue; }
      if (CLOSERS.has(t.value)) { d--; continue; }
      if (d !== 0) continue;
      if (t.value === "..." || t.value === "," || t.value === ":") return true;
      if (t.value === "?") {
        const next = toks[i + 1];
        return next?.kind === "punct" && (next.value === ":" || next.value === "," || next.value === ")");
      }
      if (t.value === "|" || t.value === "&") return false;
    } else if (d === 0 && t.kind === "ident" && t.value === "extends") {
      return false;
    }
  }
  return false;
}

/** Moves past a type annotation until a depth-0 closer or token in `stop`; returns that token or undefined at EOF. */
export function skipTypeUntil(c: TokenCursor, stop: ReadonlySet<string>): LexTok | undefined {
  for (let depth = 0; c.peek() !== undefined; c.pos++) {
    const t = c.peek()!;
    if (t.kind !== "punct") continue;
    if (t.value === "{" && depth === 0 && stop.has("{") && !isTypeObjectBrace(c)) return t;
    if (OPENERS.has(t.value)) depth++;
    else if (CLOSERS.has(t.value)) {
      if (depth === 0) return t;
      depth--;
    } else if (depth === 0 && stop.has(t.value)) {
      if (t.value === "=>" && c.isPunct(")", -1) && isFnParamListBefore(c.toks, c.pos - 1)) continue;
      return t;
    }
  }
  return undefined;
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
      skipTypeUntil(c, PARAM_TYPE_END);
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
    skipTypeUntil(c, arrow ? ARROW_RET_END : FN_RET_END);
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
