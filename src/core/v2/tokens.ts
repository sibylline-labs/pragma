/** Token-level facts about source files: imports, calls and block-ordered calls. */

import { literalOf, type LexTok } from "../parse/lex";
import { extractModuleEdges } from "../parse/module-edges";
import { TokenCursor } from "../parse/static-value";

const isPunct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);

export interface ImportFact {
  readonly from: string;
  readonly names: readonly string[];
  readonly line: number;
}

/** Static imports, re-exports, side-effect imports, `import()` and `require()`. */
export function importsOf(toks: readonly LexTok[]): readonly ImportFact[] {
  const edges = extractModuleEdges(toks);
  const out: ImportFact[] = [
    ...edges.imports.map((i) => ({ from: i.from, names: [i.imported, i.local], line: i.line })),
    ...edges.reExports.map((e) => ({ from: e.from, names: [e.local], line: e.line })),
  ];
  toks.forEach((t, i) => {
    if (t.kind !== "ident" || (t.value !== "import" && t.value !== "require") || isPunct(toks[i - 1], ".", "?.")) return;
    const from = literalOf(isPunct(toks[i + 1], "(") ? toks[i + 2] : t.value === "import" ? toks[i + 1] : undefined);
    if (from !== null) out.push({ from, names: [], line: t.line });
  });
  return out;
}

export interface CallFact {
  /** `a.b.c` for `a.b.c(...)`. */
  readonly chain: readonly string[];
  readonly line: number;
  readonly args: readonly LexTok[];
}

/** Every `name(...)` and `a.b(...)` call. Declarations such as `function name(` are left out. */
export function callsOf(toks: readonly LexTok[]): readonly CallFact[] {
  const out: CallFact[] = [];
  toks.forEach((t, i) => {
    if (t.kind !== "ident") return;
    const c = new TokenCursor(toks, i + 1);
    if (c.isPunct("?.")) c.pos++;
    if (c.isPunct("<") && !c.skipAngles()) return;
    if (!c.isPunct("(")) return;
    const chain = [t.value];
    let k = i;
    while (isPunct(toks[k - 1], ".", "?.") && toks[k - 2]?.kind === "ident") {
      k -= 2;
      chain.unshift(toks[k]!.value);
    }
    if (toks[k - 1]?.kind === "ident" && toks[k - 1]!.value === "function") return;
    const open = c.pos;
    c.skipGroup();
    out.push({ chain, line: t.line, args: toks.slice(open + 1, c.pos - 1) });
  });
  return out;
}

/**
 * Lines of `target(...)` calls with no `before(...)` call ahead of them in the same or
 * an enclosing block. A `before` inside a branch does not count for code after it.
 */
export function unprecededCalls(toks: readonly LexTok[], before: string, target: string): readonly number[] {
  const lines: number[] = [];
  const blocks = [false];
  toks.forEach((t, i) => {
    if (isPunct(t, "{")) blocks.push(blocks[blocks.length - 1]!);
    else if (isPunct(t, "}") && blocks.length > 1) blocks.pop();
    else if (t.kind === "ident" && isPunct(toks[i + 1], "(") && toks[i - 1]?.value !== "function") {
      if (t.value === before) blocks[blocks.length - 1] = true;
      else if (t.value === target && !blocks[blocks.length - 1]) lines.push(t.line);
    }
  });
  return lines;
}

/** Position after `x`, `x!` and `(x as T)`; null once `x` is an argument of a call. */
function pastCasts(toks: readonly LexTok[], start: number, end: number): number | null {
  let from = start;
  let k = end;
  for (;;) {
    if (isPunct(toks[k], "!")) k++;
    else if (toks[k]?.kind === "ident" && (toks[k]!.value === "as" || toks[k]!.value === "satisfies")) {
      const c = new TokenCursor(toks, k + 1);
      for (;;) {
        if (c.isPunct("<")) { if (!c.skipAngles()) break; }
        else if (c.isPunct("[") || c.isPunct("{")) c.skipGroup();
        else if (c.isIdent() || isPunct(c.peek(), ".", "|", "&")) c.pos++;
        else break;
      }
      k = c.pos;
    } else if (isPunct(toks[k], ")")) {
      let depth = 0;
      for (from--; from >= 0; from--) {
        if (isPunct(toks[from], ")", "]", "}")) depth++;
        else if (isPunct(toks[from], "(", "[", "{") && depth-- === 0) break;
      }
      const callee = toks[from - 1];
      if (callee?.kind === "ident" && !["return", "await"].includes(callee.value)) return null;
      if (isPunct(callee, ")", "]", ">")) return null;
      k++;
    } else return k;
  }
}

/** Lines where `binding.member(` or `env["binding"].member(` is called without a wrapper. */
export function unwrappedCalls(toks: readonly LexTok[], binding: string, member: string): readonly number[] {
  return toks.flatMap((t, i) => {
    const named = t.kind === "ident" && t.value === binding;
    const indexed = literalOf(t) === binding && isPunct(toks[i - 1], "[") && isPunct(toks[i + 1], "]");
    if (!named && !indexed) return [];
    const k = pastCasts(toks, i - (indexed ? 1 : 0), i + (indexed ? 2 : 1));
    return k !== null && isPunct(toks[k], ".", "?.") && toks[k + 1]?.value === member && isPunct(toks[k + 2], "(", "<") ? [t.line] : [];
  });
}

/** Does `name` occur as an identifier or inside a template substitution? */
export function mentions(toks: readonly LexTok[], name: string): boolean {
  const word = new RegExp(`(?<![\\w$])${name.replace(/[$]/g, "\\$&")}(?![\\w$])`);
  return toks.some((t) =>
    (t.kind === "ident" && t.value === name) || (t.kind === "template" && !t.plain && word.test(t.value)));
}

/** Identifiers annotated `name: brand<...>`: parameters, constants and fields typed as the brand. */
export function brandedBindings(toks: readonly LexTok[], brand: string): ReadonlySet<string> {
  const out = new Set<string>();
  toks.forEach((t, i) => {
    if (t.kind === "ident" && isPunct(toks[i + 1], ":", "?") && toks[i + 2]?.value === brand && isPunct(toks[i + 3], "<")) out.add(t.value);
  });
  return out;
}

/** Lines of `as brand<...>` and `<brand<...>>x` assertions, which claim a value was minted without minting it. */
export function forgedCasts(toks: readonly LexTok[], brand: string): readonly number[] {
  const lines: number[] = [];
  toks.forEach((t, i) => {
    if (t.kind !== "ident" || t.value !== brand || !isPunct(toks[i + 1], "<")) return;
    const prev = toks[i - 1];
    const angle = isPunct(prev, "<") && !(toks[i - 2]?.kind === "ident" && toks[i - 2]!.value !== "return") && !isPunct(toks[i - 2], ">", ")", "]");
    if (prev?.kind === "ident" && prev.value === "as" || angle) lines.push(t.line);
  });
  return lines;
}

/**
 * Lines of `call(...)` whose arguments are anything but property paths rooted in `bound`: a literal,
 * arithmetic, a spread, a cast or a binding the file never annotates with the brand.
 */
export function unbrandedCallArgs(toks: readonly LexTok[], call: string, bound: ReadonlySet<string>): readonly number[] {
  return callsOf(toks).filter((c) => c.chain[c.chain.length - 1] === call).flatMap((c) => {
    const raw = c.args.some((a, i) => {
      if (a.kind === "punct") return !["{", "}", ":", ",", ".", "?.", "!"].includes(a.value);
      if (a.kind !== "ident") return true;
      const member = isPunct(c.args[i - 1], ".", "?.");
      const key = isPunct(c.args[i + 1], ":");
      return !member && !key && !bound.has(a.value);
    });
    return c.args.length === 0 || raw ? [c.line] : [];
  });
}
