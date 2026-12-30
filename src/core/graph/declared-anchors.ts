/**
 * Trust anchors a `pragma.ts` declares on a client or door. Each one describes its resource node
 * and anchors the `calls` edge its declaration draws. Zero I/O.
 */

import {
  applyAnchorObservations,
  collectAnchorLeaves,
  combineAllOf,
  freshnessOf,
  type TrustAnchorLeaf,
  type V1AnchorObservation,
  type V1CallEdge,
  type V1Node,
} from "../../contracts/index";
import type { ParsedWorkspaceV1 } from "../parse/ir";
import { ensureNode } from "./assemble-helpers";

export interface DeclaredAnchor {
  readonly edgeId: string;
  readonly leaf: TrustAnchorLeaf;
}

export function declaredAnchors(
  workspace: ParsedWorkspaceV1,
  observations: ReadonlyMap<string, V1AnchorObservation>,
): DeclaredAnchor[] {
  const declared = [
    ...workspace.clients.map((c) => ({ edgeId: `calls:${c.from}->${c.to}`, anchor: c.anchor })),
    ...workspace.doors.map((d) => ({ edgeId: `calls:${d.from}->${d.door}`, anchor: d.anchor })),
  ];
  return declared.flatMap(({ edgeId, anchor }) =>
    collectAnchorLeaves(applyAnchorObservations(anchor ?? null, observations)).map((leaf) => ({ edgeId, leaf })),
  );
}

export function applyLeafToNode(nodes: Map<string, V1Node>, leaf: TrustAnchorLeaf): void {
  const n = ensureNode(nodes, leaf.srn, "derived");
  if (!n || n.kind !== "res") return;
  nodes.set(leaf.srn, {
    ...n, ...(leaf.probe ? { probe: leaf.probe } : {}),
    ...(leaf.observed !== undefined ? { observed: leaf.observed } : {}),
    ...(leaf.env ? { env: leaf.env } : {}),
    ...freshnessOf(leaf, n),
  });
}

/** Runs after propagation: an anchor on one call proves nothing about the calls downstream of it. */
export function seedDeclaredAnchors(callEdges: Map<string, V1CallEdge>, declared: readonly DeclaredAnchor[]): void {
  for (const { edgeId, leaf } of declared) {
    const edge = callEdges.get(edgeId);
    if (edge) callEdges.set(edgeId, { ...edge, trust_anchors: combineAllOf([edge.trust_anchors, leaf]) });
  }
}
