/**
 * Finds the call sites of named descriptor functions in lexed TypeScript: the shared front of
 * every declarative descriptor reader. A qualified callee (`sdk.defineX(…)`) and type
 * arguments are read; a declaration, a `typeof` and a method signature are not calls.
 * Pure (zero I/O).
 */

import type { LexTok } from "./lex";
import { readArgs, TokenCursor, type StaticValue } from "./static-value";

export interface DescriptorCall {
  readonly callee: string;
  readonly line: number;
  /** The binding the call is assigned to (`const x = …`, `x: …`), else "". */
  readonly symbol: string;
  readonly args: readonly StaticValue[];
}

function symbolBefore(toks: readonly LexTok[], at: number): string {
  const a = toks[at - 1];
  const b = toks[at - 2];
  if (a?.kind === "punct" && (a.value === "=" || a.value === ":") && b?.kind === "ident") return b.value;
  return "";
}

export function findDescriptorCalls(toks: readonly LexTok[], callees: ReadonlySet<string>): DescriptorCall[] {
  const out: DescriptorCall[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind !== "ident" || !callees.has(t.value)) continue;
    let start = i;
    while (start >= 2 && toks[start - 1]!.kind === "punct" && (toks[start - 1]!.value === "." || toks[start - 1]!.value === "?.") && toks[start - 2]!.kind === "ident") {
      start -= 2;
    }
    const prev = toks[start - 1];
    if (prev?.kind === "ident" && (prev.value === "function" || prev.value === "typeof")) continue;
    const c = new TokenCursor(toks, i + 1);
    if (c.isPunct("<") && !c.skipAngles()) continue;
    if (!c.isPunct("(")) continue;
    // `name(…): T {` or `name(…) {` is a method or function signature, not a call.
    c.skipGroup();
    if (c.isPunct("{") || c.isPunct(":") || c.isPunct("=>")) continue;
    c.pos = i + 1;
    if (c.isPunct("<")) c.skipAngles();
    out.push({ callee: t.value, line: t.line, symbol: symbolBefore(toks, start), args: readArgs(c) });
  }
  return out;
}
