/**
 * The names a Python file binds to values, with the lines each is visible on, so a list field
 * naming a constant can be read. Zero I/O.
 */

import type { ConstantDecl } from "./constants";
import type { StaticExpr, StaticObjMember } from "./expr-eval";
import { computePyBlockEnd, PyCursor, readPyDefSignature, readPyExpr } from "./py-expr";
import type { PyTok } from "./py-lex";

const AUGMENTED = new Set(["+=", "-=", "*=", "/=", "|=", "&=", "^="]);

type Span = { readonly from: number; readonly to: number };

/** The lines of the `def` or `class` body starting at `toks[at]`, or null when it has none. */
function blockSpan(toks: readonly PyTok[], at: number): Span | null {
  let depth = 0;
  for (let k = at + 1; k < toks.length; k++) {
    const v = toks[k]!.kind === "punct" ? toks[k]!.value : "";
    if (v === "(" || v === "[" || v === "{") depth++;
    else if (v === ")" || v === "]" || v === "}") depth--;
    else if (v === ":" && depth === 0) {
      const end = computePyBlockEnd(toks, k, toks[at]!.col);
      return { from: toks[at]!.line, to: toks[end - 1]?.line ?? Number.MAX_SAFE_INTEGER };
    }
  }
  return null;
}

/** Moves past `NAME: Type` to the `=`; false when nothing is assigned. */
function atAssignment(c: PyCursor): boolean {
  if (c.isPunct(":")) {
    c.pos++;
    c.skipUntilTopLevel(new Set(["=", "\n"]));
  }
  return c.isPunct("=");
}

/** The names of `a, b = …`, or none when `toks[at]` does not start an unpacking. */
function unpacked(toks: readonly PyTok[], at: number): string[] {
  const names = [toks[at]!.value];
  let k = at + 1;
  while (toks[k]?.value === "," && toks[k + 1]?.kind === "ident") {
    names.push(toks[k + 1]!.value);
    k += 2;
  }
  return names.length > 1 && toks[k]?.value === "=" ? names : [];
}

/** Scans `lambda <params>: <body>` at `toks[at]` and records each parameter over the body's lines. */
function collectLambdaParams(toks: readonly PyTok[], at: number, push: (name: string, from: number, to: number) => void): void {
  const names: string[] = [];
  let k = at + 1;
  while (k < toks.length && toks[k]!.kind !== "newline" && !(toks[k]!.kind === "punct" && toks[k]!.value === ":")) {
    const tok = toks[k]!;
    if (tok.kind === "ident" && toks[k - 1]?.value !== "=") names.push(tok.value);
    else if (tok.kind === "punct" && tok.value === "=") {
      const c = new PyCursor(toks, k + 1);
      c.skipUntilTopLevel(new Set([",", ":", "\n"]));
      k = c.pos;
      continue;
    }
    k++;
  }
  if (toks[k]?.kind !== "punct" || toks[k]!.value !== ":") return;
  const from = toks[k]!.line;
  const c = new PyCursor(toks, k + 1);
  c.skipUntilTopLevel(new Set(["\n", ")", "]", "}"]));
  const to = toks[Math.max(k, c.pos - 1)]?.line ?? from;
  for (const name of names) push(name, from, to);
}

/** Every name assigned at the start of a line, plus `def`/`async def`/`lambda` parameters. */
export function collectPyConstants(toks: readonly PyTok[]): Map<string, ConstantDecl[]> {
  const out = new Map<string, ConstantDecl[]>();
  const blocks: { readonly indent: number; readonly span: Span; readonly members?: StaticObjMember[] }[] = [];
  const pushParam = (name: string, from: number, to: number): void => {
    const decl: ConstantDecl = { expr: null, param: true, from, to };
    const known = out.get(name);
    if (known) known.push(decl);
    else out.set(name, [decl]);
  };
  const declare = (name: string, expr: StaticExpr | null, col: number, line: number): void => {
    const block = [...blocks].reverse().find((b) => b.indent < col && line <= b.span.to);
    const decl: ConstantDecl = { expr, ...(block && col > 0 ? block.span : { from: 0, to: Number.MAX_SAFE_INTEGER }) };
    // A class attribute is also a member of its class, so `Class.NAME` reads it.
    if (expr) block?.members?.push({ key: name, shorthand: false, value: expr, line });
    const known = out.get(name);
    if (known) known.push(decl);
    else out.set(name, [decl]);
  };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind === "ident" && t.value === "lambda" && toks[i - 1]?.value !== ".") {
      collectLambdaParams(toks, i, pushParam);
      continue;
    }
    if (t.kind !== "ident" || (i > 0 && toks[i - 1]!.kind !== "newline")) continue;
    if (t.value === "def" || t.value === "class" || (t.value === "async" && toks[i + 1]?.value === "def")) {
      const span = blockSpan(toks, i);
      while (blocks.length > 0 && blocks[blocks.length - 1]!.indent >= t.col) blocks.pop();
      const name = t.value === "class" && toks[i + 1]?.kind === "ident" ? toks[i + 1]!.value : null;
      const members: StaticObjMember[] = [];
      if (name) declare(name, { t: "obj", members, line: t.line }, t.col, t.line);
      else if (span) {
        const sig = readPyDefSignature(toks, i, false);
        if (sig) {
          let k = sig.bodyStart;
          while (k < sig.bodyEnd && toks[k]!.kind === "newline") k++;
          const bodyFrom = toks[k]?.line ?? span.from;
          for (const p of sig.params) pushParam(p.name.replace(/^\*{1,2}/, ""), bodyFrom, span.to);
        }
      }
      if (span) blocks.push({ indent: t.col, span, ...(name ? { members } : {}) });
      continue;
    }
    const names = unpacked(toks, i);
    for (const name of names) declare(name, null, t.col, t.line);
    if (names.length > 0) continue;
    if (AUGMENTED.has(toks[i + 1]?.value ?? "")) {
      declare(t.value, null, t.col, t.line);
      continue;
    }
    const c = new PyCursor(toks, i + 1);
    if (!atAssignment(c)) continue;
    c.pos++;
    declare(t.value, readPyExpr(c), t.col, t.line);
  }
  return out;
}
