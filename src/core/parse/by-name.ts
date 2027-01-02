/**
 * Values written as a name or a spread rather than in place (`calls: handlers`,
 * `{ ...base }`, `accepts: LIST`): read from their constants, or reported. Zero I/O.
 */

import type { V1Finding } from "../../contracts/index";
import type { StaticExpr, StaticObjMember } from "./expr-eval";
import { resolveObjOrStr } from "./srn-expr";
import type { WorkspaceTypeIndex } from "./type-index";

/** Spreads one map or list may expand; bounds constants that spread themselves or each other. */
const MAX_SPREADS = 256;

export interface ReadSite {
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly idx: WorkspaceTypeIndex;
  readonly findings: V1Finding[];
}

function unread(site: Omit<ReadSite, "idx">, message: string, fix: string): void {
  const { file, line, symbol } = site;
  // One constant spread several times is one thing to fix.
  if (site.findings.some((f) => f.file === file && f.line === line && f.symbol === symbol && f.message === message)) return;
  site.findings.push({ gate: "G-Boundary", slug: "obj-type-unresolvable", tier: "warn", file, line, symbol, message, fix });
}

/** A value passed by name reads as its constant's initializer, in the file that declares it. */
export function readByName(
  expr: StaticExpr | undefined,
  file: string,
  line: number,
  symbol: string,
  idx: WorkspaceTypeIndex,
  findings: V1Finding[],
): { readonly expr: StaticExpr | undefined; readonly file: string } {
  if (expr?.t !== "ident") return { expr, file };
  const held = idx.resolveConstant(file, expr.name, line);
  if (held === "unresolved") {
    unread(
      { file, line, symbol, findings },
      `Cannot resolve '${expr.name}' to one constant, so its handlers were not checked`,
      `Declare '${expr.name}' once, in a scanned source file, or write the handlers in place`,
    );
  }
  return held && held !== "unresolved" ? held : { expr: undefined, file };
}

/** What a route factory returns, or `undefined` when its block chooses at run time. */
function factoryResult(fn: Extract<StaticExpr, { t: "fn" }>): StaticExpr | undefined {
  return fn.body ?? fn.block?.result;
}

/** `readByName` for a whole handler map, where a ternary, `??`, factory call or unreadable factory hides every handler. */
export function readHandlerMap(...args: Parameters<typeof readByName>): ReturnType<typeof readByName> {
  let map = readByName(...args);
  const [, , line, symbol, idx, findings] = args;
  if (map.expr?.t === "fn") {
    const result = factoryResult(map.expr);
    map = result?.t === "ident"
      ? readByName(result, map.file, result.line, symbol, idx, findings)
      : { expr: result ?? { t: "opaque", line }, file: map.file };
  }
  if (map.expr?.t === "opaque" || map.expr?.t === "call" || map.expr?.t === "fn") {
    const file = args[1];
    unread({ file, line, symbol, findings }, "Cannot read the handler map statically, so its handlers were not checked", "Write the handler map in place, or pass a constant by name");
  }
  return map;
}

export type PlacedMember = StaticObjMember & { readonly key: string; readonly file: string };

/** True while the budget lasts; the spread that exhausts it is reported. */
function spend(budget: { spent: number }, site: Omit<ReadSite, "idx">): boolean {
  if (++budget.spent <= MAX_SPREADS) return true;
  unread(site, `More than ${MAX_SPREADS} spreads to expand, so the rest were not checked`, "Write the entries in place");
  return false;
}

/** An object's keyed and computed members with its spreads expanded; a later key wins, as at run time. */
export function expandMembers(
  obj: Extract<StaticExpr, { t: "obj" }>,
  file: string,
  symbol: string,
  idx: WorkspaceTypeIndex,
  findings: V1Finding[],
  read = readHandlerMap,
  budget = { spent: 0 },
): PlacedMember[] {
  const out = new Map<string, PlacedMember>();
  for (const m of obj.members) {
    const key = m.key ?? m.computed;
    if (key !== undefined) out.set(key, { ...m, key, file });
    else if (m.value.t === "opaque" && m.value.spread) {
      if (!spend(budget, { file, line: m.line, symbol, findings })) break;
      const held = read(m.value.spread, file, m.line, symbol, idx, findings);
      if (held.expr?.t !== "obj") continue;
      for (const inner of expandMembers(held.expr, held.file, symbol, idx, findings, read, budget)) out.set(inner.key, inner);
    }
  }
  return [...out.values()];
}

const readSpreadConfig: typeof readHandlerMap = (expr, file, line, symbol, idx, findings) => {
  const held = readByName(expr, file, line, symbol, idx, []);
  // An unresolved name reads as nothing; a parameter does too, and stays quiet.
  const unresolved = expr?.t === "ident" && idx.resolveConstant(file, expr.name, line) === "unresolved";
  if (unresolved || (held.expr && held.expr.t !== "obj" && held.expr.t !== "null")) {
    unread({ file, line, symbol, findings }, "Cannot read a spread in this declaration statically, so the fields it sets were not checked", "Write the fields in place, or spread a constant object");
  }
  return held;
};

export interface PlacedConfig {
  readonly cfg: StaticExpr | undefined;
  /** Where the names written in field `key` resolve. */
  readonly at: (key: string) => string;
}

/** A primitive's config object with its spreads expanded, as if the fields were written in place. */
export function readConfig(expr: StaticExpr | undefined, { file, symbol, idx, findings }: ReadSite): PlacedConfig {
  if (expr?.t !== "obj" || !expr.members.some((m) => m.value.t === "opaque" && m.value.spread)) return { cfg: expr, at: () => file };
  const members = expandMembers(expr, file, symbol, idx, findings, readSpreadConfig);
  const files = new Map(members.map((m) => [m.key, m.file]));
  return { cfg: { ...expr, members }, at: (key) => files.get(key) ?? file };
}

export interface PlacedExpr {
  readonly expr: StaticExpr;
  /** Where the item's own names resolve. */
  readonly file: string;
}

/**
 * The items of a list written in place, named by constant or spread; one item that is not a list.
 * A spread operand is always a list, so `...Obj.all` is never read as a state of `Obj`.
 */
export function expandList(e: StaticExpr, site: ReadSite, budget = { spent: 0 }, spread = false): PlacedExpr[] {
  const { file, idx } = site;
  if (e.t === "arr") {
    return e.items.flatMap((item) => {
      if (item.t !== "opaque" || !item.spread) return [{ expr: item, file }];
      return spend(budget, site) ? expandList(item.spread, site, budget, true) : [];
    });
  }
  if (!spread && (e.t === "obj" || resolveObjOrStr(e, file, idx) !== undefined)) return [{ expr: e, file }];
  const name = e.t === "ident" ? e.name : null;
  const held = name === null ? "unresolved" : idx.resolveConstant(file, name, e.line, namesSrn(idx));
  // A parameter or `this.x` is not a constant anyone declared.
  if (held === null) return [];
  if (held !== "unresolved") {
    const at = { ...site, file: held.file };
    if (held.expr.t === "arr") return expandList(held.expr, at, budget, spread);
    if (!spread && (held.expr.t === "obj" || resolveObjOrStr(held.expr, held.file, idx) !== undefined)) return [{ expr: held.expr, file: held.file }];
  }
  unread(site, `Cannot read ${name === null ? "the list" : `'${name}' as a list`} statically, so its entries were not checked`, "Write the list in place, or declare it as one constant array");
  return [];
}

const namesSrn = (idx: WorkspaceTypeIndex) => (name: string, file: string): boolean =>
  resolveObjOrStr({ t: "ident", name, line: 0 }, file, idx) !== undefined;

/** The SRN one item names, directly or through a constant; an item that cannot be read is reported. */
export function readSrnItem({ expr, file }: PlacedExpr, site: ReadSite): string | undefined {
  const { idx } = site;
  const direct = resolveObjOrStr(expr, file, idx);
  if (direct !== undefined) return direct;
  const held = expr.t === "ident" ? idx.resolveConstant(file, expr.name, expr.line, namesSrn(idx)) : "unresolved";
  // A parameter or `this.x` is not a constant anyone declared.
  if (held === null) return undefined;
  const through = held === "unresolved" ? undefined : resolveObjOrStr(held.expr, held.file, idx);
  if (through === undefined) {
    const what = expr.t === "ident" ? `'${expr.name}'` : "a list entry";
    unread(site, `Cannot read ${what} as one SRN statically, so it was not checked`, "Write the SRN or object state in place, or name one constant that holds it");
  }
  return through;
}

/** The SRNs a list field names; `undefined` when it is absent or an unreadable expression. */
export function readSrnField(e: StaticExpr | undefined, site: ReadSite): string[] | undefined {
  if (!e) return undefined;
  const srns = expandList(e, site).flatMap((p) => readSrnItem(p, site) ?? []);
  return srns.length > 0 || e.t === "arr" || e.t === "ident" ? srns : undefined;
}
