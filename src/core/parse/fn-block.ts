/**
 * What a block function body returns, so a route factory can be read like the table it builds.
 * Nothing is evaluated. Zero I/O.
 */

import { readExpr, type StaticExpr } from "./expr-eval";
import { TokenCursor } from "./static-value";

export interface FnBlock {
  /** The value of the one unconditional `return`; absent when the block chooses at run time. */
  readonly result?: StaticExpr;
  /** The value of every `return` in the block, nested ones included. */
  readonly returned: readonly StaticExpr[];
}

const BRANCHES = new Set(["if", "switch", "for", "while", "try"]);

/** At `{`: reads the returns and moves past the matching `}`. */
export function readFnBlock(c: TokenCursor): FnBlock {
  const from = c.pos;
  c.skipGroup();
  const returned: StaticExpr[] = [];
  const own: StaticExpr[] = [];
  let branches = false;
  for (let i = from, depth = 0; i < c.pos; i++) {
    const t = c.toks[i]!;
    if (t.kind === "punct") {
      if (t.value === "{") depth++;
      else if (t.value === "}") depth--;
      continue;
    }
    const prev = c.toks[i - 1]?.value;
    if (t.kind !== "ident" || prev === "." || prev === "?." || c.toks[i + 1]?.value === ":") continue;
    if (depth === 1 && BRANCHES.has(t.value)) branches = true;
    if (t.value !== "return" || c.toks[i + 1]?.line !== t.line) continue;
    const sub = new TokenCursor(c.toks, i + 1);
    const value = readExpr(sub);
    // Returns inside the returned value are its own; reading them again would be exponential.
    i = sub.pos - 1;
    returned.push(value);
    if (depth === 1) own.push(value);
  }
  return { ...(!branches && own.length === 1 ? { result: own[0]! } : {}), returned };
}
