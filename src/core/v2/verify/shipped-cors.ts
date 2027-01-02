/**
 * `rules/sec-no-wildcard-cors.yml` and `rules/sec-no-unvalidated-origin-reflect.yml`, matched over
 * tokens. The rule files stay the definition; this reads the syntax-tree relations they name
 * (parent, later sibling, whole argument) from the brackets and operators around a token.
 */

import type { LexTok } from "../../parse/lex";
import { Scopes } from "../scopes";
import { castOf, expressionStart } from "./shipped-casts";

/** A list of names, which is the form the reflect rule reads as writing nothing. */
const HEADERS = new Set(["access-control-allow-origin"]);
const MIDDLEWARE = new Set(["cors", "middlewareCors"]);
const ORIGIN_KEYS = new Set(["origin", "allowedOrigins"]);
const READERS = new Set(["delete", "get", "has", "remove", "removeHeader", "getHeader", "hasHeader"]);
const EQUALITY = new Set(["===", "!==", "==", "!="]);
/** Operators that bind tighter than equality, so a name beside one is not the operand compared. */
const TIGHT = new Set(["+", "-", "*", "/", "%", "**", "<", ">", "<=", ">=", "~", "!", "."]);
const ASSIGN = new Set(["=", "+=", "-=", "*=", "/=", "**=", "<<=", ">>="]);
/** Words before a `[` or `(` that start an expression, so the bracket is not applied to them. */
const PREFIX = new Set(["return", "of", "in", "case", "yield", "await", "typeof", "void", "delete", "throw", "else", "default", "do", "new"]);
/** Single words an array can hold and still be a list of names. */
const CONSTANTS = new Set(["null", "undefined", "true", "false", "this", "super"]);

const punct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);
const isText = (t: LexTok | undefined): boolean => t?.kind === "string" || (t?.kind === "template" && t.plain === true);
const isName = (t: LexTok | undefined): boolean => isText(t) && HEADERS.has(t!.value.toLowerCase());
const isStar = (t: LexTok): boolean => isText(t) && t.value === "*";
const holdsStar = (toks: readonly LexTok[]): boolean => toks.some((t) => isStar(t) || (t.subs?.some(holdsStar) ?? false));
const isOperand = (t: LexTok | undefined): boolean =>
  t !== undefined && (t.kind === "punct" ? punct(t, ")", "]", "}") : !(t.kind === "ident" && PREFIX.has(t.value)));

/** One token stream with what both rules ask of it. */
export class CorsFile {
  private readonly scopes: Scopes;
  /** The innermost bracket around each token, or -1. */
  private readonly open: number[] = [];

  constructor(private readonly toks: readonly LexTok[]) {
    this.scopes = new Scopes(toks);
    const stack = [-1];
    toks.forEach((t, i) => {
      if (punct(t, ")", "]", "}") && stack.length > 1) stack.pop();
      this.open.push(stack[stack.length - 1]!);
      if (punct(t, "(", "[", "{")) stack.push(i);
    });
  }

  /** Lines of the `sec-no-wildcard-cors` matches. */
  wildcard(): number[] {
    const { toks } = this;
    return toks.flatMap((t, i) => {
      if (isName(t) && holdsStar(toks.slice(i + 1, this.siblingsEnd(i)))) return [t.line];
      if (punct(t, "[") && isOperand(toks[i - 1]) && isName(toks[i + 1]) && punct(toks[i + 2], "]") && punct(toks[i + 3], "=")) {
        if (holdsStar(toks.slice(i + 4, this.scopes.exprEnd(i + 4)))) return [this.lineAt(expressionStart(toks, this.scopes, i - 1))];
      }
      const call = this.middlewareCall(i);
      return call !== null && (!this.listsOrigins(call) || this.allowsAnyOrigin(call)) ? [this.lineAt(expressionStart(toks, this.scopes, i))] : [];
    });
  }

  /** Lines of the `sec-no-unvalidated-origin-reflect` matches. `<T>x` is a cast only outside `.tsx`. */
  reflect(tsx: boolean): number[] {
    const { toks } = this;
    return toks.flatMap((t, i) => {
      if (isName(t)) return this.isRead(i) || this.isListed(i) || this.isTypedSet(i) ? [] : [t.line];
      if (this.middlewareCall(i) !== null) return [this.lineAt(expressionStart(toks, this.scopes, i))];
      const at = castOf(toks, this.scopes, i, tsx);
      return at === null ? [] : [this.lineAt(at)];
    });
  }

  private lineAt(i: number): number {
    return this.toks[i]!.line;
  }

  /** Where the later siblings of the string at `i` stop: its list, or the expression it is part of. */
  private siblingsEnd(i: number): number {
    const { toks } = this;
    const next = toks[i + 1];
    if (next === undefined || this.scopes.breaksBefore(i + 1)) return i + 1;
    if (punct(next, ",")) {
      const open = this.open[i]!;
      return open >= 0 && punct(toks[i - 1], "(", "[", ",") ? this.scopes.match(open) : i + 1;
    }
    return this.scopes.exprEnd(i);
  }

  /** The argument list of `cors(…)` or `x.middlewareCors(…)` whose callee name is at `i`. */
  private middlewareCall(i: number): { from: number; to: number } | null {
    const { toks } = this;
    const t = toks[i]!;
    if (t.kind !== "ident" || !MIDDLEWARE.has(t.value) || punct(toks[i - 1], "#")) return null;
    if (toks[i - 1]?.value === "function" || toks[i - 1]?.value === "new") return null;
    let at = punct(toks[i + 1], "?.") ? i + 2 : i + 1;
    if (punct(toks[at], "<")) {
      for (let depth = 0; at < toks.length; at++) {
        if (punct(toks[at], "<")) depth++;
        else if (punct(toks[at], ">") && --depth === 0) break;
      }
      at++;
    }
    if (toks[at]?.kind === "template") return { from: at, to: at };
    if (!punct(toks[at], "(")) return null;
    const close = this.scopes.match(at);
    // `cors() {` and `cors(): T` declare a method; `a ? cors() : b` calls it.
    const declared = !punct(toks[i - 1], ".", "?.") && (punct(toks[close + 1], "{") || (punct(toks[close + 1], ":") && punct(toks[i - 1], "{", "}", ";")));
    return declared ? null : { from: at + 1, to: close };
  }

  /** An object passed directly, with an `origin:` or `allowedOrigins:` pair of its own. */
  private listsOrigins({ from, to }: { from: number; to: number }): boolean {
    return this.scopes.parts(from, to).some((arg) =>
      punct(this.toks[arg.from], "{") && this.scopes.match(arg.from) === arg.to - 1 &&
      this.scopes.parts(arg.from + 1, arg.to - 1).some((p) => this.isOriginPair(p.from)));
  }

  /** An origin pair at any depth whose value holds `*` or is `[]`. */
  private allowsAnyOrigin({ from, to }: { from: number; to: number }): boolean {
    for (let i = from; i < to; i++) {
      if (!this.isOriginPair(i) || !punct(this.toks[i - 1], "{", ",")) continue;
      const end = this.scopes.exprEnd(i + 2, false);
      const empty = end === i + 4 && punct(this.toks[i + 2], "[") && punct(this.toks[i + 3], "]");
      if (empty || holdsStar(this.toks.slice(i + 2, end))) return true;
    }
    return false;
  }

  private isOriginPair(i: number): boolean {
    const t = this.toks[i];
    return t?.kind === "ident" && ORIGIN_KEYS.has(t.value) && punct(this.toks[i + 1], ":");
  }

  /** Is the name at `i` deleted, read or compared? None of those sends it. */
  private isRead(i: number): boolean {
    const { toks } = this;
    const prev = toks[i - 1];
    const next = toks[i + 1];
    if (prev?.value === "case" && punct(next, ":")) return true;
    if (next?.kind === "punct" && EQUALITY.has(next.value) && !(prev?.kind === "punct" && TIGHT.has(prev.value))) return true;
    if (prev?.kind === "punct" && EQUALITY.has(prev.value) && !(next?.kind === "punct" && TIGHT.has(next.value))) return true;
    if (punct(prev, "[") && punct(next, "]") && isOperand(toks[i - 2])) {
      const after = toks[i + 2];
      const assigned = (after?.kind === "punct" && ASSIGN.has(after.value)) || (punct(after, "||", "&&", "??", "%", "|", "&", "^") && punct(toks[i + 3], "="));
      return !assigned;
    }
    return READERS.has(this.calleeOf(i) ?? "");
  }

  /** The member called with the string at `i` as a whole argument: `get` in `a.get("x")`. */
  private calleeOf(i: number): string | null {
    const { toks } = this;
    const open = this.open[i]!;
    if (!punct(toks[open], "(") || !punct(toks[i - 1], "(", ",") || !punct(toks[i + 1], ",", ")")) return null;
    let k = open - 1;
    if (punct(toks[k], ">")) {
      for (let depth = 0; k >= 0; k--) {
        if (punct(toks[k], ">")) depth++;
        else if (punct(toks[k], "<") && --depth === 0) break;
      }
      k--;
    }
    return punct(toks[k - 1], ".", "?.") ? toks[k]!.value : null;
  }

  /** An element of an array literal that holds only constants, such as a list of header names. */
  private isListed(i: number): boolean {
    const { toks } = this;
    const open = this.open[i]!;
    if (!punct(toks[open], "[") || isOperand(toks[open - 1]) || !punct(toks[i - 1], "[", ",") || !punct(toks[i + 1], ",", "]")) return false;
    // `{ [name]: value }` is a computed key, not an array.
    if (punct(toks[open - 1], "{", ",") && punct(toks[this.scopes.match(open) + 1], ":")) return false;
    // A tuple type is written the same way but is not an array.
    if (punct(toks[open - 1], ":", "<", "|", "&") && punct(toks[this.scopes.match(open) + 1], "=", ";", ")", ">")) return false;
    return this.scopes.parts(open + 1, this.scopes.match(open)).every(({ from, to }) => {
      let at = from;
      const prefixed = punct(toks[at], "...", "-", "+", "!", "~") || toks[at]?.value === "typeof" || toks[at]?.value === "void";
      while (punct(toks[at], "...", "-", "+", "!", "~") || toks[at]?.value === "typeof" || toks[at]?.value === "void") at++;
      // A spread or a unary is an element of its own kind, whatever it applies to.
      if (prefixed && at === to - 1) return true;
      if (punct(toks[at], "[", "{")) return this.scopes.match(at) === to - 1;
      const t = toks[at]!;
      return at === to - 1 && (t.kind === "string" || t.kind === "number" || t.kind === "regex" || CONSTANTS.has(t.value));
    });
  }

  /** `x.set(name, origin)` inside a function that takes `origin: RegisteredOrigin`. */
  private isTypedSet(i: number): boolean {
    const { toks } = this;
    const open = this.open[i]!;
    if (this.calleeOf(i) !== "set" || toks[open - 2]?.value !== ".") return false;
    const args = this.scopes.parts(open + 1, this.scopes.match(open));
    const value = args.length === 2 && args[1]!.to - args[1]!.from === 1 ? toks[args[1]!.from]! : null;
    return value?.kind === "ident" && this.scopes.decls.some((d) =>
      d.kind === "param" && d.name === value.value && d.path.length === 0 && i >= d.scope.from && i < d.scope.to &&
      d.type !== undefined && d.type.to - d.type.from === 1 && toks[d.type.from]!.value === "RegisteredOrigin");
  }
}
