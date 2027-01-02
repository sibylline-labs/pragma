/**
 * Python primitive config expansion (`**base`, positional config dicts) with keyword-alias
 * normalization and unread-handler warnings. Zero I/O.
 */

import type { V1Finding } from "../../contracts/index";
import { readConfig, unread, type PlacedConfig, type ReadSite } from "./by-name";
import type { StaticExpr } from "./expr-eval";
import { normalizePyKey } from "./py-expr";

/** Expands a Python primitive's config object and normalizes `from_`/`in_`/`inputs`/`outputs`. */
export const readPyConfig = (expr: StaticExpr | undefined, site: ReadSite): PlacedConfig =>
  readConfig(expr, site, normalizePyKey);

/** Reports factory calls and opaque expressions inside a Python `handlers=`/`calls=` dict. */
export function warnUnreadPyHandlers(
  expr: StaticExpr | undefined,
  file: string,
  symbol: string,
  findings: V1Finding[],
): void {
  if (expr?.t !== "obj") return;
  for (const m of expr.members) {
    if (m.value.t !== "call" && !(m.value.t === "opaque" && !m.value.spread)) continue;
    const key = m.key ?? "<computed>";
    unread(
      { file, line: m.line, symbol: symbol ? `${symbol}.${key}` : key, findings },
      `Cannot read handler '${key}' statically, so it was not checked`,
      "Write the handler as a named function",
    );
  }
}
