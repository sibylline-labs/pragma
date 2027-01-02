/**
 * G-Trust over the anchors calls declare, shared by `verifyTrust` and `validateGraphV1`. A warning,
 * not an error: the call still counts as anchored. Zero I/O.
 */

import type { TrustAnchorLeaf, V1CallEdge, V1Finding, V1Transition } from "./schema";
import { collectAnchorLeaves, isEstateHeldLeaf } from "./trust-anchors";

/** Why a leaf can no longer be relied on. Without an observation or `stale` there is nothing to judge. */
function staleReason(leaf: TrustAnchorLeaf, nowMs: number): string | null {
  if (leaf.stale) return "is marked stale";
  const ttl = leaf.ttl_seconds;
  if (ttl === undefined) return null;
  if (leaf.observed_at === undefined) {
    return leaf.observed === true ? "has no observation time to compare with its TTL" : null;
  }
  return (nowMs - Date.parse(leaf.observed_at)) / 1000 > ttl ? `is older than its ${ttl}s TTL` : null;
}

/**
 * An unobserved anchor a transition also names is left to that transition, which blocks on it.
 * No transition judges staleness, so a stale one is reported on the call either way.
 */
export function callAnchorFindings(
  callEdges: readonly V1CallEdge[],
  transitions: readonly V1Transition[],
  estateReadTargets: ReadonlySet<string>,
  nowMs: number,
): V1Finding[] {
  const minted = new Set(transitions.flatMap((t) => collectAnchorLeaves(t.anchor).map((l) => l.srn)));
  return callEdges.flatMap((edge) => {
    const decl = edge.declarations[0];
    const at = {
      gate: "G-Trust",
      tier: "warn",
      file: decl?.path ?? "<unknown>",
      line: decl?.line ?? 1,
      symbol: decl?.symbol ?? edge.id,
    } as const;
    const leaves = new Map(
      collectAnchorLeaves(edge.trust_anchors)
        .filter((l) => !isEstateHeldLeaf(l, estateReadTargets))
        .map((l) => [l.srn, l]),
    );
    return [...leaves.values()].flatMap((leaf): V1Finding[] => {
      const fix = `Run and verify probe '${leaf.probe ?? "<probe>"}' for '${leaf.srn}'`;
      if (leaf.observed === false) {
        if (minted.has(leaf.srn)) return [];
        const message = `External trust anchor '${leaf.srn}' on call '${edge.id}' has observed=false`;
        return [{ ...at, slug: "trust-anchor-unobserved", message, fix }];
      }
      const why = staleReason(leaf, nowMs);
      if (why === null) return [];
      const message = `External trust anchor '${leaf.srn}' on call '${edge.id}' ${why}`;
      return [{ ...at, slug: "trust-anchor-stale", message, fix }];
    });
  });
}
