/**
 * Expressions of the `cloudflare.config.ts` subset: literals, objects, arrays, functions, calls,
 * ternaries, templates and spreads, with type syntax skipped. Nothing is evaluated: an expression
 * outside the subset is `opaque`. Pure (zero I/O).
 */

import type { LexTok } from "../../events/lex";
import { TokenCursor } from "../../events/static-value";
import { ConfigUnreadable, type Expr, type Member, type Param, type Pattern, type Stmt } from "./ast";

const PRECEDENCE: Readonly<Record<string, number>> = {
  "??": 1, "||": 1, "&&": 2, "|": 3, "^": 3, "&": 3, "===": 4, "!==": 4, "==": 4, "!=": 4,
  "<": 5, ">": 5, "<=": 5, ">=": 5, in: 5, instanceof: 5, "+": 6, "-": 6, "*": 7, "/": 7, "%": 7, "**": 7,
};
const LITERALS: Readonly<Record<string, boolean | null | undefined>> = { true: true, false: false, null: null, undefined: undefined };
const OPAQUE_PREFIX = new Set(["typeof", "void", "await", "new", "delete", "yield"]);
const CLOSERS = new Set([")", "]", "}"]);
const TYPE_END = new Set([",", ";", "?", ":", "=", "=>", "&&", "||", "??", "===", "!==", "==", "!="]);

export abstract class ExprParser {
  protected readonly c: TokenCursor;

  constructor(toks: readonly LexTok[]) {
    this.c = new TokenCursor(toks);
  }

  protected get line(): number {
    return (this.c.peek() ?? this.c.peek(-1))?.line ?? 1;
  }

  protected fail(what: string): never {
    throw new ConfigUnreadable(`line ${this.line}: ${what}`);
  }

  protected eat(v: string): boolean {
    if (!this.c.isPunct(v)) return false;
    this.c.pos++;
    return true;
  }

  protected expect(v: string): void {
    if (!this.eat(v)) this.fail(`expected \`${v}\``);
  }

  protected ident(): string {
    if (!this.c.isIdent()) this.fail("expected a name");
    return this.c.toks[this.c.pos++]!.value;
  }

  protected startsLine(): boolean {
    const t = this.c.peek();
    const prev = this.c.peek(-1);
    return t !== undefined && prev !== undefined && t.line > prev.line;
  }

  /** Skip a type; stops before a depth-0 closer or `stop` token, or a line that cannot continue it. */
  protected skipType(stop: ReadonlySet<string>): void {
    let angle = 0;
    for (let first = true; this.c.peek() !== undefined; first = false) {
      const t = this.c.peek()!;
      const joins = (o: number) => this.c.isPunct("|", o) || this.c.isPunct("&", o);
      if (angle === 0 && !first) {
        if (t.kind === "punct" && (stop.has(t.value) || CLOSERS.has(t.value))) return;
        if (t.kind === "ident" && (t.value === "as" || t.value === "satisfies")) return;
        if (this.startsLine() && !joins(0) && !joins(-1)) return;
      }
      if (this.c.isPunct("<")) angle++;
      else if (this.c.isPunct(">")) angle--;
      this.c.skipOne();
    }
  }

  /** A `{ … }` statement list. */
  protected abstract block(): Stmt[];

  /** A template literal's text and `${…}` expressions, in order. */
  protected abstract template(t: LexTok): (string | Expr)[];

  expr(): Expr {
    const test = this.binary(0);
    const line = this.line;
    if (!this.eat("?")) {
      if (this.c.isPunct("=")) this.fail("an assignment is outside the static subset");
      return test;
    }
    const yes = this.expr();
    this.expect(":");
    return { t: "cond", test, yes, no: this.expr(), line };
  }

  protected binary(min: number): Expr {
    let l = this.unary();
    for (;;) {
      const t = this.c.peek();
      if (t === undefined || (t.kind !== "punct" && t.kind !== "ident")) return l;
      const prec = Object.hasOwn(PRECEDENCE, t.value) ? PRECEDENCE[t.value]! : 0;
      if (prec <= min) return l;
      this.c.pos++;
      l = { t: "bin", op: t.value, l, r: this.binary(prec), line: t.line };
    }
  }

  protected unary(): Expr {
    const line = this.line;
    if (this.eat("!")) return { t: "not", e: this.unary(), line };
    if (this.eat("-")) {
      const e = this.unary();
      return e.t === "lit" && typeof e.v === "number" ? { t: "lit", v: -e.v, line } : { t: "opaque", line };
    }
    const t = this.c.peek();
    if (t?.kind === "ident" && OPAQUE_PREFIX.has(t.value)) {
      this.c.pos++;
      this.unary();
      return { t: "opaque", line };
    }
    return this.postfix(this.primary());
  }

  protected postfix(start: Expr): Expr {
    let e = start;
    for (;;) {
      const line = this.line;
      const optional = this.eat("?.");
      if (this.eat("(")) {
        e = { t: "call", fn: e, args: this.args(), line };
      } else if (this.eat("[")) {
        e = { t: "get", obj: e, key: this.expr(), line };
        this.expect("]");
      } else if (optional || this.eat(".")) {
        e = { t: "get", obj: e, key: { t: "lit", v: this.ident(), line }, line };
      } else if (this.c.isPunct("!") && !this.startsLine()) {
        this.c.pos++;
      } else if (this.c.isPunct("<") && this.typeArgs()) {
        continue;
      } else if (this.c.isIdent("as") || this.c.isIdent("satisfies")) {
        this.c.pos++;
        this.skipType(TYPE_END);
      } else if (this.c.peek()?.kind === "template") {
        this.c.pos++;
        e = { t: "opaque", line };
      } else return e;
    }
  }

  /** At `<`: skip type arguments only when a call follows them. */
  protected typeArgs(): boolean {
    const at = this.c.pos;
    if (this.c.skipAngles() && this.c.isPunct("(")) return true;
    this.c.pos = at;
    return false;
  }

  protected args(): Expr[] {
    const out: Expr[] = [];
    while (!this.eat(")")) {
      const line = this.line;
      if (this.eat("...")) {
        this.expr();
        out.push({ t: "opaque", line });
      } else out.push(this.expr());
      if (!this.c.isPunct(")")) this.expect(",");
    }
    return out;
  }

  protected isArrow(): boolean {
    const at = this.c.pos;
    this.c.skipGroup();
    if (this.eat(":")) this.skipType(TYPE_END);
    const yes = this.c.isPunct("=>");
    this.c.pos = at;
    return yes;
  }

  protected primary(): Expr {
    const t = this.c.peek();
    if (t === undefined) return this.fail("unexpected end of file");
    const line = t.line;
    if (t.kind === "punct") {
      if (t.value === "<" && this.c.skipAngles()) return this.primary();
      if (t.value === "(") {
        if (this.isArrow()) return this.arrow(this.params());
        this.c.pos++;
        const e = this.expr();
        this.expect(")");
        return e;
      }
      if (t.value === "[") return this.array();
      if (t.value === "{") return this.object();
      return this.fail(`unexpected \`${t.value}\``);
    }
    this.c.pos++;
    if (t.kind === "string") return { t: "lit", v: t.value, line };
    if (t.kind === "number") return { t: "lit", v: Number(t.value.replace(/_/g, "")), line };
    if (t.kind === "template") return { t: "tmpl", parts: this.template(t), line };
    if (t.kind === "regex") return { t: "opaque", line };
    if (Object.hasOwn(LITERALS, t.value)) return { t: "lit", v: LITERALS[t.value], line };
    if (this.c.isPunct("=>")) return this.arrow([{ pattern: { name: t.value } }]);
    if (t.value === "async" && (this.c.isPunct("(") || this.c.isIdent())) {
      this.primary();
      return { t: "opaque", line };
    }
    if (t.value === "function") {
      const generator = this.eat("*");
      if (this.c.isIdent()) this.c.pos++;
      const fn = this.functionRest(line);
      return generator ? { t: "opaque", line } : fn;
    }
    return { t: "id", name: t.value, line };
  }

  protected arrow(params: readonly Param[]): Expr {
    const line = this.line;
    if (this.eat(":")) this.skipType(TYPE_END);
    this.expect("=>");
    return { t: "fn", params, body: this.c.isPunct("{") ? this.block() : this.expr(), line };
  }

  /** After a function's name: type parameters, parameters, return type and body. */
  protected functionRest(line: number): Expr {
    if (this.c.isPunct("<")) this.c.skipAngles();
    const params = this.params();
    if (this.eat(":")) {
      if (this.c.isPunct("{")) this.c.skipGroup();
      while (this.c.peek() !== undefined && !this.c.isPunct("{")) this.c.skipOne();
    }
    return { t: "fn", params, body: this.block(), line };
  }

  protected params(): Param[] {
    this.expect("(");
    const out: Param[] = [];
    while (!this.eat(")")) {
      const pattern = this.pattern();
      this.eat("?");
      if (this.eat(":")) this.skipType(new Set([",", "="]));
      out.push({ pattern, ...(this.eat("=") ? { init: this.expr() } : {}) });
      if (!this.c.isPunct(")")) this.expect(",");
    }
    return out;
  }

  protected pattern(): Pattern {
    if (!this.eat("{")) return { name: this.ident() };
    const props: { key: string; name: string; init?: Expr }[] = [];
    while (!this.eat("}")) {
      const key = this.ident();
      const name = this.eat(":") ? this.ident() : key;
      props.push({ key, name, ...(this.eat("=") ? { init: this.expr() } : {}) });
      if (!this.c.isPunct("}")) this.expect(",");
    }
    return { props };
  }

  protected array(): Expr {
    const line = this.line;
    this.expect("[");
    const items: { spread: boolean; e: Expr }[] = [];
    while (!this.eat("]")) {
      const spread = this.eat("...");
      items.push({ spread, e: this.expr() });
      if (!this.c.isPunct("]")) this.expect(",");
    }
    return { t: "arr", items, line };
  }

  protected object(): Expr {
    const line = this.line;
    this.expect("{");
    const members: Member[] = [];
    while (!this.eat("}")) {
      members.push(this.member());
      if (!this.c.isPunct("}")) this.expect(",");
    }
    return { t: "obj", members, line };
  }

  protected member(): Member {
    const line = this.line;
    if (this.eat("...")) return { key: null, value: this.expr() };
    if (this.eat("[")) {
      const key = this.expr();
      this.expect("]");
      this.expect(":");
      return { key, value: this.expr() };
    }
    const t = this.c.peek()!;
    if (t.kind !== "ident" && t.kind !== "string" && t.kind !== "number") return this.fail("unsupported object member");
    this.c.pos++;
    const key: Expr = { t: "lit", v: t.value, line };
    if (this.eat(":")) return { key, value: this.expr() };
    if (this.c.isPunct("(") || this.c.isPunct("<")) return { key, value: this.functionRest(line) };
    if (t.kind !== "ident" || !(this.c.isPunct(",") || this.c.isPunct("}"))) return this.fail("unsupported object member");
    return { key, value: { t: "id", name: t.value, line } };
  }
}
