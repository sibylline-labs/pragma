/**
 * Static values over `lexTs` tokens: string literals, arrays, object literals and calls,
 * with everything else opaque. Nothing is evaluated; an opaque value is skipped over its
 * balanced brackets so the reader can say exactly which element it could not read.
 * Pure (zero I/O).
 */

import { literalOf, type LexTok } from "./lex";

/** Is `t` punctuation with one of `values`? */
export const punct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);
/** Is `t` an identifier, and one of `values` when any are given? */
export const word = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "ident" && (values.length === 0 || values.includes(t.value));

export type StaticValue =
  | { readonly t: "str"; readonly v: string; readonly line: number }
  | { readonly t: "arr"; readonly items: readonly StaticValue[]; readonly line: number }
  | { readonly t: "obj"; readonly members: readonly StaticMember[]; readonly line: number }
  | { readonly t: "call"; readonly callee: string; readonly args: readonly StaticValue[]; readonly line: number }
  | { readonly t: "opaque"; readonly line: number };

/** An object member. `key` is null for a spread or computed key; `shorthand` for `{ a }`. */
export interface StaticMember {
  readonly key: string | null;
  readonly shorthand: boolean;
  readonly value: StaticValue;
  readonly line: number;
}

const OPEN: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set([")", "]", "}"]);

export class TokenCursor {
  /** How many spread operands the reader is inside. */
  spreadDepth = 0;

  constructor(readonly toks: readonly LexTok[], public pos = 0) {}

  peek(o = 0): LexTok | undefined {
    return this.toks[this.pos + o];
  }

  isPunct(v: string, o = 0): boolean {
    const t = this.peek(o);
    return t !== undefined && t.kind === "punct" && t.value === v;
  }

  isIdent(v?: string, o = 0): boolean {
    const t = this.peek(o);
    return t !== undefined && t.kind === "ident" && (v === undefined || t.value === v);
  }

  /** Skip one token, or a whole bracketed group when it opens one. */
  skipOne(): void {
    const t = this.peek();
    if (t === undefined) return;
    if (t.kind === "punct" && OPEN[t.value] !== undefined) {
      this.skipGroup();
      return;
    }
    this.pos++;
  }

  /** At an opening bracket: move past its matching closer. */
  skipGroup(): void {
    let depth = 0;
    while (this.pos < this.toks.length) {
      const t = this.toks[this.pos]!;
      this.pos++;
      if (t.kind !== "punct") continue;
      if (OPEN[t.value] !== undefined) depth++;
      else if (CLOSERS.has(t.value)) {
        depth--;
        if (depth <= 0) return;
      }
    }
  }

  /**
   * Skip until a depth-0 token in `stop` (not consumed) or the end. With `asi`, a line that
   * starts a new statement (`export`, `const`, …) also stops it, as automatic semicolon
   * insertion would.
   */
  skipUntil(stop: ReadonlySet<string>, asi = false): void {
    while (this.pos < this.toks.length) {
      const t = this.toks[this.pos]!;
      if (t.kind === "punct" && (stop.has(t.value) || CLOSERS.has(t.value))) return;
      if (asi && newStatement(this)) return;
      this.skipOne();
    }
  }

  /** At `<`: skip a balanced type-argument list; false (position kept) when it does not close. */
  skipAngles(): boolean {
    const start = this.pos;
    let depth = 0;
    while (this.pos < this.toks.length) {
      const t = this.toks[this.pos]!;
      if (t.kind === "punct") {
        if (t.value === "<") depth++;
        else if (t.value === ">") {
          depth--;
          if (depth === 0) {
            this.pos++;
            return true;
          }
        } else if (t.value === ";" || t.value === "{" || t.value === "}") break;
        else if (OPEN[t.value] !== undefined) {
          this.skipGroup();
          continue;
        }
      }
      this.pos++;
    }
    this.pos = start;
    return false;
  }
}

const PROPERTY_RE = /^[A-Za-z_$][\w$]*$/;

/** `.b`, `?.b`, `["b"]` and the non-null `!` all name the same value as `a.b`. */
export function readMemberPath(c: TokenCursor, parts: string[]): void {
  for (;;) {
    if (c.isPunct("?.") && c.isPunct("[", 1)) c.pos++;
    if ((c.isPunct(".") || c.isPunct("?.")) && c.isIdent(undefined, 1)) {
      parts.push(c.peek(1)!.value);
      c.pos += 2;
    } else if (c.isPunct("[") && c.isPunct("]", 2) && PROPERTY_RE.test(literalOf(c.peek(1)!) ?? "")) {
      parts.push(literalOf(c.peek(1)!)!);
      c.pos += 3;
    } else if (c.isPunct("!") && c.peek()!.line === c.peek(-1)!.line) c.pos++;
    else return;
  }
}

const VALUE_END = new Set([",", ";"]);
const STATEMENT_WORDS = new Set(["export", "import", "const", "let", "var", "type", "interface", "function", "class", "enum", "declare", "default"]);

/** Does the cursor sit on the first token of a new line that starts a statement? */
function newStatement(c: TokenCursor): boolean {
  const t = c.peek();
  const prev = c.peek(-1);
  return t !== undefined && prev !== undefined && t.line > prev.line && t.kind === "ident" && STATEMENT_WORDS.has(t.value);
}

/** At `(`: read the call's arguments and move past the closing `)`. */
export function readArgs(c: TokenCursor): StaticValue[] {
  c.pos++;
  const args: StaticValue[] = [];
  while (c.peek() !== undefined && !c.isPunct(")")) {
    if (c.isPunct(",")) {
      c.pos++;
      continue;
    }
    args.push(readValue(c));
    if (!c.isPunct(",") && !c.isPunct(")")) c.skipUntil(VALUE_END);
  }
  c.pos++;
  return args;
}

/** Read the value at the cursor; stops before a depth-0 `,` `;` or closer. */
export function readValue(c: TokenCursor): StaticValue {
  const t = c.peek();
  const line = t?.line ?? 0;
  let value: StaticValue = { t: "opaque", line };
  if (t === undefined) return value;

  const lit = literalOf(t);
  if (lit !== null) {
    c.pos++;
    value = { t: "str", v: lit, line };
  } else if (t.kind === "punct" && t.value === "[") {
    c.pos++;
    const items: StaticValue[] = [];
    while (c.peek() !== undefined && !c.isPunct("]")) {
      if (c.isPunct(",")) {
        c.pos++;
        continue;
      }
      if (c.isPunct("...")) {
        const l = c.peek()!.line;
        c.skipUntil(VALUE_END);
        items.push({ t: "opaque", line: l });
        continue;
      }
      items.push(readValue(c));
      if (!c.isPunct(",") && !c.isPunct("]")) c.skipUntil(VALUE_END);
    }
    c.pos++;
    value = { t: "arr", items, line };
  } else if (t.kind === "punct" && t.value === "{") {
    value = readObject(c);
  } else if (t.kind === "ident") {
    const start = c.pos;
    const parts = [t.value];
    c.pos++;
    while ((c.isPunct(".") || c.isPunct("?.")) && c.isIdent(undefined, 1)) {
      parts.push(c.peek(1)!.value);
      c.pos += 2;
    }
    if (c.isPunct("<")) c.skipAngles();
    if (c.isPunct("(")) {
      value = { t: "call", callee: parts.join("."), args: readArgs(c), line };
    } else {
      c.pos = start;
      c.skipOne();
      value = { t: "opaque", line };
    }
  } else {
    c.skipOne();
  }

  // `as const`, `as T`, `satisfies T` keep the value; anything else makes it opaque.
  if (c.isIdent("as") || c.isIdent("satisfies")) {
    c.skipUntil(VALUE_END, true);
    return value;
  }
  const next = c.peek();
  if (next !== undefined && !newStatement(c) && !(next.kind === "punct" && (VALUE_END.has(next.value) || CLOSERS.has(next.value)))) {
    c.skipUntil(VALUE_END);
    return { t: "opaque", line };
  }
  return value;
}

function readObject(c: TokenCursor): StaticValue {
  const line = c.peek()!.line;
  c.pos++;
  const members: StaticMember[] = [];
  while (c.peek() !== undefined && !c.isPunct("}")) {
    if (c.isPunct(",")) {
      c.pos++;
      continue;
    }
    const k = c.peek()!;
    if (k.kind === "punct" && k.value === "...") {
      c.skipUntil(VALUE_END);
      members.push({ key: null, shorthand: false, value: { t: "opaque", line: k.line }, line: k.line });
      continue;
    }
    if (k.kind === "punct" && k.value === "[") {
      c.skipGroup();
      if (c.isPunct(":")) c.pos++;
      c.skipUntil(VALUE_END);
      members.push({ key: null, shorthand: false, value: { t: "opaque", line: k.line }, line: k.line });
      continue;
    }
    const key = k.kind === "ident" || k.kind === "number" ? k.value : literalOf(k);
    c.pos++;
    if (key !== null && (c.isPunct(",") || c.isPunct("}"))) {
      members.push({ key, shorthand: true, value: { t: "opaque", line: k.line }, line: k.line });
      continue;
    }
    if (key !== null && c.isPunct(":")) {
      c.pos++;
      members.push({ key, shorthand: false, value: readValue(c), line: k.line });
      if (!c.isPunct(",") && !c.isPunct("}")) c.skipUntil(VALUE_END);
      continue;
    }
    // A method, accessor or anything else: keep the key, the value is opaque.
    c.skipUntil(VALUE_END);
    members.push({ key, shorthand: false, value: { t: "opaque", line: k.line }, line: k.line });
  }
  c.pos++;
  return { t: "obj", members, line };
}
