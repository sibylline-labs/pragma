/**
 * Pure static TypeScript expression and primitive-call reader over `lexTs` tokens.
 * Never evaluates or imports target code. Zero I/O.
 */

import { declarationsIn } from "../v2/named-calls";
import { bindingSymbolBefore } from "./constants";
import { literalOf, type LexTok } from "./lex";
import { readMemberPath, TokenCursor } from "./static-value";
import { readFnBlock, type FnBlock } from "./fn-block";
import { readObjExpr } from "./obj-expr";
import { readFnParams, readTypeArgs, readTypeText, tokensToTypeText, type FnParamSig } from "./fn-sig";
import { FN_RET_END, skipTypeUntil } from "./param-scope";

export type { FnBlock } from "./fn-block";
export type { FnParamSig } from "./fn-sig";
export type StaticExpr =
  | { readonly t: "str"; readonly v: string; readonly line: number }
  | { readonly t: "num"; readonly v: number; readonly line: number }
  | { readonly t: "bool"; readonly v: boolean; readonly line: number }
  | { readonly t: "null"; readonly line: number }
  | { readonly t: "ident"; readonly name: string; readonly line: number }
  | { readonly t: "arr"; readonly items: readonly StaticExpr[]; readonly line: number }
  | { readonly t: "obj"; readonly members: readonly StaticObjMember[]; readonly line: number }
  | { readonly t: "fn"; readonly params: readonly FnParamSig[]; readonly returnType: string | null; readonly body?: StaticExpr; readonly block?: FnBlock; readonly line: number }
  | {
      readonly t: "call";
      readonly callee: string;
      readonly typeArgs: readonly string[];
      readonly args: readonly StaticExpr[];
      readonly line: number;
    }
  /** `spread` is the operand of a `...x` item or member. */
  | { readonly t: "opaque"; readonly line: number; readonly spread?: StaticExpr };

export interface StaticObjMember {
  readonly key: string | null;
  readonly shorthand: boolean;
  readonly value: StaticExpr;
  readonly line: number;
  /** The source of a `[x]` key that is not a literal; `key` is then null. */
  readonly computed?: string;
}

export interface PrimitiveCallSite {
  readonly callee: string;
  readonly fullCallee: string;
  readonly line: number;
  readonly startPos: number;
  readonly endPos: number;
  readonly symbol: string;
  readonly typeArgs: readonly string[];
  readonly args: readonly StaticExpr[];
  /** `fn<T>()(...)`: `args` and `endPos` are the second call's. */
  readonly curried: boolean;
}

const VALUE_END = new Set([",", ";"]);
const CLOSERS = new Set([")", "]", "}"]);
const MAX_NESTED_SPREADS = 32; // bounds the recursion on hostile input
const STATEMENT_WORDS = new Set([
  "export", "import", "const", "let", "var", "type", "interface", "function", "class", "enum", "declare", "default",
]);

function isNewStatement(c: TokenCursor): boolean {
  const t = c.peek();
  const prev = c.peek(-1);
  return t !== undefined && prev !== undefined && t.line > prev.line && t.kind === "ident" && STATEMENT_WORDS.has(t.value);
}

/** Moves past a function body, reading what a block one returns. */
function skipFnBody(c: TokenCursor): { readonly block?: FnBlock } {
  if (c.isPunct("{")) return { block: readFnBlock(c) };
  c.skipUntil(VALUE_END);
  return {};
}

function tryReadFn(c: TokenCursor): StaticExpr | null {
  const start = c.pos;
  const line = c.peek()?.line ?? 0;
  if (c.isIdent("async")) c.pos++;
  const isFunctionKw = c.isIdent("function");
  if (isFunctionKw) {
    c.pos++;
    if (c.isPunct("*")) c.pos++;
    if (c.peek()?.kind === "ident") c.pos++;
  }
  if (c.isPunct("<")) c.skipAngles();
  if (!isFunctionKw && c.peek()?.kind === "ident" && c.peek(1)?.kind === "punct" && c.peek(1)!.value === "=>") {
    const paramName = c.peek()!.value;
    c.pos += 2;
    return { t: "fn", params: [{ name: paramName, typeText: null, line }], returnType: null, ...skipFnBody(c), line };
  }
  if (!c.isPunct("(")) { c.pos = start; return null; }
  const params = readFnParams(c);
  let returnType: string | null = null;
  if (c.isPunct(":")) {
    c.pos++;
    if (isFunctionKw) {
      const retStart = c.pos;
      skipTypeUntil(c, FN_RET_END);
      returnType = tokensToTypeText(c.toks.slice(retStart, c.pos)) || null;
    } else {
      returnType = readTypeText(c, new Set(["=>", "{"])) || null;
    }
  }
  if (!isFunctionKw && c.isPunct("=>")) {
    c.pos++;
    let body: StaticExpr | undefined;
    let rest: { readonly block?: FnBlock } = {};
    if (c.isPunct("(") && c.peek(1)?.kind === "punct" && c.peek(1)!.value === "{") {
      c.pos++;
      body = readExpr(c);
      if (c.isPunct(")")) c.pos++;
    } else {
      rest = skipFnBody(c);
    }
    return { t: "fn", params, returnType, ...(body ? { body } : {}), ...rest, line };
  }
  if (isFunctionKw && c.isPunct("{")) {
    return { t: "fn", params, returnType, block: readFnBlock(c), line };
  }
  c.pos = start;
  return null;
}

export function readExprArgs(c: TokenCursor): StaticExpr[] {
  c.pos++;
  const args: StaticExpr[] = [];
  while (c.peek() !== undefined && !c.isPunct(")")) {
    if (c.isPunct(",")) { c.pos++; continue; }
    args.push(readExpr(c));
    if (!c.isPunct(",") && !c.isPunct(")")) c.skipUntil(VALUE_END);
  }
  if (c.isPunct(")")) c.pos++;
  return args;
}

/** At `...`: the operand, kept so a constant it names can be expanded. */
export function readSpread(c: TokenCursor): StaticExpr {
  const line = c.peek()!.line;
  c.pos++;
  c.spreadDepth++;
  const spread: StaticExpr = c.spreadDepth > MAX_NESTED_SPREADS ? { t: "opaque", line } : readExpr(c);
  c.spreadDepth--;
  c.skipUntil(VALUE_END);
  return { t: "opaque", line, spread };
}

export function readExpr(c: TokenCursor): StaticExpr {
  const t = c.peek();
  const line = t?.line ?? 0;
  if (t === undefined) return { t: "opaque", line };

  const fn = tryReadFn(c);
  if (fn !== null) return fn;

  let value: StaticExpr = { t: "opaque", line };
  const lit = literalOf(t);
  if (lit !== null) {
    c.pos++;
    value = { t: "str", v: lit, line };
  } else if (t.kind === "number") {
    c.pos++;
    const num = Number(t.value.replace(/_/g, ""));
    value = Number.isFinite(num) ? { t: "num", v: num, line } : { t: "opaque", line };
  } else if (t.kind === "ident" && (t.value === "true" || t.value === "false")) {
    c.pos++;
    value = { t: "bool", v: t.value === "true", line };
  } else if (t.kind === "ident" && t.value === "null") {
    c.pos++;
    value = { t: "null", line };
  } else if (t.kind === "punct" && t.value === "[") {
    c.pos++;
    const items: StaticExpr[] = [];
    while (c.peek() !== undefined && !c.isPunct("]")) {
      if (c.isPunct(",")) { c.pos++; continue; }
      if (c.isPunct("...")) {
        items.push(readSpread(c));
        continue;
      }
      items.push(readExpr(c));
      if (!c.isPunct(",") && !c.isPunct("]")) c.skipUntil(VALUE_END);
    }
    if (c.isPunct("]")) c.pos++;
    value = { t: "arr", items, line };
  } else if (t.kind === "punct" && t.value === "{") {
    value = readObjExpr(c);
  } else if (t.kind === "ident") {
    const parts = [t.value];
    c.pos++;
    readMemberPath(c, parts);
    const typeArgs = c.isPunct("<") ? (readTypeArgs(c) ?? []) : [];
    if (c.isPunct("(")) {
      value = { t: "call", callee: parts.join("."), typeArgs, args: readExprArgs(c), line };
    } else {
      value = { t: "ident", name: parts.join("."), line };
    }
  } else {
    c.skipOne();
  }

  while (c.isIdent("as") || c.isIdent("satisfies")) {
    c.pos++;
    if (c.isPunct("{")) c.skipGroup();
    else readTypeText(c, new Set([",", ";", "+", "?", "&&", "||", "??", "==", "!=", "===", "!=="]));
  }
  const next = c.peek();
  if (next !== undefined && !isNewStatement(c) && !(next.kind === "punct" && (VALUE_END.has(next.value) || CLOSERS.has(next.value)))) {
    c.skipUntil(VALUE_END);
    return { t: "opaque", line };
  }
  return value;
}

/** Find all bare or qualified (`HeraV1.defineDoor(...)`) calls to named primitives. */
export function findPrimitiveCalls(toks: readonly LexTok[], callees: ReadonlySet<string>): PrimitiveCallSite[] {
  const out: PrimitiveCallSite[] = [];
  const declared = declarationsIn(toks);
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind !== "ident" || !callees.has(t.value)) continue;
    let start = i;
    const parts = [t.value];
    while (
      start >= 2 &&
      toks[start - 1]!.kind === "punct" &&
      (toks[start - 1]!.value === "." || toks[start - 1]!.value === "?.") &&
      toks[start - 2]!.kind === "ident"
    ) {
      parts.unshift(toks[start - 2]!.value);
      start -= 2;
    }
    const prev = toks[start - 1];
    if (prev?.kind === "ident" && prev.value === "typeof") continue;

    const probe = new TokenCursor(toks, i + 1);
    const typeArgs = probe.isPunct("<") ? readTypeArgs(probe) : [];
    if (typeArgs === null || !probe.isPunct("(") || declared(i)) continue;
    let argsStart = probe.pos; probe.skipGroup();
    const curried = probe.pos === argsStart + 2 && probe.isPunct("(");
    if (curried) { argsStart = probe.pos; probe.skipGroup(); }
    const endPos = probe.pos;

    out.push({
      callee: t.value, fullCallee: parts.join("."), line: t.line, startPos: start, endPos,
      symbol: bindingSymbolBefore(toks, start), typeArgs, args: readExprArgs(new TokenCursor(toks, argsStart)), curried,
    });
  }
  return out;
}

export function objMember(expr: StaticExpr | undefined, key: string): StaticExpr | undefined {
  if (!expr || expr.t !== "obj") return undefined;
  return expr.members.find((m) => m.key === key)?.value;
}
