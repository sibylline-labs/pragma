/** Where a cast to `RegisteredOrigin` is written, and where an expression starts, read from tokens. */

import type { LexTok } from "../../parse/lex";
import type { Scopes } from "../scopes";

const BRAND = "RegisteredOrigin";
/** Binary operators whose left side the rules' parser keeps inside a cast's operand. */
const BINDS = new Set(["+", "-", "*", "/", "%", "**", "<", ">", "<=", ">=", "===", "!==", "==", "!=", "&&", "||", "??", "&", "|", "^"]);
const BINDS_WORDS = new Set(["as", "satisfies", "in", "instanceof"]);
const PREFIX_OPS = new Set(["!", "-", "+", "~", "++", "--"]);
/** `await` and `new` are left outside: the parser reads them as applying to the cast. */
const PREFIX_WORDS = new Set(["typeof", "void", "delete"]);
/** Words an expression can follow, so they are not part of it. */
const NOT_OPERAND = new Set(["return", "of", "case", "yield", "throw", "else", "default", "do", "const", "let", "var", "export", "in"]);

const punct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);
const isOperandEnd = (t: LexTok | undefined): boolean =>
  t !== undefined && (t.kind === "punct" ? punct(t, ")", "]", "}") : !(t.kind === "ident" && (NOT_OPERAND.has(t.value) || PREFIX_WORDS.has(t.value) || t.value === "await" || t.value === "new")));

/** The bracket or `<` that the closer at `k` ends. */
function openerOf(toks: readonly LexTok[], scopes: Scopes, k: number): number {
  if (!punct(toks[k], ">")) return scopes.match(k);
  for (let depth = 0; k > 0; k--) {
    if (punct(toks[k], ">")) depth++;
    else if (punct(toks[k], "<") && --depth === 0) break;
  }
  return k;
}

/** First token of the member, call and subscript chain that ends at `k`. */
export function expressionStart(toks: readonly LexTok[], scopes: Scopes, k: number): number {
  for (;;) {
    if (punct(toks[k], "!") && isOperandEnd(toks[k - 1])) k--;
    else if (punct(toks[k], ")", "]", "}")) {
      const open = scopes.match(k);
      // The lexer only counts brackets, so broken source can leave one unpaired.
      if (open >= k) return k;
      const before = toks[open - 1];
      if (punct(before, "?.")) k = open - 2;
      else if (!punct(toks[k], "}") && (isOperandEnd(before) || punct(before, ">"))) k = punct(before, ">") ? openerOf(toks, scopes, open - 1) - 1 : open - 1;
      else return open;
    } else if (k >= 2 && punct(toks[k - 1], ".", "?.")) k -= 2;
    else if (punct(toks[k - 1], "#")) k--;
    else return k;
  }
}

/** First token of the whole left side of an `as` at `at`, prefixes and tighter operators included. */
function operandStart(toks: readonly LexTok[], scopes: Scopes, at: number): number {
  let k = expressionStart(toks, scopes, at - 1);
  for (;;) {
    const prev = toks[k - 1];
    if (prev === undefined) return k;
    if ((prev.kind === "ident" && PREFIX_WORDS.has(prev.value)) || (punct(prev, ...PREFIX_OPS) && !isOperandEnd(toks[k - 2]))) k--;
    else if (((prev.kind === "punct" && BINDS.has(prev.value)) || (prev.kind === "ident" && BINDS_WORDS.has(prev.value))) && isOperandEnd(toks[k - 2])) {
      k = expressionStart(toks, scopes, k - 2);
    } else return k;
  }
}

/** Reads a union type from `from`: whether it names the brand in a way the rules count, and where it stops. */
function unionAt(toks: readonly LexTok[], scopes: Scopes, from: number): { readonly brand: boolean; readonly to: number } {
  let i = punct(toks[from], "|", "&") ? from + 1 : from;
  let union = false;
  let terms = 0;
  let plain = false;
  let mentioned = false;
  for (;;) {
    const start = i;
    if (punct(toks[i], "(", "{", "[")) i = scopes.match(i) + 1;
    else {
      i++;
      while (punct(toks[i], ".") && toks[i + 1]?.kind === "ident") i += 2;
    }
    const name = toks[i - 1];
    const named = name?.kind === "ident" && name.value === BRAND && toks[start]?.kind === "ident";
    const bare = i;
    if (punct(toks[i], "<")) {
      for (let depth = 0; i < toks.length; i++) {
        if (punct(toks[i], "<")) depth++;
        else if (punct(toks[i], ">") && --depth === 0) break;
      }
      i++;
    }
    while (punct(toks[i], "[")) i = scopes.match(i) + 1;
    terms++;
    plain = named && i === bare;
    mentioned ||= toks.slice(start, i).some((t, k, all) => t.kind === "ident" && t.value === BRAND && !punct(all[k + 1], "."));
    if (!punct(toks[i], "|", "&")) break;
    union ||= toks[i]!.value === "|";
    i++;
  }
  return { brand: union ? mentioned : terms === 1 && plain, to: i };
}

/** The first token of an `as`, `satisfies` or `<…>` cast to the brand that is written at `i`, or null. */
export function castOf(toks: readonly LexTok[], scopes: Scopes, i: number, tsx: boolean): number | null {
  const t = toks[i]!;
  const prev = toks[i - 1];
  if (t.kind === "ident" && (t.value === "as" || t.value === "satisfies")) {
    // An `as` that starts a line ends the statement before it.
    if (!isOperandEnd(prev) || prev!.line !== t.line || !unionAt(toks, scopes, i + 1).brand) return null;
    // `import { a as RegisteredOrigin }` renames; it casts nothing.
    for (let k = i - 1; k >= 0 && !punct(toks[k], ";", "}", "=", "("); k--) {
      if (toks[k]!.value === "import" || (punct(toks[k], "{") && toks[k - 1]?.value === "export")) return null;
    }
    return operandStart(toks, scopes, i);
  }
  if (tsx || !punct(t, "<") || isOperandEnd(prev)) return null;
  const type = unionAt(toks, scopes, i + 1);
  return type.brand && punct(toks[type.to], ">") ? i : null;
}
