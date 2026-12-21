/**
 * Pure static TypeScript type-text, generic type-argument, and function-signature
 * readers over `lexTs` tokens. Never invokes `tsc` or executes code.
 */

import type { LexTok } from "../../events/lex";
import type { TokenCursor } from "../../events/static-value";

export interface FnParamSig {
  readonly name: string;
  readonly typeText: string | null;
  readonly line: number;
}

export function tokensToTypeText(toks: readonly LexTok[]): string {
  return toks
    .map((t) => (t.kind === "string" ? JSON.stringify(t.value) : t.value))
    .join(" ")
    .replace(/\s*([<>,.[\]()|&:?])\s*/g, "$1")
    .replace(/,\s*/g, ", ")
    .replace(/\|/g, " | ")
    .replace(/&/g, " & ")
    .replace(/\breadonly(?=[A-Za-z_$])/g, "readonly ")
    .trim();
}

export function readTypeText(c: TokenCursor, stop: ReadonlySet<string>): string {
  const collected: LexTok[] = [];
  let angle = 0;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  while (c.pos < c.toks.length) {
    const t = c.toks[c.pos]!;
    if (angle === 0 && paren === 0 && bracket === 0 && brace === 0 && t.kind === "punct") {
      if (stop.has(t.value) || t.value === "=>" || t.value === "{") break;
    }
    if (t.kind === "punct") {
      if (t.value === "<") angle++;
      else if (t.value === ">") angle = Math.max(0, angle - 1);
      else if (t.value === "(") paren++;
      else if (t.value === ")") { if (paren === 0) break; paren--; }
      else if (t.value === "[") bracket++;
      else if (t.value === "]") bracket = Math.max(0, bracket - 1);
      else if (t.value === "{") brace++;
      else if (t.value === "}") { if (brace === 0) break; brace--; }
    }
    collected.push(t);
    c.pos++;
  }
  return tokensToTypeText(collected);
}

export function readTypeArgs(c: TokenCursor): string[] | null {
  if (!c.isPunct("<")) return null;
  const start = c.pos;
  c.pos++;
  const args: string[] = [];
  let cur: LexTok[] = [];
  let depth = 0;
  while (c.pos < c.toks.length) {
    const t = c.toks[c.pos]!;
    if (t.kind === "punct") {
      if (t.value === "<" || t.value === "(" || t.value === "[" || t.value === "{") {
        depth++;
        cur.push(t);
        c.pos++;
        continue;
      }
      if (t.value === ">" && depth === 0) {
        if (cur.length > 0) args.push(tokensToTypeText(cur));
        c.pos++;
        return args;
      }
      if (t.value === ">" || t.value === ")" || t.value === "]" || t.value === "}") {
        depth--;
        cur.push(t);
        c.pos++;
        continue;
      }
      if (t.value === "," && depth === 0) {
        args.push(tokensToTypeText(cur));
        cur = [];
        c.pos++;
        continue;
      }
      if (t.value === ";" && depth === 0) break;
    }
    cur.push(t);
    c.pos++;
  }
  c.pos = start;
  return null;
}

export function readFnParams(c: TokenCursor): FnParamSig[] {
  c.pos++;
  const params: FnParamSig[] = [];
  while (c.peek() !== undefined && !c.isPunct(")")) {
    if (c.isPunct(",")) { c.pos++; continue; }
    const startLine = c.peek()!.line;
    if (c.isPunct("...")) c.pos++;
    let name = "_";
    if (c.peek()?.kind === "ident") { name = c.peek()!.value; c.pos++; }
    else if (c.isPunct("{") || c.isPunct("[")) { name = "(destructured)"; c.skipGroup(); }
    else { c.skipUntil(new Set([",", ")"])); continue; }
    if (c.isPunct("?")) c.pos++;
    let typeText: string | null = null;
    if (c.isPunct(":")) { c.pos++; typeText = readTypeText(c, new Set([",", ")", "="])) || null; }
    if (c.isPunct("=")) { c.pos++; c.skipUntil(new Set([",", ")"])); }
    params.push({ name, typeText, line: startLine });
  }
  if (c.isPunct(")")) c.pos++;
  return params;
}
