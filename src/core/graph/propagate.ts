/**
 * State-anchor derivation and forward `trust_anchors` propagation across
 * `calls` edges (including `producer -> queue -> consumer`, `cron -> door`,
 * sync BFF `out[]` return proofs, and multi-hop internal calls). Zero I/O.
 */

import {
  baseObjectSrn,
  combineAllOf,
  combineAnyOf,
  isCronResSrn,
  isQueueResSrn,
  normalizeAnchorExpr,
  objectStateOf,
  srnOwner,
  stripSrnVersion,
  type TrustAnchorExpr,
  type V1CallEdge,
  type V1Node,
  type V1Transition,
} from "../../contracts/index";

/** A service or door SRN: the only kinds whose `srnOwner` names a service (a `res:` owner is the platform). */
function isServiceSideSrn(srn: string): boolean {
  return srn.startsWith("srn:svc:") || srn.startsWith("srn:door:");
}

/** Compute derived `TrustAnchorExpr | null` for every minted object state via fixed-point walk. */
export function computeStateAnchors(
  transitions: readonly V1Transition[],
  nodes: ReadonlyMap<string, V1Node>,
): Map<string, TrustAnchorExpr | null> {
  const anchors = new Map<string, TrustAnchorExpr | null>();
  const unanchored = new Set<string>();

  const isEntryState = (objSrn: string): boolean => {
    const base = baseObjectSrn(objSrn);
    const st = objectStateOf(objSrn);
    if (!base || !st) return false;
    return nodes.get(base)?.states?.[st]?.kind === "entry";
  };

  for (let iter = 0; iter < 12; iter++) {
    let changed = false;
    const grouped = new Map<string, (TrustAnchorExpr | null)[]>();
    for (const t of transitions) {
      const targetKey = stripSrnVersion(t.to);
      if (t.anchor === null) {
        unanchored.add(targetKey);
        const list = grouped.get(targetKey) ?? [];
        list.push(null);
        grouped.set(targetKey, list);
        continue;
      }
      const upstreamExprs: TrustAnchorExpr[] = [];
      for (const f of t.from) {
        if (isEntryState(f)) continue;
        const up = anchors.get(stripSrnVersion(f));
        if (up) upstreamExprs.push(up);
      }
      const effective =
        upstreamExprs.length > 0 ? combineAllOf([...upstreamExprs, t.anchor]) : normalizeAnchorExpr(t.anchor);
      const list = grouped.get(targetKey) ?? [];
      list.push(effective);
      grouped.set(targetKey, list);
    }
    for (const [key, exprs] of grouped) {
      const next = unanchored.has(key) ? null : combineAnyOf(exprs);
      const prev = anchors.get(key);
      if (JSON.stringify(prev ?? null) !== JSON.stringify(next ?? null) || !anchors.has(key)) {
        anchors.set(key, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return anchors;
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

  for (let iter = 0; iter < 12; iter++) {
    let changed = false;
    for (const [id, edge] of callEdges) {
      if (isQueueResSrn(edge.from)) {
        const producers = [...callEdges.values()].filter((e) => e.to === edge.from);
        if (producers.length > 0) {
          const next = producers.every((p) => p.trust_anchors !== null)
            ? combineAnyOf(producers.map((p) => p.trust_anchors))
            : null;
          if (JSON.stringify(edge.trust_anchors) !== JSON.stringify(next)) {
            callEdges.set(id, { ...edge, trust_anchors: next });
            changed = true;
          }
        }
        continue;
      }
      if (edge.trust_anchors !== null) continue;
      if (!isServiceSideSrn(edge.from)) continue;
      const fromSvc = srnOwner(edge.from);
      if (!fromSvc || servicesWithExternalDoor.has(fromSvc)) continue;
      const incoming = [...callEdges.values()].filter(
        (e) => isServiceSideSrn(e.to) && srnOwner(e.to) === fromSvc && e.to !== edge.to,
      );
      if (incoming.length > 0 && incoming.every((e) => e.trust_anchors !== null)) {
        const inherited = combineAnyOf(incoming.map((e) => e.trust_anchors));
        if (inherited) {
          callEdges.set(id, { ...edge, trust_anchors: inherited });
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
}
