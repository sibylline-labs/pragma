/** Whether one call is certain to have run before another, read from tokens alone. A doubt is a finding. */

import type { LexTok } from "../parse/lex";
import { mentionsName, NamedCalls } from "./named-calls";
import { Scopes, type Span } from "./scopes";

/** Callees whose arguments run left to right. */
const IN_ORDER = new Set(["pipe", "flow", "andThen", "flatMap", "tap"]);
/** Callees that run a callback they are given before they finish: transactions and effect constructors. */
const RUNS_CALLBACK = ["transact", "transactSync", "transaction", "sync", "suspend", "promise", "tryPromise"];
/** Callees that finish only after what they are given has run. Any other call may drop, defer or fork it. */
const RUNS_ARGUMENTS = new Set([...IN_ORDER, ...RUNS_CALLBACK, "then", "all", "runPromise", "runSync"]);
/** Callees that run a function handed to them, once any input of theirs succeeds. */
const RUNS_HANDED = new Set(["tap", "flatMap", "andThen", "then", ...RUNS_CALLBACK]);
const RECOVERS = new Set(["catch", "catchAll", "catchAllCause", "catchCause", "catchTag", "catchTags", "orElse", "ignore", "either", "exit", "option"]);
const SHORT_CIRCUIT = ["&&", "||", "??", "&&=", "||=", "??=", "?", "?."];

const punct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);
const word = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "ident" && values.includes(t.value);

/** The tokens after a use that it has certainly run ahead of. */
interface Coverage {
  readonly from: number;
  readonly to: number;
  /** Arguments beside the use, which may run first or alongside. */
  readonly gaps: readonly Span[];
}

class Order {
  /** The innermost bracket around each token, or -1. */
  private readonly around: number[] = [];

  constructor(private readonly toks: readonly LexTok[], private readonly scopes: Scopes) {
    const open = [-1];
    toks.forEach((t, i) => {
      if (punct(t, ")", "]", "}") && open.length > 1) open.pop();
      this.around.push(open[open.length - 1]!);
      if (punct(t, "(", "[", "{")) open.push(i);
    });
  }

  coverage(use: number, handed: boolean): Coverage {
    let to = this.toks.length;
    const gaps: Span[] = [];
    const end = (at: number) => void (to = Math.min(to, at));
    let pos = use;
    let deferred = handed;
    let awaited = false;
    if (punct(this.toks[use + 1], "?.")) end(this.branchEnd(use));
    for (;;) {
      const open = this.around[pos]!;
      const inBrace = open < 0 || punct(this.toks[open], "{");
      let start = pos;
      let arrow = -1;
      for (; start - 1 > open; start--) {
        const k = start - 1;
        const t = this.toks[k]!;
        // The body of an unbraced `if` or loop ends the scan: its header may not let it run.
        if (this.closesControlHeader(k)) {
          end(this.branchEnd(pos));
          break;
        }
        if (punct(t, ";") || (punct(t, ",") && !inBrace) || (punct(t, "}") && this.closesBlock(k))) break;
        else if (punct(t, ")", "]", "}")) start = this.scopes.match(k) + 1;
        else if (punct(t, ...SHORT_CIRCUIT) || word(t, "else")) end(this.branchEnd(pos));
        else if (word(t, "await", "yield")) awaited = true;
        else if (punct(t, "=>")) arrow = k;
        if (!punct(t, ")", "]", "}") && this.scopes.breaksBefore(k)) {
          if (this.closesControlHeader(k - 1)) end(this.branchEnd(pos));
          start = k;
          break;
        }
      }
      if (arrow >= 0) {
        if (this.handedArrow(start, arrow, open)) (deferred = true), (awaited = false);
        else end(this.scopes.exprEnd(pos));
      }
      if (inBrace) {
        if (open >= 0) end(Math.min(this.scopes.match(open), this.nextCase(open, pos)));
        if ((deferred && !awaited) || this.recovers(pos, this.scopes.exprEnd(start))) end(this.scopes.exprEnd(start));
        return { from: use, to, gaps };
      }
      this.leave(open, pos, awaited, gaps, end);
      pos = open;
    }
  }

  /** What crossing the `(` or `[` at `open` does to the coverage of the use at `pos` inside it. */
  private leave(open: number, pos: number, awaited: boolean, gaps: Span[], end: (at: number) => void): void {
    const close = this.scopes.match(open);
    const before = this.toks[open - 1];
    const header = this.header(open);
    if (header === "if" || header === "while" || header === "switch") return;
    if (header === "for") return end(close);
    const call = punct(this.toks[open], "(") && this.isCallee(open - 1);
    const name = call ? this.callee(open) : "";
    // A parameter default or a destructuring default runs only when its value is missing.
    if (punct(this.toks[close + 1], "=>", "=") || (punct(this.toks[close + 1], "{", ":") && !this.ternaryBefore(open))) return end(close);
    if (call && !RUNS_ARGUMENTS.has(name) && !awaited) end(close);
    if ((call && !IN_ORDER.has(name)) || punct(this.toks[open], "[")) {
      const part = this.scopes.parts(open + 1, close).find((p) => p.from <= pos && pos < p.to);
      if (part && part.to < close) gaps.push({ from: part.to, to: close });
    }
  }

  private isCallee(i: number): boolean {
    const t = this.toks[i];
    return t?.kind === "ident" ? !word(t, "return", "await", "yield", "typeof", "void", "in", "of", "case", "throw", "else") : punct(t, ")", "]", ">", "?.");
  }

  /** The name called at `open`, past any type arguments. */
  private callee(open: number): string {
    let k = open - 1;
    if (punct(this.toks[k], ">")) {
      for (let depth = 0; k >= 0; k--) {
        if (punct(this.toks[k], ">")) depth++;
        else if (punct(this.toks[k], "<") && --depth === 0) break;
      }
      k--;
    }
    return this.toks[k]?.value ?? "";
  }

  /** Is the arrow at `arrow`, in the element that starts at `start`, run by the operator it is handed to? */
  private handedArrow(start: number, arrow: number, open: number): boolean {
    if (open < 0 || !punct(this.toks[open], "(") || !RUNS_HANDED.has(this.callee(open))) return false;
    if (this.callee(open) === "then" && start !== open + 1) return false;
    const head = word(this.toks[start], "async") ? start + 1 : start;
    if (head === arrow - 1) return true;
    if (!punct(this.toks[head], "(")) return false;
    const after = this.scopes.match(head) + 1;
    return after === arrow || punct(this.toks[after], ":");
  }

  /** The word that opens the `(` at `open`, reading `for await (` as `for`. */
  private header(open: number): string {
    const at = word(this.toks[open - 1], "await") && word(this.toks[open - 2], "for") ? open - 2 : open - 1;
    return this.toks[at]?.value ?? "";
  }

  private closesControlHeader(i: number): boolean {
    return punct(this.toks[i], ")") && ["if", "while", "for"].includes(this.header(this.scopes.match(i)));
  }

  /** Does the `}` at `i` close a statement block, as opposed to an object? */
  private closesBlock(i: number): boolean {
    const open = this.scopes.match(i);
    return punct(this.toks[open - 1], ")", ";", "{", "}") || word(this.toks[open - 1], "else", "try", "finally", "do");
  }

  /** Where the branch or operand that holds `pos` ends. */
  private branchEnd(pos: number): number {
    const end = this.scopes.exprEnd(pos);
    for (let i = pos + 1; i < end; i++) {
      if (punct(this.toks[i], "(", "[", "{")) i = this.scopes.match(i);
      else if (punct(this.toks[i], ":", "||", "??") || word(this.toks[i], "else")) return i;
    }
    return end;
  }

  /** The next clause of the switch whose body opens at `open`. */
  private nextCase(open: number, pos: number): number {
    const head = open - 1;
    if (!punct(this.toks[head], ")") || !word(this.toks[this.scopes.match(head) - 1], "switch")) return this.toks.length;
    for (let i = pos + 1; i < this.scopes.match(open); i++) {
      if (this.around[i] === open && word(this.toks[i], "case", "default")) return i;
    }
    return this.toks.length;
  }

  private ternaryBefore(open: number): boolean {
    for (let k = open - 1; k >= 0 && !punct(this.toks[k], ";", "{", "}"); k--) {
      if (punct(this.toks[k], "?")) return true;
    }
    return false;
  }

  /** Does the statement go on after a failure of what ran from `from`? */
  private recovers(from: number, to: number): boolean {
    for (let i = from + 1; i < to; i++) {
      if (punct(this.toks[i - 1], ".", "?.") && RECOVERS.has(this.toks[i]!.value)) return true;
    }
    return false;
  }
}

/** Lines that call `target` where no call of `before` is certain to have run first. */
export function unprecededCalls(toks: readonly LexTok[], before: string, target: string): readonly number[] {
  if (!mentionsName(toks, target)) return [];
  const scopes = new Scopes(toks);
  const order = new Order(toks, scopes);
  const uses = (name: string) => new NamedCalls(toks, scopes, name).uses();
  const covered = uses(before).map((u) => order.coverage(u.pos, u.handed !== undefined));
  const isCovered = (i: number) => covered.some((c) => c.from < i && i < c.to && !c.gaps.some((g) => g.from <= i && i < g.to));
  return uses(target).filter((u) => !isCovered(u.pos)).map((u) => u.line);
}
