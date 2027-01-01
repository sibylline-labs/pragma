/** What a payment call may be handed: values rooted in a brand, and literals that cannot state an amount. */

import { literalOf, type LexTok } from "../parse/lex";
import { BrandedNames, type FactoryLookup } from "./minted";
import { mentionsName, NamedCalls } from "./named-calls";
import type { Span } from "./scopes";

/** Keys whose literal value states the amount even when it holds no digit, such as `amount: "full"`. */
const AMOUNT_KEY = /amount|value|total|price|minor|cents|quantity|balance/i;
const AMOUNT_WORD = /(?:^|_)(?:sum|fee)s?(?![a-z])|(?:Sum|Fee)s?(?![a-z])/;

const punct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);
const word = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "ident" && values.includes(t.value);
const namesAmount = (key: LexTok | undefined): boolean => key !== undefined && (AMOUNT_KEY.test(key.value) || AMOUNT_WORD.test(key.value));

/** Past a literal under a key that cannot state an amount: it holds no digit, and the key does not name one. */
function pastSafeLiteral(toks: readonly LexTok[], i: number): number | null {
  const text = literalOf(toks[i]);
  if (text === null ? !word(toks[i], "true", "false", "null", "undefined") : /\p{N}/u.test(text)) return null;
  if (!punct(toks[i - 1], ":") || namesAmount(toks[i - 2])) return null;
  const end = word(toks[i + 1], "as") && word(toks[i + 2], "const") ? i + 3 : i + 1;
  return punct(toks[end], ",", "}") ? end : null;
}

/** Are the arguments property paths rooted in branded names, with nothing beside them that could state an amount? */
function branded(toks: readonly LexTok[], { from, to }: Span, names: BrandedNames): boolean {
  let rooted = false;
  /** For each open `{`, whether it sits under a key that names an amount. */
  const amounts = [false];
  for (let i = from; i < to; i++) {
    const t = toks[i]!;
    const inAmount = amounts[amounts.length - 1]!;
    if (punct(t, "{")) amounts.push(inAmount || (punct(toks[i - 1], ":") && namesAmount(toks[i - 2])));
    else if (punct(t, "}")) amounts.pop();
    const literal = inAmount ? null : pastSafeLiteral(toks, i);
    if (literal !== null) i = literal - 1;
    else if (t.kind === "punct") {
      if (!["{", "}", ":", ",", ".", "?.", "!"].includes(t.value)) return false;
    } else if (punct(toks[i + 1], ":") && (t.kind === "ident" || (t.kind === "string" && punct(toks[i - 1], "{", ",")))) continue;
    else if (t.kind !== "ident") return false;
    else if (!punct(toks[i - 1], ".", "?.")) {
      if (!names.holds(t.value, i)) return false;
      rooted = true;
    }
  }
  return rooted;
}

/**
 * Lines that call `call`, or hand it to an operator that will, with anything but property paths rooted
 * in a branded name: arithmetic, a spread, a cast, a literal that could state an amount, or a name whose
 * own declaration holds no branded value.
 */
export function unbrandedCallArgs(toks: readonly LexTok[], call: string, brand: string, imported?: FactoryLookup): readonly number[] {
  if (!mentionsName(toks, call)) return [];
  const names = new BrandedNames(toks, brand, imported);
  return new NamedCalls(toks, names.scopes, call).uses()
    .filter((u) => (u.handed !== undefined ? !names.receivedBy(u.handed) : !u.args || !branded(toks, u.args, names)))
    .map((u) => u.line);
}
