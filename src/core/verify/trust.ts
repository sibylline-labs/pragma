/**
 * Verifier 3: G-Trust
 * Enforces end-to-end trust guarantees: no unanchored path from an external door
 * to a non-open internal door/service or `srn:res:public-web/...` target, no
 * unobserved external anchors (a warning on a call, an error on a mint), a warning on a stale call anchor, and no `independent: true` state backed by a
 * self-forgeable boolean anchor formula. Zero I/O.
 */

import {
  baseObjectSrn,
  collectAnchorLeaves,
  formatAnchorFormula,
  isEstateHeldLeaf,
  isPublicWebResSrn,
  isQueueResSrn,
  isSelfForgeable,
  objectStateOf,
  stripSrnVersion,
  svcSrn,
  type GraphV1,
  type V1CallEdge,
  type V1Finding,
  type V1Node,
} from "../../contracts/index";
import { callAnchorFindings } from "../../contracts/call-anchors";
import type { AssembledV1 } from "../graph/assemble";

export interface UnanchoredReach {
  readonly edge: V1CallEdge;
  readonly entryDoor: string;
}

/**
 * True iff `door` itself is an anchored verifier/minting boundary: its owning
 * service runs an anchored transition whose `to` state is explicitly declared in
 * `door.mints` or returned by `door.returns` (from an accepted input state).
 */
function isAnchoredMintingBoundary(door: V1Node, graph: GraphV1): boolean {
  const accepted = new Set((door.accepts ?? []).map(stripSrnVersion));
  const returned = new Set((door.returns ?? []).map(stripSrnVersion));
  const minted = new Set((door.mints ?? []).map(stripSrnVersion));
  for (const t of graph.transitions) {
    if (t.owner !== door.owner || t.anchor === null) continue;
    const toUnver = stripSrnVersion(t.to);
    if (minted.has(toUnver)) return true;
    if (returned.has(toUnver) && t.from.some((f) => accepted.has(stripSrnVersion(f)))) return true;
  }
  return false;
}

/**
 * Find every unanchored `calls` edge reaching a non-open, non-verifier internal
 * door/service or `srn:res:public-web/...` target from any external (`public` | `webhook`) door.
 */
export function findUnanchoredExternalPaths(graph: GraphV1): UnanchoredReach[] {
  const nodesById = new Map<string, V1Node>(graph.nodes.map((n) => [n.id, n]));
  const callEdges = graph.edges.filter((e): e is V1CallEdge => e.type === "calls");
  const outByFrom = new Map<string, V1CallEdge[]>();
  for (const e of callEdges) {
    const arr = outByFrom.get(e.from) ?? [];
    arr.push(e);
    outByFrom.set(e.from, arr);
  }

  const externalDoors = graph.nodes.filter(
    (n) => n.kind === "door" && (n.exposure === "public" || n.exposure === "webhook"),
  );
  const nonOpenExtServices = new Set(externalDoors.filter((d) => !d.open).map((d) => d.owner));

  const results: UnanchoredReach[] = [];
  const reportedEdgeIds = new Set<string>();

  for (const extDoor of externalDoors) {
    const queue: string[] = [extDoor.id];
    if (!extDoor.open || !nonOpenExtServices.has(extDoor.owner)) {
      queue.push(svcSrn(extDoor.owner));
    }
    const visited = new Set<string>(queue);

    while (queue.length > 0) {
      const place = queue.shift()!;
      for (const edge of outByFrom.get(place) ?? []) {
        if (edge.open) continue;
        if (edge.trust_anchors !== null) continue;

        const target = nodesById.get(edge.to);
        if (isQueueResSrn(edge.to)) {
          if (!visited.has(edge.to)) {
            visited.add(edge.to);
            queue.push(edge.to);
          }
          continue;
        }
        const isPublicWebTarget = isPublicWebResSrn(edge.to);
        if (target?.kind === "door") {
          if (target.open) continue;
          if (isAnchoredMintingBoundary(target, graph)) continue;
          if (!reportedEdgeIds.has(edge.id)) {
            reportedEdgeIds.add(edge.id);
            results.push({ edge, entryDoor: extDoor.id });
          }
          const nextSvc = svcSrn(target.owner);
          if (!visited.has(target.id)) { visited.add(target.id); queue.push(target.id); }
          if (!visited.has(nextSvc)) { visited.add(nextSvc); queue.push(nextSvc); }
        } else if (target?.kind === "svc" || isPublicWebTarget) {
          if (!reportedEdgeIds.has(edge.id)) {
            reportedEdgeIds.add(edge.id);
            results.push({ edge, entryDoor: extDoor.id });
          }
          if (target?.kind === "svc" && !visited.has(target.id)) {
            visited.add(target.id);
            queue.push(target.id);
          }
        }
      }
    }
  }
  return results;
}

export function verifyTrust(assembled: AssembledV1, nowMs: number = Date.now()): V1Finding[] {
  const findings: V1Finding[] = [];
  const { graph, estateReadTargets } = assembled;
  const nodesById = new Map<string, V1Node>(graph.nodes.map((n) => [n.id, n]));

  for (const hit of findUnanchoredExternalPaths(graph)) {
    const decl = hit.edge.declarations[0];
    findings.push({
      gate: "G-Trust",
      slug: "trust-unanchored-path",
      tier: "error",
      file: decl?.path ?? "<unknown>",
      line: decl?.line ?? 1,
      symbol: decl?.symbol ?? hit.edge.id,
      message: `External door '${hit.entryDoor}' reaches non-open target '${hit.edge.to}' via '${hit.edge.id}' with empty trust_anchors`,
      fix: "Require a minted object state from an anchored verifier/transition before calling this boundary, or mark the door `open: { because }` if intentionally public",
    });
  }

  const seenUnobserved = new Set<string>();
  for (const t of graph.transitions) {
    const decl = t.declarations[0];
    for (const leaf of collectAnchorLeaves(t.anchor)) {
      if (isEstateHeldLeaf(leaf, estateReadTargets)) continue;
      if (leaf.observed === false) {
        const key = `${leaf.srn}:${t.name}`;
        if (seenUnobserved.has(key)) continue;
        seenUnobserved.add(key);
        findings.push({
          gate: "G-Trust",
          slug: "trust-anchor-unobserved",
          tier: "error",
          file: decl?.path ?? "<unknown>",
          line: decl?.line ?? 1,
          symbol: decl?.symbol ?? t.name,
          message: `External trust anchor '${leaf.srn}' on '${t.name}' has observed=false`,
          fix: `Run and verify probe '${leaf.probe ?? "<probe>"}' for '${leaf.srn}' before trusting this transition`,
        });
      }
    }
  }

  const callEdges = graph.edges.filter((e): e is V1CallEdge => e.type === "calls");
  findings.push(...callAnchorFindings(callEdges, graph.transitions, estateReadTargets, nowMs));

  const reportedForgeable = new Set<string>();
  for (const t of graph.transitions) {
    if (t.anchor === null) continue;
    const base = baseObjectSrn(t.to);
    const st = objectStateOf(t.to);
    const stateDef = base && st ? nodesById.get(base)?.states?.[st] : undefined;
    if (!stateDef?.independent) continue;

    const effective = assembled.stateAnchors.get(stripSrnVersion(t.to)) ?? t.anchor;
    if (effective && isSelfForgeable(effective, estateReadTargets)) {
      const key = `${stripSrnVersion(t.to)}:${t.name}`;
      if (reportedForgeable.has(key)) continue;
      reportedForgeable.add(key);
      const decl = t.declarations[0];
      findings.push({
        gate: "G-Trust",
        slug: "trust-self-forgeable",
        tier: "error",
        file: decl?.path ?? "<unknown>",
        line: decl?.line ?? 1,
        symbol: decl?.symbol ?? t.name,
        message: `Independent state '${t.to}' has self-forgeable anchor formula ${formatAnchorFormula(effective)} (satisfiable using only estate-held secrets)`,
        fix: "Require an external non-estate-held anchor via `allOf` so estate-held secrets cannot satisfy the formula alone",
      });
    }
  }

  return findings;
}
