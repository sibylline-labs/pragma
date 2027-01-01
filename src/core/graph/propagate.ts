/**
 * Forward `trust_anchors` propagation from derived state anchors across
 * `calls` edges (including `producer -> queue -> consumer`, `cron -> door`,
 * sync BFF `out[]` return proofs, and multi-hop internal calls). Zero I/O.
 */

import {
  baseObjectSrn,
  combineAllOf,
  combineAnyOf,
  isCronResSrn,
  isQueueResSrn,
  srnOwner,
  stripSrnVersion,
  type TrustAnchorExpr,
  type V1CallEdge,
  type V1Node,
  type V1Transition,
} from "../../contracts/index";

export { computeStateAnchors } from "../../contracts/state-anchors";

/** A service or door SRN: the only kinds whose `srnOwner` names a service (a `res:` owner is the platform). */
function isServiceSideSrn(srn: string): boolean {
  return srn.startsWith("srn:svc:") || srn.startsWith("srn:door:");
}

/**
 * Propagate derived `trust_anchors` forward onto every `calls` edge:
 * 1. Intrinsic anchors from minted `in` object states (or sync BFF minted `out[]` return proof).
 * 2. Platform schedule anchor from probed `cron`/`alarm` resources onto `cron -> door` edges.
 * 3. Forward propagation across `producer -> queue -> consumer` (fail-closed if any producer is unanchored).
 * 4. Forward propagation through internal services whose every incoming door edge is anchored.
 */
export function propagateCallAnchors(
  callEdges: Map<string, V1CallEdge>,
  nodes: ReadonlyMap<string, V1Node>,
  stateAnchors: ReadonlyMap<string, TrustAnchorExpr | null>,
): void {
  for (const [id, edge] of callEdges) {
    if (isCronResSrn(edge.from) && edge.trust_anchors === null) {
      const cronNode = nodes.get(edge.from);
      if (cronNode && (cronNode.probe || cronNode.observed !== undefined)) {
        callEdges.set(id, {
          ...edge,
          trust_anchors: {
            srn: edge.from,
            ...(cronNode.probe ? { probe: cronNode.probe } : {}),
            ...(cronNode.observed !== undefined ? { observed: cronNode.observed } : {}),
            ...(cronNode.env ? { env: cronNode.env } : {}),
          },
        });
        continue;
      }
    }

    const byBase = new Map<string, { anchored: TrustAnchorExpr[]; hasUnanchored: boolean }>();
    for (const obj of edge.in) {
      const base = baseObjectSrn(obj) ?? obj;
      const bucket = byBase.get(base) ?? { anchored: [], hasUnanchored: false };
      const a = stateAnchors.get(stripSrnVersion(obj));
      if (a) bucket.anchored.push(a);
      else bucket.hasUnanchored = true;
      byBase.set(base, bucket);
    }
    const usable: TrustAnchorExpr[] = [];
    for (const bucket of byBase.values()) {
      if (bucket.anchored.length > 0 && !bucket.hasUnanchored) {
        const merged = combineAnyOf(bucket.anchored);
        if (merged) usable.push(merged);
      }
    }
    if (usable.length > 0) {
      callEdges.set(id, { ...edge, trust_anchors: combineAnyOf(usable) });
      continue;
    }

    if (edge.out.length > 0) {
      const outAnchors: TrustAnchorExpr[] = [];
      let allOutAnchored = true;
      for (const obj of edge.out) {
        const a = stateAnchors.get(stripSrnVersion(obj));
        if (a) outAnchors.push(a);
        else { allOutAnchored = false; break; }
      }
      if (allOutAnchored && outAnchors.length > 0) {
        callEdges.set(id, { ...edge, trust_anchors: combineAllOf(outAnchors) });
      }
    }
  }

  const servicesWithExternalDoor = new Set<string>();
  for (const n of nodes.values()) {
    if (n.kind === "door" && (n.exposure === "public" || n.exposure === "webhook")) {
      servicesWithExternalDoor.add(n.owner);
    }
  }

  settleInheritedAnchors(callEdges, servicesWithExternalDoor);
}

/** Edges in `outs` take the `anyOf` of every edge in `deps`, once all of them are anchored. */
interface Join {
  readonly deps: readonly string[];
  readonly outs: string[];
  waiting: number;
}

/**
 * Settle queue consumer edges from their producers and unanchored internal hops from their callers.
 * A join fires once, when its last caller is anchored, so edge order and depth do not matter and a
 * cycle that nothing outside it anchors stays `null`.
 */
function settleInheritedAnchors(callEdges: Map<string, V1CallEdge>, externalServices: ReadonlySet<string>): void {
  const serviceOf = (srn: string): string | null => (isServiceSideSrn(srn) ? (srnOwner(srn) ?? null) : null);
  const incoming = new Map<string, V1CallEdge[]>();
  for (const edge of callEdges.values()) {
    const target = serviceOf(edge.to) ?? edge.to;
    const list = incoming.get(target);
    if (list) list.push(edge);
    else incoming.set(target, [edge]);
  }

  const joins = new Map<string, Join>();
  for (const [id, edge] of callEdges) {
    const queue = isQueueResSrn(edge.from);
    const source = queue ? edge.from : serviceOf(edge.from);
    if (!source || (!queue && (edge.trust_anchors !== null || externalServices.has(source)))) continue;
    const sibling = !queue && serviceOf(edge.to) === source ? edge.to : "";
    const key = `${source} ${sibling}`;
    let join = joins.get(key);
    if (!join) {
      const deps = (incoming.get(source) ?? []).filter((e) => queue || e.to !== edge.to).map((e) => e.id);
      join = { deps, outs: [], waiting: deps.length };
      joins.set(key, join);
    }
    if (join.deps.length === 0) continue;
    join.outs.push(id);
    if (queue) callEdges.set(id, { ...edge, trust_anchors: null });
  }

  const waitingOn = new Map<string, Join[]>();
  for (const join of joins.values()) {
    for (const dep of join.deps) {
      if (callEdges.get(dep)!.trust_anchors !== null) join.waiting--;
      else waitingOn.set(dep, [...(waitingOn.get(dep) ?? []), join]);
    }
  }
  const ready = [...joins.values()].filter((j) => j.waiting === 0 && j.outs.length > 0);
  for (const join of ready) {
    const trust_anchors = combineAnyOf(join.deps.map((dep) => callEdges.get(dep)!.trust_anchors));
    for (const id of join.outs) {
      callEdges.set(id, { ...callEdges.get(id)!, trust_anchors });
      for (const next of waitingOn.get(id) ?? []) if (--next.waiting === 0) ready.push(next);
    }
  }
}
