/** Where a function is used, found by what a name refers to: renamed, indexed, cast and handed-on uses included. */

import { literalOf, type LexTok } from "../parse/lex";
import { Scopes, type Decl, type Span } from "./scopes";

interface NameUse {
  /** Position of the token that names the function. */
  readonly pos: number;
  readonly line: number;
  /** The arguments of a call; null when they cannot be read, as in `f.apply(x, list)`. */
  readonly args?: Span | null;
  /** Start of the argument, when the function is handed by name to an operator that calls it. */
  readonly handed?: number;
}

/** Operators that call the function handed to them with a value. */
const PASSES_VALUE = new Set(["flatMap", "andThen", "map", "tap", "then", "forEach", "pipe"]);
/** Words that open `(...)` or `name(` without being a callee or a member modifier. */
const BEFORE_OPERAND = new Set([
  "return", "await", "yield", "typeof", "void", "delete", "in", "of", "instanceof", "case", "throw", "else", "do", "new", "default", "as", "satisfies", "extends",
]);
const CONTROL = new Set(["if", "while", "for", "switch", "with", "catch"]);
const MODIFIERS = new Set(["async", "static", "public", "private", "protected", "override"]);

/** Tokens a class or interface header may run to. A longer one is not recognised. */
const MAX_HEADER = 500;

const punct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);
const word = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "ident" && (values.length === 0 || values.includes(t.value));
const wordIn = (t: LexTok | undefined, set: ReadonlySet<string>): boolean => t?.kind === "ident" && set.has(t.value);

/** Puts the tokens of each `${…}` in the stream, as `(template, …)`, so they are read in the scope around them. */
export function inlineTemplates(toks: readonly LexTok[]): readonly LexTok[] {
  if (!toks.some((t) => t.subs)) return toks;
  return toks.flatMap((t) => {
    if (!t.subs) return [t];
    const at = (value: string, line: number): LexTok => ({ kind: "punct", value, line });
    const inner = t.subs.flatMap((sub) => [at(",", sub[0]?.line ?? t.line), ...inlineTemplates(sub)]);
    return [at("(", t.line), { kind: t.kind, value: t.value, line: t.line }, ...inner, at(")", inner[inner.length - 1]?.line ?? t.line)];
  });
}

export class NamedCalls {
  /** The innermost bracket around each token, or -1. */
  private readonly around: number[] = [];
  private readonly resolved = new Map<Decl, boolean>();

  constructor(private readonly toks: readonly LexTok[], private readonly scopes: Scopes, private readonly name: string) {
    const open = [-1];
    toks.forEach((t, i) => {
      if (punct(t, ")", "]", "}") && open.length > 1) open.pop();
      this.around.push(open[open.length - 1]!);
      if (punct(t, "(", "[", "{")) open.push(i);
    });
  }

  uses(): readonly NameUse[] {
    return this.toks.flatMap((t, i) => {
      const span = this.reference(i);
      const use = span && !(t.kind === "ident" && this.declares(i)) ? this.use(span) : null;
      return use ? [{ pos: i, line: t.line, ...use }] : [];
    });
  }

  /** The expression that reads the function through the token at `i`: `name`, `a.name`, `a["name"]` or an alias. */
  private reference(i: number): Span | null {
    const t = this.toks[i];
    if (t?.kind === "ident") {
      const member = punct(this.toks[i - 1], ".", "?.", "#");
      if (t.value !== this.name && (member || !this.aliased(this.scopes.find(t.value, i)))) return null;
      return { from: this.operandStart(i), to: i + 1 };
    }
    if (literalOf(t) !== this.name || !punct(this.toks[i - 1], "[") || !punct(this.toks[i + 1], "]")) return null;
    return this.endsOperand(i - 2) ? { from: this.operandStart(i + 1), to: i + 2 } : null;
  }

  private aliased(d: Decl | undefined): boolean {
    if (!d) return false;
    const known = this.resolved.get(d);
    if (known !== undefined) return known;
    this.resolved.set(d, false);
    const is = d.imported ? d.imported.name === this.name
      : d.path.length > 0 ? d.path[d.path.length - 1] === this.name || (d.fallback !== undefined && this.answers(d.fallback))
      : d.init !== undefined && this.answers(d.init);
    this.resolved.set(d, is);
    return is;
  }

  /** Is the function, or a branch of a conditional that is the function, the whole of an expression? */
  private answers({ from, to }: Span): boolean {
    const close = punct(this.toks[from], "(") ? this.scopes.match(from) : to;
    if (close < to && this.reaches(close + 1, to)) return this.answers({ from: from + 1, to: close });
    const branches: Span[] = [];
    let start = from;
    let cast = false;
    for (let i = from; i < to; i++) {
      if (word(this.toks[i], "as", "satisfies")) cast = true;
      if (punct(this.toks[i], "=>") && !cast) return false;
      if (punct(this.toks[i], "(", "[", "{")) i = this.scopes.match(i);
      else if (punct(this.toks[i], "?", ":", "??", "||", "&&")) (branches.push({ from: start, to: i }), (start = i + 1));
    }
    if (branches.length > 0) return [...branches, { from: start, to }].some((b) => this.answers(b));
    for (let i = from; i < to; i++) {
      const span = this.reference(i);
      if (span?.from === from && this.reaches(this.pastBind(span.to), to)) return true;
    }
    return false;
  }

  /** What is done with the function read by `span`. Wiring, such as an argument of any other call, is no use. */
  private use(span: Span): Omit<NameUse, "pos" | "line"> | null {
    let { from, to } = span;
    for (;;) {
      to = this.pastBind(to);
      const args = this.argsAt(to);
      if (args) return { args };
      if (punct(this.toks[to], ".", "?.") && word(this.toks[to + 1], "call", "apply", "bind")) {
        const given = this.argsAt(to + 2);
        if (given) return { args: this.toks[to + 1]!.value === "apply" ? null : { from: (this.scopes.parts(given.from, given.to)[0]?.to ?? given.to - 1) + 1, to: given.to } };
      }
      const open = this.around[from]!;
      if (!punct(this.toks[open], "(")) return null;
      const close = this.scopes.match(open);
      const parts = this.scopes.parts(open + 1, close);
      const index = parts.findIndex((p) => p.from <= from && from < p.to);
      if (index < 0 || !this.answers(parts[index]!) || wordIn(this.toks[open - 1], CONTROL)) return null;
      if (this.endsOperand(open - 1) || punct(this.toks[open - 1], ">", "?.")) return this.passedTo(open, index) ? { handed: parts[index]!.from } : null;
      if (index !== parts.length - 1) return null;
      from = open;
      to = close + 1;
    }
  }

  private passedTo(open: number, index: number): boolean {
    let k = punct(this.toks[open - 1], "?.") ? open - 2 : open - 1;
    if (punct(this.toks[k], ">")) {
      for (let depth = 0; k >= 0; k--) {
        if (punct(this.toks[k], ">")) depth++;
        else if (punct(this.toks[k], "<") && --depth === 0) break;
      }
      k--;
    }
    return wordIn(this.toks[k], PASSES_VALUE) && !(this.toks[k]!.value === "pipe" && index === 0 && !punct(this.toks[k - 1], ".", "?."));
  }

  /** Does the expression that ends at `k` fill the span up to `to`, with at most a cast after it? */
  private reaches(k: number, to: number): boolean {
    return k === to || (k < to && word(this.toks[k], "as", "satisfies"));
  }

  /** Past `!` and `.bind(self)`, which answer the same function. */
  private pastBind(at: number): number {
    let k = at;
    for (;;) {
      if (punct(this.toks[k], "!")) k++;
      else if (punct(this.toks[k], ".", "?.") && word(this.toks[k + 1], "bind")) {
        const args = this.argsAt(k + 2);
        if (!args || this.scopes.parts(args.from, args.to).length !== 1) return k;
        k = args.to + 1;
      } else return k;
    }
  }

  /** The arguments of a call whose callee ends at `at`. Type arguments may hold object types. */
  private argsAt(at: number): Span | null {
    let k = punct(this.toks[at], "?.") ? at + 1 : at;
    if (punct(this.toks[k], "<")) {
      for (let depth = 0; k < this.toks.length; k++) {
        if (punct(this.toks[k], "(", "[", "{")) k = this.scopes.match(k);
        else if (punct(this.toks[k], "<")) depth++;
        else if (punct(this.toks[k], ">") && --depth === 0) break;
        else if (punct(this.toks[k], ";", ")", "]", "}")) return null;
      }
      k++;
    }
    return punct(this.toks[k], "(") ? { from: k + 1, to: this.scopes.match(k) } : null;
  }

  private endsOperand(i: number): boolean {
    const t = this.toks[i];
    return word(t) ? !wordIn(t, BEFORE_OPERAND) : punct(t, ")", "]", "!", "?.");
  }

  /** The first token of the member chain that ends at `i`. */
  private operandStart(i: number): number {
    let k = i;
    for (;;) {
      if (punct(this.toks[k], "!", "?.")) k--;
      else if (punct(this.toks[k], ")", "]")) {
        const open = this.scopes.match(k);
        if (!this.endsOperand(open - 1)) return open;
        k = open - 1;
      } else {
        if (punct(this.toks[k - 1], "#")) k--;
        if (!punct(this.toks[k - 1], ".", "?.")) return k;
        k -= 2;
      }
    }
  }

  /** Is the name at `i` being declared, as a function or as a member of a class, a type or an object? */
  private declares(i: number): boolean {
    const { toks } = this;
    if (word(toks[i - 1], "function") || (punct(toks[i - 1], "*") && word(toks[i - 2], "function"))) return true;
    const open = this.around[i]!;
    const args = this.argsAt(i + 1);
    if (!punct(toks[open], "{") || !args) return false;
    let k = punct(toks[i - 1], "#") ? i - 2 : i - 1;
    if (punct(toks[k], "*") && (punct(toks[k - 1], "{", "}", ",", ";") || wordIn(toks[k - 1], MODIFIERS))) k--;
    // No expression puts a name straight after an operand, so one there starts a member.
    const prev = toks[k];
    const starts = punct(prev, "{", "}", ",", ";", ")", "]") || (prev?.kind !== "punct" && !wordIn(prev, BEFORE_OPERAND))
      || (punct(prev, ">") && toks[i]!.line > prev!.line);
    if (!starts) return false;
    if (this.opensTypeBody(open)) return true;
    const before = toks[open - 1];
    const value = punct(before, "=", ">=", "(", ",", "[", ":", "?", "&", "|", "&&", "||", "??", "<") || wordIn(before, BEFORE_OPERAND);
    const after = toks[args.to + 1];
    return value && (punct(after, ":") || (punct(after, "{") && after!.line === toks[args.to]!.line));
  }

  /** Does the `{` at `open` open the body of a class or an interface? */
  private opensTypeBody(open: number): boolean {
    let angles = 0;
    for (let k = open - 1; k >= Math.max(0, open - MAX_HEADER); k--) {
      const t = this.toks[k];
      if (punct(t, ">")) angles++;
      else if (punct(t, "<")) angles--;
      else if (punct(t, ")", "]") || (angles > 0 && punct(t, "}"))) k = this.scopes.match(k);
      else if (angles > 0) continue;
      else if (word(t, "class", "interface") && !punct(this.toks[k - 1], ".", "?.") && !punct(this.toks[k + 1], ":", ",")) return true;
      else if (word(t, "function") || (t!.kind === "punct" && !punct(t, ",", "."))) return false;
    }
    return false;
  }
}

/** Could a file with these tokens use `name`? */
export const mentionsName = (toks: readonly LexTok[], name: string): boolean => toks.some((t) => t.value === name);

/**
 * Lines that call `target` with no call of `before` ahead of them in the same or an
 * enclosing block. A `before` inside a branch does not count for code after it.
 */
export function unprecededCalls(toks: readonly LexTok[], before: string, target: string): readonly number[] {
  if (!mentionsName(toks, target)) return [];
  const scopes = new Scopes(toks);
  const at = (name: string) => new Set(new NamedCalls(toks, scopes, name).uses().map((u) => u.pos));
  const [first, then] = [at(before), at(target)];
  const lines: number[] = [];
  const blocks = [false];
  toks.forEach((t, i) => {
    if (punct(t, "{")) blocks.push(blocks[blocks.length - 1]!);
    else if (punct(t, "}") && blocks.length > 1) blocks.pop();
    else if (first.has(i)) blocks[blocks.length - 1] = true;
    else if (then.has(i) && !blocks[blocks.length - 1]) lines.push(t.line);
  });
  return lines;
}
