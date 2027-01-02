/** Whether the input a `Hera.rpcMethod` call decodes is an open `Schema.Struct`, which drops a key it does not declare. */

import type { LexTok } from "../parse/lex";
import { TokenCursor } from "../parse/static-value";
import type { HandlerMethod } from "./handler-classes";
import type { Modules, SourceFile } from "./modules";
import type { Span } from "./scopes";

const RPC_METHOD = "rpcMethod";
/** Declarations followed from one `input`. */
const MAX_DEPTH = 12;

const punct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);
const word = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "ident" && (values.length === 0 || values.includes(t.value));

/** Line of each `input` in the method that is an open struct at its outermost level. */
export function openInputs(modules: Modules, { file, body }: HandlerMethod): readonly number[] {
  if (!body) return [];
  const { toks, scopes } = file;
  const lines: number[] = [];
  for (let i = body.from; i < body.to; i++) {
    if (!word(toks[i], RPC_METHOD)) continue;
    const c = new TokenCursor(toks, i + 1);
    if (c.isPunct("<")) c.skipAngles();
    if (!c.isPunct("(")) continue;
    for (const arg of scopes.parts(c.pos + 1, scopes.match(c.pos))) {
      if (!punct(toks[arg.from], "{")) continue;
      for (const { from, to } of scopes.parts(arg.from + 1, scopes.match(arg.from))) {
        if (!word(toks[from], "input")) continue;
        const value = punct(toks[from + 1], ":") ? { from: from + 2, to } : { from, to };
        if (isOpen(modules, file, value, 0)) lines.push(toks[from]!.line);
      }
    }
  }
  return lines;
}

/** An expression that cannot be followed is not called open. */
function isOpen(modules: Modules, file: SourceFile, span: Span, depth: number): boolean {
  const { toks, scopes } = file;
  let { from } = span;
  while (punct(toks[from], "(")) from++;
  if (depth > MAX_DEPTH || !word(toks[from])) return false;
  let last = from;
  while (punct(toks[last + 1], ".") && word(toks[last + 2])) last += 2;
  const c = new TokenCursor(toks, last + 1);
  if (c.isPunct("<")) c.skipAngles();
  const called = c.isPunct("(");
  const callee = toks[last]!.value;
  const root = scopes.find(toks[from]!.value, from);
  const member = last > from ? toks[from + 2]!.value : undefined;
  const target = modules.declOf(file, toks[from]!.value, from, member);
  // A namespace root stays a library even when its member resolves: `S.Struct` must not follow the repository's `Struct`.
  const library = !root || (root.imported !== undefined && (root.imported.name === "*" || !target));
  if (called && library && callee === "Struct") return true;
  if (called && library && callee === "Union") {
    const open = punct(toks[c.pos + 1], "[") ? c.pos + 1 : c.pos;
    return scopes.parts(open + 1, scopes.match(open)).some((part) => isOpen(modules, file, part, depth + 1));
  }
  if (!target || target.decl.kind === "param") return false;
  const { decl } = target;
  const fn = target.file.scopes.fnBody(decl.at);
  if (fn) return returned(target.file, fn).some((r) => isOpen(modules, target.file, r, depth + 1));
  if (!decl.init || decl.path.length > 0 || decl.init.from === span.from) return false;
  const arrow = arrowBody(target.file, decl.init);
  if (!arrow) return isOpen(modules, target.file, decl.init, depth + 1);
  return called && (punct(target.file.toks[arrow.from], "{") ? returned(target.file, arrow) : [arrow]).some((r) => isOpen(modules, target.file, r, depth + 1));
}

function arrowBody({ toks, scopes }: SourceFile, { from, to }: Span): Span | null {
  const c = new TokenCursor(toks, from);
  if (c.isPunct("<")) c.skipAngles();
  let i = c.isPunct("(") ? scopes.match(c.pos) + 1 : word(toks[c.pos]) && punct(toks[c.pos + 1], "=>") ? c.pos + 1 : -1;
  if (i < 0) return null;
  if (punct(toks[i], ":")) i = scopes.typeEnd(i + 1, true);
  return punct(toks[i], "=>") ? { from: i + 1, to } : null;
}

function returned({ toks, scopes }: SourceFile, body: Span): readonly Span[] {
  const out: Span[] = [];
  for (let i = body.from; i < body.to; i++) if (word(toks[i], "return") && !punct(toks[i - 1], ".", "?.")) out.push({ from: i + 1, to: scopes.exprEnd(i + 1) });
  return out;
}
