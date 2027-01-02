/**
 * `doorRouter(<door constant>, handlers)`: checks the handlers' types where the router is written
 * and merges them into the door, which may be declared in another file. Zero I/O.
 */

import type { V1Finding } from "../../contracts/index";
import { objMember, type PrimitiveCallSite, type StaticExpr } from "./expr-eval";
import type { ParsedDoorDecl } from "./ir";
import { readByName, readConfig } from "./by-name";
import { extractBoundaryMethods } from "./primitive-helpers";
import { doorSrnOf } from "./srn-expr";
import type { SourceFileInput, WorkspaceTypeIndex } from "./type-index";

export interface ParsedRouterBinding {
  readonly door: string;
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly in: readonly string[];
  readonly out: readonly string[];
  readonly envelope?: string;
}

/** True when a factory's returned value is a table of handlers, not one handler's response. */
function isTable(value: StaticExpr, file: string, idx: WorkspaceTypeIndex): boolean {
  const held = value.t === "ident" ? idx.resolveConstant(file, value.name, value.line) : null;
  const table = held && held !== "unresolved" ? held.expr : value;
  return table.t === "obj" && table.members.some((m) => {
    if (m.value.t === "obj") return objMember(m.value, "handler") !== undefined;
    const named = m.value.t === "ident" ? idx.resolveConstant(file, m.value.name, m.value.line) : null;
    return m.value.t === "fn" || (named !== null && named !== "unresolved" && named.expr.t === "fn");
  });
}

/** A lone typed handler reads as a map of one. A route table is typed by its schemas and is left alone. */
function handlerMap(e: StaticExpr | undefined, file: string, idx: WorkspaceTypeIndex): StaticExpr | undefined {
  if (e?.t !== "fn" || e.body?.t === "obj" || e.block?.returned.some((v) => isTable(v, file, idx))) return e;
  return { t: "obj", members: [{ key: "handler", shorthand: false, value: e, line: e.line }], line: e.line };
}

export function readRouterBinding(
  call: PrimitiveCallSite,
  { path: file }: SourceFileInput,
  idx: WorkspaceTypeIndex,
  findings: V1Finding[],
): ParsedRouterBinding | null {
  const target = call.args[0];
  const inPlace = target?.t === "call" && /(?:^|\.)defineDoor$/.test(target.callee);
  const symbol = call.symbol || call.callee;
  const unchecked = (message: string, fix: string): null => {
    findings.push({ gate: "G-Boundary", slug: "obj-type-unresolvable", tier: "warn", file, line: call.line, symbol, message, fix });
    return null;
  };
  // A ternary, `??`, computed key or factory call: which door it is cannot be told statically.
  if (!inPlace && (target?.t === "opaque" || target?.t === "call")) {
    return unchecked("Cannot read the door statically, so its handlers were not checked", "Pass a defineDoor constant by name");
  }
  if (target?.t !== "ident" && !inPlace) return null;
  const name = target.t === "ident" ? target.name : target.callee;
  const doorOf = (config: StaticExpr | undefined, at: string): string | null =>
    doorSrnOf(objMember(readConfig(config, { file: at, line: call.line, symbol, idx, findings: [] }).cfg, "door"), idx.serviceOf(at));
  let door = inPlace ? doorOf(target.args[0], file) : idx.resolveDoor(file, name);
  // A name two doors share stays unresolved: neither may take the handlers.
  if (!door && !inPlace && !idx.mayNameDoor(file, name)) {
    const held = idx.resolveConstant(file, name, call.line);
    // A parameter or `this.env` is not a constant anyone declared, so there is no door to look for.
    if (held === null) return null;
    if (held && held !== "unresolved" && held.expr.t === "call" && /(?:^|\.)defineDoor$/.test(held.expr.callee)) {
      door = doorOf(held.expr.args[0], held.file);
    }
  }
  if (!door) {
    return unchecked(
      `Cannot resolve door '${name}' to one defineDoor constant, so its handlers were not checked`,
      `Declare '${name}' once, as a defineDoor constant with a literal door in a scanned source file`,
    );
  }
  const map = readByName(call.args[1], file, call.line, symbol, idx, findings);
  const types = extractBoundaryMethods(call, handlerMap(map.expr, map.file, idx), map.file, idx, undefined, findings);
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
