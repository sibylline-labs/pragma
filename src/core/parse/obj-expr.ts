/**
 * Object literals over `lexTs` tokens: keyed, shorthand, method, computed and spread members.
 * Zero I/O.
 */

import { readExpr, readSpread, type StaticExpr, type StaticObjMember } from "./expr-eval";
import { readFnBlock } from "./fn-block";
import { readFnParams, tokensToTypeText } from "./fn-sig";
import { literalOf } from "./lex";
import { FN_RET_END, skipTypeUntil } from "./param-scope";
import type { TokenCursor } from "./static-value";

const VALUE_END = new Set([",", ";"]);

/** At `(` or `<` after a member's key: the method, or null. */
function readMethod(c: TokenCursor, line: number): StaticExpr | null {
  if (c.isPunct("<")) c.skipAngles();
  if (!c.isPunct("(")) return null;
  const params = readFnParams(c);
  let returnType: string | null = null;
  if (c.isPunct(":")) {
    c.pos++;
    const retStart = c.pos;
    skipTypeUntil(c, FN_RET_END);
    returnType = tokensToTypeText(c.toks.slice(retStart, c.pos)) || null;
  }
  return { t: "fn", params, returnType, ...(c.isPunct("{") ? { block: readFnBlock(c) } : {}), line };
}

export function readObjExpr(c: TokenCursor): StaticExpr {
  const line = c.peek()!.line;
  c.pos++;
  const members: StaticObjMember[] = [];
  while (c.peek() !== undefined && !c.isPunct("}")) {
    if (c.isPunct(",")) { c.pos++; continue; }
    const k = c.peek()!;
    if (k.kind === "punct" && k.value === "...") {
      members.push({ key: null, shorthand: false, value: readSpread(c), line: k.line });
      continue;
    }
    if (k.kind === "punct" && k.value === "[") {
      const litKey = c.peek(2)?.kind === "punct" && c.peek(2)!.value === "]" ? literalOf(c.peek(1)) : null;
      const from = c.pos;
      c.skipGroup();
      const named = litKey !== null ? { key: litKey } : { key: null, computed: c.toks.slice(from, c.pos).map((t) => t.value).join("") };
      if (c.isPunct(":")) {
        c.pos++;
        members.push({ ...named, shorthand: false, value: readExpr(c), line: k.line });
        if (!c.isPunct(",") && !c.isPunct("}")) c.skipUntil(VALUE_END);
        continue;
      }
      const method = readMethod(c, k.line);
      if (method) {
        members.push({ ...named, shorthand: false, value: method, line: k.line });
        continue;
      }
      c.skipUntil(VALUE_END);
      members.push({ key: null, shorthand: false, value: { t: "opaque", line: k.line }, line: k.line });
      continue;
    }
    if (k.kind === "ident" && k.value === "async" && c.peek(1)?.kind === "ident" && (c.peek(2)?.value === "(" || c.peek(2)?.value === "<")) {
      c.pos++;
    }
    const keyTok = c.peek()!;
    const key = keyTok.kind === "ident" || keyTok.kind === "number" ? keyTok.value : literalOf(keyTok);
    c.pos++;
    if (key !== null && (c.isPunct(",") || c.isPunct("}"))) {
      members.push({ key, shorthand: true, value: { t: "ident", name: key, line: keyTok.line }, line: keyTok.line });
      continue;
    }
    if (key !== null && c.isPunct(":")) {
      c.pos++;
      members.push({ key, shorthand: false, value: readExpr(c), line: keyTok.line });
      if (!c.isPunct(",") && !c.isPunct("}")) c.skipUntil(VALUE_END);
      continue;
    }
    const method = key !== null ? readMethod(c, keyTok.line) : null;
    if (method) {
      members.push({ key, shorthand: false, value: method, line: keyTok.line });
      continue;
    }
    c.skipUntil(VALUE_END);
    members.push({ key, shorthand: false, value: { t: "opaque", line: keyTok.line }, line: keyTok.line });
  }
  if (c.isPunct("}")) c.pos++;
  return { t: "obj", members, line };
}
