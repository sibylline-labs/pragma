/**
 * Verifier 2: G-Mint
 * Enforces state-minting discipline: only the owning service may mint a `minted`
 * state, every mint carries a non-null anchor, and every external `srn:res:` anchor
 * declares a `probe` contract. Zero I/O.
 */

import {
  baseObjectSrn,
  collectAnchorLeaves,
  isEstateHeldLeaf,
  isValidProbeSpec,
  objectStateOf,
  parseSrn,
  V1_PROBE_GRAMMAR_HINT,
  type V1Finding,
  type V1Node,
} from "../../contracts/index";
import type { AssembledV1 } from "../graph/assemble";
import { stateOwnerKey } from "../graph/state-owners";

export function verifyMint(assembled: AssembledV1, parseFindings: readonly V1Finding[] = []): V1Finding[] {
  const findings: V1Finding[] = [
    ...parseFindings.filter((f) => f.gate === "G-Mint"),
    ...assembled.assemblyFindings.filter((f) => f.gate === "G-Mint"),
  ];
  const nodesById = new Map<string, V1Node>(assembled.graph.nodes.map((n) => [n.id, n]));

  for (const t of assembled.graph.transitions) {
    const decl = t.declarations[0];
    const file = decl?.path ?? "<unknown>";
    const line = decl?.line ?? 1;
    const symbol = decl?.symbol ?? t.name;

    const base = baseObjectSrn(t.to);
    const state = objectStateOf(t.to);
    const parsed = parseSrn(t.to);
    const objNode = base ? nodesById.get(base) : undefined;
    const stateDef = state ? objNode?.states?.[state] : undefined;
    const declaredOwners = base && state ? assembled.stateOwnerConflicts.get(stateOwnerKey(base, state))?.owners : undefined;
    const expectedOwner = declaredOwners?.find((o) => o !== t.owner) ?? stateDef?.owner ?? parsed?.owner;

    if (expectedOwner && stateDef?.kind !== "entry" && t.owner !== expectedOwner) {
      findings.push({
        gate: "G-Mint",
        slug: "mint-owner-violation",
        tier: "error",
        file,
        line,
        symbol,
        message: `Service '${t.owner}' mints '${t.to}', which is owned by '${expectedOwner}'`,
        fix: `Move the mint transition to '${expectedOwner}' or call '${expectedOwner}' via defineClient`,
      });
    }

    if (t.anchor === null) {
      findings.push({
        gate: "G-Mint",
        slug: "mint-unanchored",
        tier: "error",
        file,
        line,
        symbol,
        message: `Transition '${t.name}' mints '${t.to}' without a trust anchor`,
        fix: "Declare a cryptographic or probed external `anchor` on defineTransition/verifier",
      });
      continue;
    }

    for (const leaf of collectAnchorLeaves(t.anchor)) {
      if (isEstateHeldLeaf(leaf, assembled.estateReadTargets)) continue;
      const resNode = nodesById.get(leaf.srn);
      const probe = leaf.probe ?? resNode?.probe;
      if (!probe || probe.trim() === "") {
        findings.push({
          gate: "G-Mint",
          slug: "anchor-unprobed",
          tier: "error",
          file,
          line,
          symbol,
          message: `External trust anchor '${leaf.srn}' on '${t.name}' has no probe contract`,
          fix: `Add a non-empty \`probe\` contract string to anchor '${leaf.srn}'`,
        });
      } else if (!isValidProbeSpec(probe)) {
        findings.push({
          gate: "G-Mint",
          slug: "anchor-probe-invalid",
          tier: "error",
          file,
          line,
          symbol,
          message: `Probe '${probe}' on external trust anchor '${leaf.srn}' of '${t.name}' matches no allowed probe prefix`,
          fix: `Use one of: ${V1_PROBE_GRAMMAR_HINT}`,
        });
      }
    }
  }

  return findings;
}
