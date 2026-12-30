/**
 * Parses a `cloudflare.config.ts` module over `lexTs` tokens: imports, declarations, functions,
 * `switch` and `if`. Nothing is evaluated; a statement outside the subset is `unsupported` and
 * refuses the config only when it is reached. Pure (zero I/O).
 */

import { lexTs, type LexTok } from "../lex";
import { ConfigUnreadable, type Expr, type Stmt } from "./ast";
import { ExprParser } from "./parse-expr";

const TYPE_ONLY = new Set(["interface", "declare", "enum", "class", "abstract", "namespace"]);
const SEMI = new Set([";"]);
const KEYWORDS = new Set(["for", "while", "do", "try", "throw", "with", "continue", "label", "async", "using"]);

class Parser extends ExprParser {
  protected template(t: LexTok): (string | Expr)[] {
    return templateParts(t, (source) => this.nested(source, t.line));
  }

  private nested(source: string, line: number): Expr {
    const toks = lexTs(source);
    if (toks === null) throw new ConfigUnreadable(`line ${line}: an unreadable template literal`);
    return new Parser(toks.map((t) => ({ ...t, line }))).expr();
  }

  protected block(): Stmt[] {
    this.expect("{");
    const out: Stmt[] = [];
    while (!this.eat("}")) this.statement(out);
    return out;
  }

  private body(): Stmt[] {
    const out: Stmt[] = [];
    this.statement(out);
    return out;
  }

  module(): Stmt[] {
    const out: Stmt[] = [];
    while (this.c.peek() !== undefined) this.statement(out);
    return out;
  }

  private statement(out: Stmt[]): void {
    if (this.eat(";")) return;
    const line = this.line;
    const word = this.c.isIdent() ? this.c.peek()!.value : "";
    const skip = () => this.c.skipUntil(SEMI, true);
    if (this.c.isPunct("{")) out.push({ t: "block", body: this.block(), line });
    else if (word === "import") this.importStatement(out, line);
    else if (word === "export") this.exportStatement(out, line);
    else if (TYPE_ONLY.has(word) || (word === "type" && this.c.isIdent(undefined, 1))) {
      this.c.pos++;
      skip();
    } else if (word === "const" || word === "let" || word === "var") this.declaration(out, word === "const", line);
    else if (word === "function" && this.c.isIdent(undefined, 1)) {
      this.c.pos++;
      out.push({ t: "const", pattern: { name: this.ident() }, init: this.functionRest(line), line });
    } else if (word === "return") {
      this.c.pos++;
      const bare = this.c.isPunct(";") || this.c.isPunct("}") || this.startsLine();
      out.push({ t: "return", e: bare ? { t: "lit", v: undefined, line } : this.expr(), line });
    } else if (word === "if") {
      this.c.pos++;
      const test = this.parenthesised();
      const yes = this.body();
      this.eat(";");
      const hasElse = this.c.isIdent("else");
      if (hasElse) this.c.pos++;
      out.push({ t: "if", test, yes, no: hasElse ? this.body() : [], line });
    } else if (word === "switch") this.switchStatement(out, line);
    else if (word === "break") {
      this.c.pos++;
      out.push({ t: "break", line });
    } else {
      out.push({ t: "unsupported", what: KEYWORDS.has(word) ? `\`${word}\`` : "an expression statement", line });
      do this.c.skipOne();
      while (this.c.peek() !== undefined && !this.c.isPunct(";") && !this.c.isPunct("}") && !this.startsLine());
    }
  }

  private parenthesised(): Expr {
    this.expect("(");
    const e = this.expr();
    this.expect(")");
    return e;
  }

  private declaration(out: Stmt[], constant: boolean, line: number): void {
    do {
      this.c.pos++;
      const pattern = this.pattern();
      if (this.eat(":")) this.skipType(new Set([",", ";", "="]));
      const init: Expr = this.eat("=") ? this.expr() : { t: "opaque", line };
      out.push({ t: "const", pattern, init: constant ? init : { t: "opaque", line }, line });
    } while (this.c.isPunct(","));
  }

  private switchStatement(out: Stmt[], line: number): void {
    this.c.pos++;
    const on = this.parenthesised();
    this.expect("{");
    const cases: { test: Expr | null; body: Stmt[] }[] = [];
    while (!this.eat("}")) {
      const label = this.ident();
      if (label !== "case" && label !== "default") this.fail("expected `case` or `default`");
      const test = label === "case" ? this.expr() : null;
      this.expect(":");
      const body: Stmt[] = [];
      while (!this.c.isIdent("case") && !this.c.isIdent("default") && !this.c.isPunct("}")) this.statement(body);
      cases.push({ test, body });
    }
    out.push({ t: "switch", on, cases, line });
  }

  private importStatement(out: Stmt[], line: number): void {
    this.c.pos++;
    const names: { imported: string | null; local: string }[] = [];
    const typeOnly = this.c.isIdent("type") && !this.c.isIdent("from", 1);
    while (this.c.peek() !== undefined && this.c.peek()!.kind !== "string") {
      if (this.eat("*")) {
        this.c.pos++;
        names.push({ imported: null, local: this.ident() });
      } else if (this.eat("{")) {
        while (!this.eat("}")) {
          const imported = this.ident();
          if (this.c.isIdent("as")) this.c.pos++;
          const local = this.c.isIdent() ? this.ident() : imported;
          names.push({ imported, local });
          if (!this.c.isPunct("}")) this.expect(",");
        }
      } else this.c.pos++;
    }
    const from = this.c.toks[this.c.pos++]?.value ?? "";
    // An import attribute (`with { type: "cf-worker" }`, or the older `assert`) tags the module; it binds nothing.
    if ((this.c.isIdent("with") || this.c.isIdent("assert")) && this.c.isPunct("{", 1) && !this.startsLine()) {
      this.c.pos++;
      this.expr();
    }
    if (!typeOnly) out.push({ t: "import", from, names, line });
  }

  private exportStatement(out: Stmt[], line: number): void {
    this.c.pos++;
    if (this.c.isIdent("default")) {
      this.c.pos++;
      out.push({ t: "default", e: this.expr(), line });
    } else if (this.eat("{")) {
      while (!this.eat("}")) {
        const name = this.ident();
        if (this.c.isIdent("as")) this.c.pos++;
        if (this.c.isIdent() && this.ident() === "default") out.push({ t: "default", e: { t: "id", name, line }, line });
        this.eat(",");
      }
      this.c.skipUntil(SEMI, true);
    } else if (this.c.isPunct("*")) this.c.skipUntil(SEMI, true);
    else this.statement(out);
  }
}

export function parseConfigModule(source: string): Stmt[] {
  const toks = lexTs(source);
  if (toks === null) throw new ConfigUnreadable("a string, comment or bracket never closes");
  return new Parser(toks).module();
}

/** A template literal's text and `${…}` expressions, in order. */
function templateParts(t: LexTok, nested: (source: string) => Expr): (string | Expr)[] {
  const parts: (string | Expr)[] = [];
  let text = "";
  for (let i = 0; i < t.value.length; i++) {
    const ch = t.value[i]!;
    if (ch === "\\") {
      const esc = t.value[++i] ?? "";
      text += esc === "n" ? "\n" : esc === "t" ? "\t" : esc === "r" ? "\r" : esc;
    } else if (ch === "$" && t.value[i + 1] === "{") {
      let end = i + 2;
      for (let depth = 1; end < t.value.length; end++) {
        if (t.value[end] === "{") depth++;
        else if (t.value[end] === "}" && --depth === 0) break;
      }
      parts.push(text, nested(t.value.slice(i + 2, end)));
      text = "";
      i = end;
    } else text += ch;
  }
  return [...parts, text];
}
