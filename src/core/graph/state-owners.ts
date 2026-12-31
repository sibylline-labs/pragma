/**
 * Owner claims on object states. One object state may be declared by several
 * `defineObject` / `@pragma:obj` sites; when they name different owners the result
 * must not depend on file order. Zero I/O.
 */

import {
  baseObjectSrn,
  objectStateOf,
  type V1Declaration,
  type V1Finding,
  type V1Node,
} from "../../contracts/index";
import { compareCodepoints } from "../../contracts/errors";
import type { ParsedWorkspaceV1 } from "../parse/ir";
import { sortDecls } from "./assemble-helpers";

export interface StateOwnerConflict {
  readonly base: string;
  readonly state: string;
  /** Every distinct owner declared for the state, sorted by code point. */
  readonly owners: readonly string[];
  readonly declarations: readonly V1Declaration[];
}

export const stateOwnerKey = (base: string, state: string): string => `${base}#${state}`;

/** Collect every state whose declarations name more than one owner, independent of file order. */
export function collectStateOwnerConflicts(workspace: ParsedWorkspaceV1): Map<string, StateOwnerConflict> {
  const claims = new Map<string, { base: string; state: string; owners: Set<string>; decls: V1Declaration[] }>();
  const claim = (base: string, state: string, owner: string | undefined, decl: V1Declaration): void => {
    if (!owner) return;
    const key = stateOwnerKey(base, state);
    const entry = claims.get(key) ?? { base, state, owners: new Set<string>(), decls: [] };
    entry.owners.add(owner);
    entry.decls.push(decl);
    claims.set(key, entry);
  };

  for (const obj of workspace.objects) {
    const base = baseObjectSrn(obj.id) ?? obj.id;
    const decl: V1Declaration = { path: obj.file, line: obj.line, symbol: obj.symbol, primitive: "defineObject" };
    for (const [state, def] of Object.entries(obj.states)) claim(base, state, def.owner, decl);
  }
  for (const entry of workspace.typeIndex.allEntries()) {
    if (entry.kind !== "obj") continue;
    const state = objectStateOf(entry.srn);
    if (!state) continue;
    const decl: V1Declaration = { path: entry.file, line: entry.line, symbol: entry.symbol, primitive: "@pragma:obj" };
    claim(baseObjectSrn(entry.srn) ?? entry.srn, state, entry.owner, decl);
  }

  const conflicts = new Map<string, StateOwnerConflict>();
  for (const [key, c] of claims) {
    if (c.owners.size < 2) continue;
    conflicts.set(key, {
      base: c.base,
      state: c.state,
      owners: [...c.owners].sort(compareCodepoints),
      declarations: sortDecls(c.decls),
    });
  }
  return conflicts;
}

/** Pin each conflicted state to its first owner by code point, so the graph is order-independent. */
export function pinConflictedOwners(nodes: Map<string, V1Node>, conflicts: ReadonlyMap<string, StateOwnerConflict>): void {
  for (const c of conflicts.values()) {
    const node = nodes.get(c.base);
    const def = node?.states?.[c.state];
    if (!node || !def) continue;
    nodes.set(c.base, { ...node, states: { ...node.states, [c.state]: { ...def, owner: c.owners[0]! } } });
  }
}

export function stateOwnerConflictFindings(conflicts: ReadonlyMap<string, StateOwnerConflict>): V1Finding[] {
  return [...conflicts.values()].map((c) => {
    const first = c.declarations[0]!;
    return {
      gate: "G-Mint",
      slug: "obj-state-owner-conflict",
      tier: "error",
      file: first.path,
      line: first.line,
      symbol: first.symbol ?? c.base,
      message: `State '${c.state}' of '${c.base}' is declared with conflicting owners: ${c.owners.join(", ")}`,
      fix: `Declare one owner for '${c.state}' across every defineObject / @pragma:obj site of '${c.base}'`,
    } satisfies V1Finding;
  });
}
