/**
 * Event catalogue reader: the message kinds a `discover.kinds` anchor (`path.ts#Symbol`)
 * lists, read from source text and never executed. `Symbol` is a module-level
 *
 *   const S = [ "x.y@1", define("x.z@1", …), … ]   a string literal, or a call whose
 *                                                    first argument is one
 *   const S = { "x.y": [...actions], ask: [...] }    the keys (quoted or bare); a value
 *                                                    that is an array of string literals
 *                                                    is that kind's actions
 *   type  S = "x.y@1" | …                            a string-literal union
 *
 * with `export`, `as const`, `satisfies …` and a type annotation optional.
 *
 * Fails closed: a catalogue that cannot be read is `null` plus a coded reason, never an
 * empty list, because an empty catalogue would call every kind unknown. A reason names
 * paths, lines and identifiers and never quotes a source value. Pure (zero I/O).
 */

import { parseMessageKind } from "../../contracts/srn";
import { moduleDecls, type ModuleDecl } from "./module-decls";
import type { StaticValue } from "./static-value";

export interface KindCatalogue {
  readonly path: string;
  readonly symbol: string;
  /** 1-based line of the declaration. */
  readonly line: number;
  /** Distinct kinds in listed order; at least one. */
  readonly kinds: readonly string[];
  /** Per kind, the actions an object catalogue lists for it. */
  readonly actions: Readonly<Record<string, readonly string[]>>;
}

export type CatalogueRead<T> = { readonly value: T } | { readonly value: null; readonly reason: string };

const unread = (reason: string): { value: null; reason: string } => ({ value: null, reason });

/** The one declaration `symbol` names, allowing `type S = (typeof S)[number]` beside a const. */
function pickDecl(decls: readonly ModuleDecl[], path: string, symbol: string): ModuleDecl | { reason: string } {
  if (decls.length === 0) {
    return { reason: `anchor-symbol-missing: no module-level \`const\` array or object, or string-literal union \`type\`, named ${symbol} in ${path}` };
  }
  const other = decls.find((d) => d.kind === "other" || d.kind === "let" || d.kind === "var");
  if (other !== undefined) {
    return { reason: `kinds-shape-unreadable: ${path}:${other.line} ${symbol} is not a \`const\` array or object or a string-literal union \`type\`` };
  }
  const consts = decls.filter((d) => d.kind !== "type");
  const types = decls.filter((d) => d.kind === "type");
  const own = consts.length > 0 ? consts : types;
  const extra = consts.length > 0 ? types.filter((t) => !t.selfAlias) : [];
  if (own.length > 1 || extra.length > 0) {
    return { reason: `anchor-symbol-duplicate: ${symbol} is declared ${own.length + extra.length} times at module level in ${path}` };
  }
  return own[0]!;
}

function stringArray(v: StaticValue): string[] | null {
  if (v.t !== "arr") return null;
  const out: string[] = [];
  for (const item of v.items) {
    if (item.t !== "str") return null;
    out.push(item.v);
  }
  return out;
}

/** The kinds the module-level `symbol` in `text` declares, or why it cannot be read. */
export function readKindCatalogue(input: { text: string; path: string; symbol: string }): CatalogueRead<KindCatalogue> {
  const { text, path, symbol } = input;
  const decls = moduleDecls(text, symbol);
  if (decls === null) {
    return unread(`anchor-lex-unbalanced: ${path}: a string, template literal, block comment or bracket is still open at end of file`);
  }
  const d = pickDecl(decls, path, symbol);
  if ("reason" in d) return unread(d.reason);
  const at = `${path}:${d.line} ${symbol}`;

  const entries: { kind: string | null; line: number; actions?: string[] }[] = [];
  let notKind: string;
  if (d.kind === "type") {
    notKind = "a union member is not a string literal";
    for (const m of d.union ?? []) entries.push({ kind: m, line: d.line });
  } else if (d.value === null) {
    return unread(`kinds-shape-unreadable: ${at} assigns no value`);
  } else if (d.value.t === "arr") {
    notKind = "an element is not a string literal, or a call whose first argument is one";
    for (const el of d.value.items) {
      const first = el.t === "call" ? el.args[0] : el;
      entries.push({ kind: first?.t === "str" ? first.v : null, line: el.line });
    }
  } else if (d.value.t === "obj") {
    notKind = "a member is not keyed by a string literal or a bare identifier";
    for (const m of d.value.members) {
      const actions = m.shorthand ? null : stringArray(m.value);
      entries.push({ kind: m.shorthand ? null : m.key, line: m.line, ...(actions !== null ? { actions } : {}) });
    }
  } else {
    return unread(`kinds-shape-unreadable: ${at} is not an array, an object or a string-literal union`);
  }

  const kinds: string[] = [];
  const actions: Record<string, string[]> = {};
  for (const e of entries) {
    if (e.kind === null) return unread(`kinds-element-unreadable: ${path}:${e.line} ${symbol}: ${notKind}`);
    if (parseMessageKind(e.kind) === null) {
      return unread(`kinds-kind-invalid: ${path}:${e.line} ${symbol}: a kind is not a message kind (one to three lowercase snake_case segments, optionally followed by @<major>)`);
    }
    if (!kinds.includes(e.kind)) kinds.push(e.kind);
    if (e.actions !== undefined) actions[e.kind] = e.actions;
  }
  if (kinds.length === 0) return unread(`kinds-empty: ${at} lists no kinds`);
  return { value: { path, symbol, line: d.line, kinds, actions } };
}

/**
 * The subject forms a `subjects:` anchor lists per kind: a module-level object whose
 * keys are kinds and whose values are a string literal or an array of them.
 */
export function readSubjectMap(input: { text: string; path: string; symbol: string }): CatalogueRead<Readonly<Record<string, readonly string[]>>> {
  const { text, path, symbol } = input;
  const decls = moduleDecls(text, symbol);
  if (decls === null) {
    return unread(`anchor-lex-unbalanced: ${path}: a string, template literal, block comment or bracket is still open at end of file`);
  }
  const d = pickDecl(decls, path, symbol);
  if ("reason" in d) return unread(d.reason);
  if (d.value === null || d.value.t !== "obj") {
    return unread(`subjects-shape-unreadable: ${path}:${d.line} ${symbol} is not an object of kind to subject forms`);
  }
  const out: Record<string, string[]> = {};
  for (const m of d.value.members) {
    const forms = m.value.t === "str" ? [m.value.v] : stringArray(m.value);
    if (m.shorthand || m.key === null || forms === null) {
      return unread(`subjects-element-unreadable: ${path}:${m.line} ${symbol}: a member is not a kind mapped to a string literal or an array of them`);
    }
    out[m.key] = forms;
  }
  return { value: out };
}

/** Does the catalogue admit `kind`? Versioned: itself only. Unversioned: any version of its name. */
export function kindInCatalogue(kinds: readonly string[], kind: string): boolean {
  return kinds.some((k) => k === kind || parseMessageKind(k)?.name === kind);
}

/** The catalogue entry `kind` resolves to: itself, else the first listed version of its name. */
export function catalogueEntryFor(kinds: readonly string[], kind: string): string | null {
  if (kinds.includes(kind)) return kind;
  return kinds.find((k) => parseMessageKind(k)?.name === kind) ?? null;
}

/** Levenshtein distance, giving up (returning `max + 1`) once it must exceed `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length]!;
}

/** The catalogue entry within edit distance 2 of `kind` (earliest on a tie), else null. */
export function nearestKind(kinds: readonly string[], kind: string): string | null {
  const bare = parseMessageKind(kind)?.version === null;
  let best: { kind: string; d: number } | null = null;
  for (const k of kinds) {
    const d = distance(kind, bare ? (parseMessageKind(k)?.name ?? k) : k, 2);
    if (d <= 2 && (best === null || d < best.d)) best = { kind: k, d };
  }
  return best === null ? null : best.kind;
}
