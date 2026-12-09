/**
 * Module-level declarations of one symbol, read from `lexTs` tokens. Pure (zero I/O).
 */

import { lexTs, literalOf } from "./lex";
import { readValue, TokenCursor, type StaticValue } from "./static-value";

const OPEN: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set([")", "]", "}"]);

/** A module-level `const`/`let`/`var` or `type` declaration of one symbol. */
export interface ModuleDecl {
  readonly kind: "const" | "let" | "var" | "type" | "other";
  readonly line: number;
  /** The initializer (`const`) or null when there is none. */
  readonly value: StaticValue | null;
  /** For `type`: each union member, a string or null when it is not a string literal. */
  readonly union?: readonly (string | null)[];
  /** For `type`: the alias body is `(typeof S)[number]` / `typeof S[number]` of its own const. */
  readonly selfAlias?: boolean;
}

const DECL_WORDS = new Set(["const", "let", "var", "type", "function", "class", "enum", "interface"]);

/**
 * Every module-level declaration of `symbol` in `source`, or null when the source does
 * not lex whole. Depth counts brackets, so a nested declaration is never module level.
 */
export function moduleDecls(source: string, symbol: string): ModuleDecl[] | null {
  const toks = lexTs(source);
  if (toks === null) return null;
  const c = new TokenCursor(toks);
  const out: ModuleDecl[] = [];
  let depth = 0;
  while (c.pos < toks.length) {
    const t = toks[c.pos]!;
    if (t.kind === "punct") {
      if (OPEN[t.value] !== undefined) depth++;
      else if (CLOSERS.has(t.value)) depth--;
      c.pos++;
      continue;
    }
    if (depth !== 0 || t.kind !== "ident" || !DECL_WORDS.has(t.value) || !c.isIdent(symbol, 1)) {
      c.pos++;
      continue;
    }
    // `.type` or `x.const` would be property access, not a declaration.
    const prev = toks[c.pos - 1];
    if (prev !== undefined && prev.kind === "punct" && (prev.value === "." || prev.value === "?.")) {
      c.pos++;
      continue;
    }
    const word = t.value;
    c.pos += 2;
    if (word === "const" || word === "let" || word === "var") {
      if (c.isPunct(":")) {
        c.pos++;
        while (c.peek() !== undefined && !c.isPunct("=") && !c.isPunct(";")) {
          if (c.isPunct("<")) {
            if (!c.skipAngles()) c.pos++;
          } else c.skipOne();
        }
      }
      let value: StaticValue | null = null;
      if (c.isPunct("=")) {
        c.pos++;
        value = readValue(c);
      }
      out.push({ kind: word, line: t.line, value });
      continue;
    }
    if (word === "type") {
      if (c.isPunct("<")) c.skipAngles();
      if (!c.isPunct("=")) {
        out.push({ kind: "type", line: t.line, value: null, union: [] });
        continue;
      }
      c.pos++;
      const bodyStart = c.pos;
      const union: (string | null)[] = [];
      if (c.isPunct("|")) c.pos++;
      for (;;) {
        const lit = literalOf(c.peek());
        if (lit !== null) {
          c.pos++;
          union.push(lit);
        } else {
          union.push(null);
          c.skipUntil(new Set(["|", ";"]));
        }
        if (!c.isPunct("|")) break;
        c.pos++;
      }
      const body = toks.slice(bodyStart, c.pos).map((x) => x.value).join(" ");
      const selfAlias = new RegExp(
        `^(?:\\( typeof ${symbol.replace(/\$/g, "\\$")} \\)|typeof ${symbol.replace(/\$/g, "\\$")}) \\[ number \\]$`,
      ).test(body);
      out.push({ kind: "type", line: t.line, value: null, union, ...(selfAlias ? { selfAlias } : {}) });
      continue;
    }
    out.push({ kind: "other", line: t.line, value: null });
  }
  return out;
}
