/** Where a cast to a named type is written, and where an expression starts, read from tokens. */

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

/** Whether an `as` written after `toks[k]` casts it: a non-null `!`, type arguments and keyword names all end an operand. */
function endsCastOperand(toks: readonly LexTok[], k: number): boolean {
  const t = toks[k];
  if (punct(t, "!", "++", "--")) return endsCastOperand(toks, k - 1);
  if (punct(t, ">")) return true;
  return isOperandEnd(t) || (t?.kind === "ident" && (punct(toks[k - 1], ".", "?.") || toks[k - 1]?.value === "as" || (t.value === "void" && punct(toks[k - 1], "=>"))));
}

/** Whether the name at `i` is an `import` or `export` specifier rather than the operand of a cast. */
function isRename(toks: readonly LexTok[], i: number): boolean {
  let k = i - 1;
  while (k >= 0 && (toks[k]!.kind !== "punct" || toks[k]!.value === ",")) k--;
  if (!punct(toks[k], "{")) return punct(toks[k], "*");
  const before = toks[k - 1];
  return before?.value === "import" || before?.value === "export" || before?.value === "type" || (punct(before, ",") && toks[k - 3]?.value === "import");
}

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
    const t = toks[k];
    // A template after an operand is tagged by it, across a line break too.
    if ((punct(t, "!", "++", "--") || t?.kind === "template") && isOperandEnd(toks[k - 1])) k--;
    else if (punct(toks[k], ">") && openerOf(toks, scopes, k) > 0) k = openerOf(toks, scopes, k) - 1;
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

const isBinary = (t: LexTok): boolean => (t.kind === "punct" && BINDS.has(t.value)) || (t.kind === "ident" && BINDS_WORDS.has(t.value));

/** First token of the whole left side of an `as` at `at`, prefixes and tighter operators included. */
function operandStart(toks: readonly LexTok[], scopes: Scopes, at: number): number {
  let k = expressionStart(toks, scopes, at - 1);
  for (;;) {
    const prev = toks[k - 1];
    if (prev === undefined) return k;
    // `new` binds to the cast, but an operator before it still takes both into its left side.
    let op = k - 1;
    while (toks[op]?.value === "new") op--;
    // The lexer splits a shift into single `<` or `>` tokens.
    while (punct(toks[op], "<", ">") && punct(toks[op - 1], toks[op]!.value)) op--;
    if ((prev.kind === "ident" && PREFIX_WORDS.has(prev.value)) || (punct(prev, ...PREFIX_OPS) && !isOperandEnd(toks[k - 2]))) k--;
    else if (toks[op] !== undefined && isBinary(toks[op]!) && isOperandEnd(toks[op - 1])) {
      k = expressionStart(toks, scopes, op - 1);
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
    if (!endsCastOperand(toks, i - 1) || prev!.line !== t.line || !unionAt(toks, scopes, i + 1).brand || isRename(toks, i)) return null;
    return operandStart(toks, scopes, i);
  }
  if (tsx || !punct(t, "<") || isOperandEnd(prev)) return null;
  const type = unionAt(toks, scopes, i + 1);
  return type.brand && punct(toks[type.to], ">") ? i : null;
}

/** Whether the type name at `i` is one of `names` on its own: no array, union, member, or arguments. */
function isBareType(toks: readonly LexTok[], i: number, names: ReadonlySet<string>): boolean {
  const name = toks[i];
  if (name?.kind !== "ident" || !names.has(name.value)) return false;
  const next = toks[i + 1];
  // `any` takes no type arguments, so a `<` after it compares; `extends` makes it part of a conditional type.
  return !punct(next, "|", "&", ".", "[") && !(name.value !== "any" && punct(next, "<")) && next?.value !== "extends";
}

/** The `as` of a mapped type's `[K in T as U]` renames a key; it casts nothing. */
function isKeyRemap(toks: readonly LexTok[], scopes: Scopes, i: number): boolean {
  let k = i - 1;
  while (k >= 0 && !punct(toks[k], "[")) k = punct(toks[k], ")", "]", "}") ? scopes.match(k) - 1 : k - 1;
  return toks[k + 2]?.value === "in" && ["{", "readonly", ";"].includes(toks[k - 1]?.value ?? "") && punct(toks[scopes.match(k) + 1], ":", "?", "+", "-");
}

/** The first token of an `as` or `<…>` cast to one of `names` written at `i`, or null. `.ts` only. */
export function bareCastOf(toks: readonly LexTok[], scopes: Scopes, i: number, names: ReadonlySet<string>): number | null {
  const t = toks[i]!;
  const prev = toks[i - 1];
  if (t.kind === "ident" && t.value === "as") {
    if (!endsCastOperand(toks, i - 1) || prev!.line !== t.line || !isBareType(toks, i + 1, names) || isRename(toks, i) || isKeyRemap(toks, scopes, i)) return null;
    return operandStart(toks, scopes, i);
  }
  if (!punct(t, "<") || isOperandEnd(prev) || !isBareType(toks, i + 1, names) || !punct(toks[i + 2], ">")) return null;
  // `<T>(a) => b` declares a type parameter.
  return toks[i + 1]!.value !== "any" && punct(toks[i + 3], "(") && punct(toks[scopes.match(i + 3) + 1], "=>") ? null : i;
}
