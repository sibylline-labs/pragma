/** Which declaration a name refers to at a token, read from tokens alone. */

import { literalOf, type LexTok } from "../parse/lex";
import { extractModuleEdges } from "../parse/module-edges";
import { TokenCursor } from "../parse/static-value";

/** Token positions, `to` excluded. */
export interface Span {
  readonly from: number;
  readonly to: number;
}

export interface Decl {
  readonly name: string;
  /** Position of the name; -1 for an import. */
  readonly at: number;
  /** Where the name is visible. */
  readonly scope: Span;
  readonly kind: "const" | "variable" | "param" | "import" | "other";
  /** Position of the first token of the declarator or parameter that binds the name. */
  readonly target: number;
  /** Keys from the destructured value to the name; empty when nothing is destructured. `null` is a key that cannot be read. */
  readonly path: readonly (string | null)[];
  readonly type?: Span;
  readonly init?: Span;
  /** The default a destructuring pattern gives the name. */
  readonly fallback?: Span;
  readonly imported?: { readonly name: string; readonly from: string };
}

type PatternName = Pick<Decl, "at" | "path" | "fallback">;

const OPEN: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };
const CLOSE = new Set(Object.values(OPEN));
const DECLARE = new Set(["const", "let", "var"]);
/** Words that open `(...) {` without declaring anything in the brackets. */
const CONTROL = new Set(["if", "while", "for", "switch", "with", "await", "return"]);
/** A line that ends in one of these continues on the next. */
const EXPECTS_OPERAND = new Set([
  "yield", "await", "typeof", "new", "void", "delete", "in", "of", "instanceof", "as", "satisfies", "extends", "else", "case", "is", "keyof",
]);
/** A line that starts with one of these continues the one before. */
const CONTINUES = new Set(["as", "satisfies", "in", "of", "instanceof", "is", "extends", "else"]);

const punct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);
const word = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "ident" && (values.length === 0 || values.includes(t.value));

export class Scopes {
  readonly decls: readonly Decl[];
  private readonly found: Decl[] = [];
  private readonly byName = new Map<string, Decl[]>();
  /** The matching bracket of each bracket. */
  private readonly pair = new Map<number, number>();
  /** The innermost `{` around each token, or -1. */
  private readonly brace: number[] = [];
  /** Body spans of named function/method declarations, keyed by name token index. */
  private readonly bodies = new Map<number, Span>();

  constructor(readonly toks: readonly LexTok[]) {
    this.pairBrackets();
    for (const i of extractModuleEdges(toks).imports) {
      this.declare({ name: i.local, at: -1, target: -1, path: [], kind: "import", scope: { from: 0, to: toks.length }, imported: { name: i.imported, from: i.from } });
    }
    toks.forEach((t, i) => {
      if (punct(t, "(")) this.readParams(i);
      else if (punct(t, "=>") && word(toks[i - 1])) this.declare({ name: toks[i - 1]!.value, at: i - 1, target: i - 1, path: [], kind: "param", scope: { from: i - 1, to: this.bodyEnd(i + 1) } });
      else if (t.kind === "ident" && !punct(toks[i - 1], ".", "?.")) this.readKeyword(i);
    });
    this.decls = this.found;
  }

  /** The innermost declaration of `name` visible at `pos`. */
  find(name: string, pos: number): Decl | undefined {
    let best: Decl | undefined;
    for (const d of this.byName.get(name) ?? []) {
      if (pos < d.scope.from || pos >= d.scope.to) continue;
      if (!best || d.scope.to - d.scope.from < best.scope.to - best.scope.from) best = d;
    }
    return best;
  }

  /** The bracket that closes or opens the one at `i`; the end of file when there is none. */
  match(i: number): number {
    return this.pair.get(i) ?? this.toks.length;
  }

  /** Body span of a named `function` or method declaration whose name sits at token `at`. */
  fnBody(at: number): Span | undefined {
    return this.bodies.get(at);
  }

  /** The comma-separated parts between two brackets. */
  parts(from: number, to: number): readonly Span[] {
    const out: Span[] = [];
    for (let i = from; i < to; ) {
      const end = Math.min(this.exprEnd(i, false), to);
      if (end > i) out.push({ from: i, to: end });
      i = end + 1;
    }
    return out;
  }

  /** The end of the expression at `from`: a comma, a semicolon, a closing bracket or, with `asi`, a line break that ends a statement. */
  exprEnd(from: number, asi = true): number {
    let i = from;
    while (i < this.toks.length) {
      const t = this.toks[i]!;
      if (punct(t, ",", ";") || (t.kind === "punct" && CLOSE.has(t.value)) || (asi && i > from && this.breaksBefore(i))) return i;
      i = this.skip(i);
    }
    return i;
  }

  /** Past one token, one bracketed group, or the type arguments of a call. */
  private skip(i: number): number {
    const t = this.toks[i]!;
    if (t.kind === "punct" && OPEN[t.value]) return this.match(i) + 1;
    if (punct(t, "<") && word(this.toks[i - 1])) {
      const c = new TokenCursor(this.toks, i);
      if (c.skipAngles() && c.isPunct("(")) return c.pos;
    }
    return i + 1;
  }

  /** Does a line break before the token at `i` end a statement? */
  breaksBefore(i: number): boolean {
    const t = this.toks[i]!;
    const prev = this.toks[i - 1]!;
    if (t.line <= prev.line) return false;
    const ended = prev.kind === "punct" ? CLOSE.has(prev.value) || prev.value === ">" : !(prev.kind === "ident" && EXPECTS_OPERAND.has(prev.value));
    const starts = t.kind === "ident" ? !CONTINUES.has(t.value) : t.kind === "string" || t.kind === "number" || punct(t, "{", "@", "#");
    return ended && starts;
  }

  /** The end of the type at `from`. A `{` that no type operator precedes starts a function body. */
  typeEnd(from: number, returnType: boolean): number {
    let angle = 0;
    let i = from;
    while (i < this.toks.length) {
      const t = this.toks[i]!;
      const prev = this.toks[i - 1];
      if (angle === 0 && (punct(t, ",", ";", "=") || (t.kind === "punct" && CLOSE.has(t.value)) || (i > from && this.breaksBefore(i)))) return i;
      if (returnType && angle === 0 && punct(t, "=>")) return i;
      if (angle === 0 && i > from && punct(t, "{") && !punct(prev, "|", "&", "=>", ":", "?") && !word(prev, "extends", "is", "keyof")) return i;
      if (punct(t, "<")) angle++;
      else if (punct(t, ">")) angle = Math.max(0, angle - 1);
      // The lexer joins the `>` that closes type arguments to the `=` after it.
      else if (angle > 0 && punct(t, ">=", ">>=")) return i;
      i = t.kind === "punct" && OPEN[t.value] ? this.match(i) + 1 : i + 1;
    }
    return i;
  }

  private bodyEnd(from: number): number {
    return punct(this.toks[from], "{") ? this.match(from) + 1 : this.exprEnd(from);
  }

  private pairBrackets(): void {
    const open: number[] = [];
    const braces = [-1];
    this.toks.forEach((t, i) => {
      if (punct(t, "}")) braces.pop();
      this.brace.push(braces[braces.length - 1] ?? -1);
      if (punct(t, "{")) braces.push(i);
      if (t.kind !== "punct") return;
      if (OPEN[t.value]) open.push(i);
      else if (CLOSE.has(t.value)) {
        const from = open.pop();
        if (from !== undefined) this.pair.set(from, i).set(i, from);
      }
    });
  }

  private block(i: number): Span {
    const open = this.brace[i] ?? -1;
    return open < 0 ? { from: 0, to: this.toks.length } : { from: open + 1, to: this.match(open) };
  }

  private declare(d: Decl): void {
    this.found.push(d);
    const same = this.byName.get(d.name);
    if (same) same.push(d);
    else this.byName.set(d.name, [d]);
  }

  private readKeyword(i: number): void {
    const { toks } = this;
    const t = toks[i]!;
    const next = toks[i + 1];
    if (DECLARE.has(t.value) && (punct(next, "{", "[") || (word(next) && !word(next, "enum", "in", "of")))) {
      const head = punct(toks[i - 1], "(") && (word(toks[i - 2], "for") || (word(toks[i - 2], "await") && word(toks[i - 3], "for")));
      const scope = head ? { from: i, to: this.bodyEnd(this.match(i - 1) + 1) } : this.block(i);
      this.readBindings(i + 1, toks.length, t.value === "const" ? "const" : "variable", scope, true);
    } else if (["function", "class", "enum", "namespace"].includes(t.value)) {
      const at = punct(next, "*") ? i + 2 : i + 1;
      if (word(toks[at]) && !word(toks[at], "extends")) this.declare({ name: toks[at]!.value, at, target: at, path: [], kind: "other", scope: this.block(i) });
    }
  }

  /** The parameters of an arrow, function, method, accessor or catch clause whose list opens at `open`. */
  private readParams(open: number): void {
    const { toks } = this;
    const close = this.match(open);
    let before = open - 1;
    if (punct(toks[before], ">")) {
      for (let depth = 0; before >= 0; before--) {
        if (punct(toks[before], ">")) depth++;
        else if (punct(toks[before], "<") && --depth === 0) break;
      }
      before--;
    }
    const typed = punct(toks[close + 1], ":") && !punct(toks[before], "?");
    const body = typed ? this.typeEnd(close + 2, true) : close + 1;
    const arrow = punct(toks[body], "=>");
    const named = toks[before]?.kind === "string" || punct(toks[before], "]", "*") || (word(toks[before]) && !CONTROL.has(toks[before]!.value));
    if (!arrow && !(named && punct(toks[body], "{"))) return;
    const end = this.bodyEnd(arrow ? body + 1 : body);
    if (!arrow && word(toks[before])) this.bodies.set(before, { from: body, to: end });
    const scope = { from: open + 1, to: end };
    this.readBindings(open + 1, close, "param", scope, false);
  }

  /** `target [?] [: type] [= init]`, separated by commas. */
  private readBindings(from: number, to: number, kind: Decl["kind"], scope: Span, asi: boolean): void {
    const { toks } = this;
    let i = from;
    while (i < to) {
      const target = i;
      while (kind === "param" && word(toks[i], "public", "private", "protected", "readonly", "override") && (word(toks[i + 1]) || punct(toks[i + 1], "{"))) i++;
      if (punct(toks[i], "...")) i++;
      const names: PatternName[] = [];
      if (word(toks[i])) names.push({ at: i, path: [] });
      else if (punct(toks[i], "{", "[")) this.readPattern(i, [], names);
      i = punct(toks[i], "{", "[") ? this.match(i) + 1 : i + 1;
      if (punct(toks[i], "?", "!")) i++;
      let type: Span | undefined;
      if (punct(toks[i], ":")) {
        type = { from: i + 1, to: this.typeEnd(i + 1, false) };
        i = type.to;
      }
      let init: Span | undefined;
      if (punct(toks[i], "=", ">=", ">>=")) {
        init = { from: i + 1, to: this.exprEnd(i + 1, asi) };
        i = init.to;
      }
      for (const { at, path, fallback } of names) {
        this.declare({ name: toks[at]!.value, at, target, path, kind, scope, ...(type ? { type } : {}), ...(init ? { init } : {}), ...(fallback ? { fallback } : {}) });
      }
      if (asi && !punct(toks[i], ",")) return;
      if (!asi && !punct(toks[i], ",")) i = this.exprEnd(i, false);
      i++;
    }
  }

  private readPattern(open: number, prefix: readonly (string | null)[], out: PatternName[]): void {
    const { toks } = this;
    const object = punct(toks[open], "{");
    this.parts(open + 1, this.match(open)).forEach((part, index) => {
      let at = part.from;
      let key: string | null = object ? null : String(index);
      if (punct(toks[at], "...")) (at++, (key = null));
      else if (object) {
        key = word(toks[at]) ? toks[at]!.value : literalOf(toks[punct(toks[at], "[") ? at + 1 : at]);
        const after = punct(toks[at], "[") ? this.match(at) + 1 : at + 1;
        if (punct(toks[after], ":")) at = after + 1;
      }
      const path = [...prefix, key];
      if (punct(toks[at], "{", "[")) this.readPattern(at, path, out);
      else if (word(toks[at])) out.push({ at, path, ...(punct(toks[at + 1], "=") ? { fallback: { from: at + 2, to: part.to } } : {}) });
    });
  }
}
