/**
 * G-Trust over the anchors calls declare, shared by `verifyTrust` and `validateGraphV1`. A warning,
 * not an error: the call still counts as anchored. Zero I/O.
 */

import type { V1CallEdge, V1Finding, V1Transition } from "./schema";
import { collectAnchorLeaves, isEstateHeldLeaf } from "./trust-anchors";

/** An anchor a transition also names is left to that transition, which blocks on it. */
export function unobservedCallAnchorFindings(
  callEdges: readonly V1CallEdge[],
  transitions: readonly V1Transition[],
  estateReadTargets: ReadonlySet<string>,
): V1Finding[] {
  const minted = new Set(transitions.flatMap((t) => collectAnchorLeaves(t.anchor).map((l) => l.srn)));
  return callEdges.flatMap((edge) => {
    const decl = edge.declarations[0];
    const unobserved = new Map(
      collectAnchorLeaves(edge.trust_anchors)
        .filter((l) => l.observed === false && !minted.has(l.srn) && !isEstateHeldLeaf(l, estateReadTargets))
        .map((l) => [l.srn, l]),
    );
    return [...unobserved.values()].map((leaf): V1Finding => ({
      gate: "G-Trust",
      slug: "trust-anchor-unobserved",
      tier: "warn",
      file: decl?.path ?? "<unknown>",
      line: decl?.line ?? 1,
      symbol: decl?.symbol ?? edge.id,
      message: `External trust anchor '${leaf.srn}' on call '${edge.id}' has observed=false`,
      fix: `Run and verify probe '${leaf.probe ?? "<probe>"}' for '${leaf.srn}'`,
    }));
  });
}
