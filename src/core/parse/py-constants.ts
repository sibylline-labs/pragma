/**
 * The names a Python file binds to values, with the lines each is visible on, so a list field
 * naming a constant can be read. Zero I/O.
 */

import type { ConstantDecl } from "./constants";
import type { StaticExpr, StaticObjMember } from "./expr-eval";
import { computePyBlockEnd, PyCursor, readPyExpr } from "./py-expr";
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

/** Every name assigned at the start of a line. A name assigned twice, unpacked or extended is not readable. */
export function collectPyConstants(toks: readonly PyTok[]): Map<string, ConstantDecl[]> {
  const out = new Map<string, ConstantDecl[]>();
  const blocks: { readonly indent: number; readonly span: Span; readonly members?: StaticObjMember[] }[] = [];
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
    if (t.kind !== "ident" || (i > 0 && toks[i - 1]!.kind !== "newline")) continue;
    if (t.value === "def" || t.value === "class" || (t.value === "async" && toks[i + 1]?.value === "def")) {
      const span = blockSpan(toks, i);
      while (blocks.length > 0 && blocks[blocks.length - 1]!.indent >= t.col) blocks.pop();
      const name = t.value === "class" && toks[i + 1]?.kind === "ident" ? toks[i + 1]!.value : null;
      const members: StaticObjMember[] = [];
      if (name) declare(name, { t: "obj", members, line: t.line }, t.col, t.line);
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
