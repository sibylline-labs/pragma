/**
 * Static, zero-execution evaluator for TypeScript boundary policy files
 * (`export const BOUNDARY_POLICY = { ... }` or `export default { ... }`).
 * Fails closed (`policy-invalid`) on calls, unresolved imports, or non-static expressions.
 */

import { failPolicy, tokenizeTs, type Tok, type TokKind } from "./ts-static-tokenize";

class StaticParser {
  private pos = 0;
  private readonly env = new Map<string, unknown>();

  constructor(
    private readonly toks: readonly Tok[],
    private readonly file: string,
  ) {}

  private peek(offset = 0): Tok {
    return this.toks[this.pos + offset] ?? { kind: "eof", value: "" };
  }

  private next(): Tok {
    const t = this.peek();
    if (this.pos < this.toks.length - 1) this.pos++;
    return t;
  }

  private expect(kind: TokKind, value?: string): Tok {
    const t = this.next();
    if (t.kind !== kind || (value !== undefined && t.value !== value)) {
      failPolicy(this.file, `expected ${value ?? kind}, got "${t.value || t.kind}"`);
    }
    return t;
  }

  private skipTypeAnnotation(): void {
    let angle = 0;
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    while (this.peek().kind !== "eof") {
      const t = this.peek();
      if (angle === 0 && paren === 0 && bracket === 0 && brace === 0) {
        if (t.kind === "punct" && (t.value === "=" || t.value === ";" || t.value === "," || t.value === "}" || t.value === "]")) {
          return;
        }
        if (t.kind === "ident" && (t.value === "as" || t.value === "satisfies")) return;
      }
      if (t.kind === "punct") {
        if (t.value === "<") angle++;
        else if (t.value === ">" && angle > 0) angle--;
        else if (t.value === "(") paren++;
        else if (t.value === ")" && paren > 0) paren--;
        else if (t.value === "[") bracket++;
        else if (t.value === "]" && bracket > 0) bracket--;
        else if (t.value === "{") brace++;
        else if (t.value === "}" && brace > 0) brace--;
      }
      this.next();
    }
  }

  private unwrapTypeAssertions(): void {
    while (this.peek().kind === "ident" && (this.peek().value === "as" || this.peek().value === "satisfies")) {
      this.next();
      this.skipTypeAnnotation();
    }
  }

  private evalTemplate(raw: string): string {
    return raw.replace(/\$\{([^}]+)\}|\\(.)/g, (whole, expr: string | undefined, esc: string | undefined) => {
      if (esc !== undefined) return esc === "n" ? "\n" : esc === "t" ? "\t" : esc === "r" ? "\r" : esc;
      const name = (expr ?? "").trim();
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) || !this.env.has(name)) {
        failPolicy(this.file, `unresolved template expression ${whole}`);
      }
      const v = this.env.get(name);
      if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") {
        failPolicy(this.file, `template interpolation ${name} is not a primitive`);
      }
      return String(v);
    });
  }

  private parseExpr(): unknown {
    const t = this.peek();
    let value: unknown;
    if (t.kind === "string") {
      this.next();
      value = t.value;
    } else if (t.kind === "template") {
      this.next();
      value = this.evalTemplate(t.value);
    } else if (t.kind === "number") {
      this.next();
      value = Number(t.value);
    } else if (t.kind === "punct" && t.value === "{") {
      value = this.parseObject();
    } else if (t.kind === "punct" && t.value === "[") {
      value = this.parseArray();
    } else if (t.kind === "ident") {
      this.next();
      if (t.value === "true") value = true;
      else if (t.value === "false") value = false;
      else if (t.value === "null") value = null;
      else if (t.value === "undefined") value = undefined;
      else if (this.env.has(t.value)) value = this.env.get(t.value);
      else failPolicy(this.file, `unresolved identifier "${t.value}"`);
    } else {
      failPolicy(this.file, `unsupported static expression starting at "${t.value || t.kind}"`);
    }
    if (this.peek().kind === "punct" && this.peek().value === "(") {
      failPolicy(this.file, "function calls are forbidden in static TypeScript policies");
    }
    this.unwrapTypeAssertions();
    return value;
  }

  private parseArray(): unknown[] {
    this.expect("punct", "[");
    const items: unknown[] = [];
    while (!(this.peek().kind === "punct" && this.peek().value === "]")) {
      if (this.peek().kind === "eof") failPolicy(this.file, "unterminated array literal");
      if (this.peek().kind === "punct" && this.peek().value === "...") {
        this.next();
        const spread = this.parseExpr();
        if (!Array.isArray(spread)) failPolicy(this.file, "array spread target is not an array");
        items.push(...spread);
      } else {
        items.push(this.parseExpr());
      }
      if (this.peek().kind === "punct" && this.peek().value === ",") this.next();
      else break;
    }
    this.expect("punct", "]");
    return items;
  }

  private parseObject(): Record<string, unknown> {
    this.expect("punct", "{");
    const obj: Record<string, unknown> = {};
    while (!(this.peek().kind === "punct" && this.peek().value === "}")) {
      if (this.peek().kind === "eof") failPolicy(this.file, "unterminated object literal");
      if (this.peek().kind === "punct" && this.peek().value === "...") {
        this.next();
        const spread = this.parseExpr();
        if (!spread || typeof spread !== "object" || Array.isArray(spread)) {
          failPolicy(this.file, "object spread target is not a plain object");
        }
        Object.assign(obj, spread);
      } else {
        let key: string;
        if (this.peek().kind === "punct" && this.peek().value === "[") {
          this.next();
          const keyVal = this.parseExpr();
          this.expect("punct", "]");
          if (typeof keyVal !== "string") failPolicy(this.file, "computed property key must resolve to a string");
          key = keyVal;
        } else if (this.peek().kind === "string" || this.peek().kind === "ident") {
          key = this.next().value;
        } else {
          failPolicy(this.file, `unexpected property key "${this.peek().value}"`);
        }
        if (key === "__proto__" || key === "constructor" || key === "prototype") {
          failPolicy(this.file, `forbidden property key "${key}"`);
        }
        if (this.peek().kind === "punct" && this.peek().value === ":") {
          this.next();
          obj[key] = this.parseExpr();
        } else if (this.env.has(key)) {
          obj[key] = this.env.get(key);
        } else {
          failPolicy(this.file, `unresolved shorthand property "${key}"`);
        }
      }
      if (this.peek().kind === "punct" && this.peek().value === ",") this.next();
      else break;
    }
    this.expect("punct", "}");
    return obj;
  }

  private skipStatementBody(): void {
    let brace = 0;
    let paren = 0;
    let bracket = 0;
    while (this.peek().kind !== "eof") {
      const t = this.next();
      if (t.kind === "punct") {
        if (t.value === "{") brace++;
        else if (t.value === "}" && brace > 0) {
          brace--;
          if (brace === 0 && paren === 0 && bracket === 0) return;
        } else if (t.value === "(") paren++;
        else if (t.value === ")" && paren > 0) paren--;
        else if (t.value === "[") bracket++;
        else if (t.value === "]" && bracket > 0) bracket--;
        else if (t.value === ";" && brace === 0 && paren === 0 && bracket === 0) return;
      }
    }
  }

  extractPolicy(): unknown {
    let exportedPolicy: unknown;
    let foundExport = false;
    while (this.peek().kind !== "eof") {
      const t = this.peek();
      let isExport = false;
      if (t.kind === "ident" && t.value === "export") {
        isExport = true;
        this.next();
      }
      const next = this.peek();
      if (isExport && next.kind === "ident" && next.value === "default") {
        this.next();
        exportedPolicy = this.parseExpr();
        foundExport = true;
        if (this.peek().kind === "punct" && this.peek().value === ";") this.next();
        continue;
      }
      if (next.kind === "ident" && next.value === "const") {
        this.next();
        const nameTok = this.peek();
        if (nameTok.kind !== "ident") {
          this.skipStatementBody();
          continue;
        }
        this.next();
        if (this.peek().kind === "punct" && this.peek().value === ":") {
          this.next();
          this.skipTypeAnnotation();
        }
        if (this.peek().kind === "punct" && this.peek().value === "=") {
          this.next();
          const isTarget = isExport && (nameTok.value === "BOUNDARY_POLICY" || nameTok.value === "POLICY");
          if (isTarget) {
            exportedPolicy = this.parseExpr();
            foundExport = true;
            this.env.set(nameTok.value, exportedPolicy);
          } else {
            const savedPos = this.pos;
            try {
              this.env.set(nameTok.value, this.parseExpr());
            } catch {
              this.pos = savedPos;
              this.skipStatementBody();
            }
          }
          if (this.peek().kind === "punct" && this.peek().value === ";") this.next();
          continue;
        }
      }
      if (next.kind === "ident" && (next.value === "let" || next.value === "var")) {
        const after = this.peek(1);
        if (after.kind === "ident" && (after.value === "BOUNDARY_POLICY" || after.value === "POLICY")) {
          failPolicy(this.file, "policy declaration must use `const`, not mutable `let`/`var`");
        }
      }
      this.skipStatementBody();
    }
    if (!foundExport) failPolicy(this.file, "no `export const BOUNDARY_POLICY = ...` or `export default ...` found");
    return exportedPolicy;
  }
}

export function evaluateStaticTsPolicy(source: string, file: string): unknown {
  return new StaticParser(tokenizeTs(source, file), file).extractPolicy();
}
