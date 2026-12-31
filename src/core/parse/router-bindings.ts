/**
 * `doorRouter(<door constant>, handlers)`: checks the handlers' types where the router is written
 * and merges them into the door, which may be declared in another file. Zero I/O.
 */

import type { V1Finding } from "../../contracts/index";
import type { PrimitiveCallSite, StaticExpr } from "./expr-eval";
import type { ParsedDoorDecl } from "./ir";
import { extractBoundaryMethods } from "./primitive-helpers";
import type { WorkspaceTypeIndex } from "./type-index";

export interface ParsedRouterBinding {
  readonly door: string;
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly in: readonly string[];
  readonly out: readonly string[];
  readonly envelope?: string;
}

/** A lone typed handler reads as a map of one. A route table is typed by its schemas and is left alone. */
function handlerMap(e: StaticExpr | undefined): StaticExpr | undefined {
  if (e?.t !== "fn" || e.body?.t === "obj") return e;
  return { t: "obj", members: [{ key: "handler", shorthand: false, value: e, line: e.line }], line: e.line };
}

export function readRouterBinding(
  call: PrimitiveCallSite,
  file: string,
  idx: WorkspaceTypeIndex,
  findings: V1Finding[],
): ParsedRouterBinding | null {
  const target = call.args[0];
  if (target?.t !== "ident") return null;
  const res = idx.resolveSymbol(file, target.name);
  const door = res.ok && res.entry.kind === "door" ? res.entry.srn : null;
  // A parameter or `this.env` is not a constant anyone declared, so there is no door to look for.
  if (!door && !idx.isImported(file, target.name)) return null;
  const symbol = call.symbol || call.callee;
  const types = extractBoundaryMethods(call, handlerMap(call.args[1]), file, idx, undefined, findings);
  if (!door) {
    findings.push({
      gate: "G-Boundary", slug: "obj-type-unresolvable", tier: "warn", file, line: call.line, symbol,
      message: `Cannot resolve door '${target.name}' to a defineDoor constant, so its handlers were not matched to a door`,
      fix: `Export '${target.name}' as a defineDoor constant from a scanned source file`,
    });
    return null;
  }
  return {
    door, file, line: call.line, symbol, in: types.inObjs, out: types.outObjs,
    ...(types.derivedEnv ? { envelope: types.derivedEnv } : {}),
  };
}

/** Adds each router's handler types to the door it serves, as inline `calls` on the door would. */
export function mergeRouterBindings(
  doors: readonly ParsedDoorDecl[],
  bindings: readonly ParsedRouterBinding[],
  findings: V1Finding[],
): ParsedDoorDecl[] {
  const merged = [...doors];
  for (const b of bindings) {
    const at = merged.findIndex((d) => d.door === b.door);
    const door = merged[at];
    if (!door) continue;
    if (door.envelope && b.envelope && door.envelope !== b.envelope) {
      findings.push({
        gate: "G-Contract", slug: "contract-envelope-mismatch", tier: "error", file: b.file, line: b.line, symbol: b.symbol,
        message: `Door '${b.door}' declares envelope '${door.envelope}' but its router's handlers return '${b.envelope}'`,
        fix: `Align the handler return types with '${door.envelope}'`,
      });
    }
    const envelope = door.envelope ?? b.envelope;
    merged[at] = {
      ...door,
      accepts: [...new Set([...door.accepts, ...b.in])],
      ...(b.out.length > 0 ? { returns: [...new Set([...(door.returns ?? []), ...b.out])] } : {}),
      ...(envelope ? { envelope } : {}),
    };
  }
  return merged;
}
