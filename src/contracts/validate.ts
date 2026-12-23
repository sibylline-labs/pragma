/**
 * Pure contract-level graph validator for pragma 1.0.0-alpha1.
 * Evaluates G-Mint, G-Trust, and G-Coherence directly over a `GraphV1` +
 * optional `V1Observations` with zero I/O.
 */

import type {
  GraphV1,
  TrustAnchorExpr,
  V1AnchorObservation,
  V1CallEdge,
  V1Finding,
  V1Node,
  V1Observations,
  V1ReadEdge,
  V1Transition,
} from "./schema";
import {
  baseObjectSrn,
  isPublicWebResSrn,
  isQueueResSrn,
  objectStateOf,
  parseSrn,
  stripSrnVersion,
  svcSrn,
} from "./srn";
import {
  applyAnchorObservations,
  collectAnchorLeaves,
  combineAllOf,
  combineAnyOf,
  formatAnchorFormula,
  isEstateHeldLeaf,
  isSelfForgeable,
  normalizeAnchorExpr,
} from "./trust-anchors";
import { isValidProbeSpec, V1_PROBE_GRAMMAR_HINT } from "./vocab";
import { checkCoherenceInvariants } from "./validate-coherence";

function computeStateAnchors(
  transitions: readonly V1Transition[],
  nodesById: ReadonlyMap<string, V1Node>,
): Map<string, TrustAnchorExpr | null> {
  const anchors = new Map<string, TrustAnchorExpr | null>();
  const unanchored = new Set<string>();
  const isEntry = (srn: string): boolean => {
    const base = baseObjectSrn(srn);
    const st = objectStateOf(srn);
    return Boolean(base && st && nodesById.get(base)?.states?.[st]?.kind === "entry");
  };
  for (let iter = 0; iter < 12; iter++) {
    let changed = false;
    const grouped = new Map<string, (TrustAnchorExpr | null)[]>();
    for (const t of transitions) {
      const key = stripSrnVersion(t.to);
      const list = grouped.get(key) ?? [];
      if (t.anchor === null) {
        unanchored.add(key);
        list.push(null);
      } else {
        const up = t.from
          .filter((f) => !isEntry(f))
          .map((f) => anchors.get(stripSrnVersion(f)))
          .filter((a): a is TrustAnchorExpr => Boolean(a));
        list.push(up.length > 0 ? combineAllOf([...up, t.anchor]) : normalizeAnchorExpr(t.anchor));
      }
      grouped.set(key, list);
    }
    for (const [key, exprs] of grouped) {
      const next = unanchored.has(key) ? null : combineAnyOf(exprs);
      if (JSON.stringify(anchors.get(key) ?? null) !== JSON.stringify(next ?? null) || !anchors.has(key)) {
        anchors.set(key, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return anchors;
}

function isAnchoredMintingBoundary(door: V1Node, transitions: readonly V1Transition[]): boolean {
  const accepted = new Set((door.accepts ?? []).map(stripSrnVersion));
  const returned = new Set((door.returns ?? []).map(stripSrnVersion));
  const minted = new Set((door.mints ?? []).map(stripSrnVersion));
  return transitions.some((t) => {
    if (t.owner !== door.owner || t.anchor === null) return false;
    const toUnver = stripSrnVersion(t.to);
    return minted.has(toUnver) || (returned.has(toUnver) && t.from.some((f) => accepted.has(stripSrnVersion(f))));
  });
}

function checkUnanchoredExternalPaths(
  nodes: readonly V1Node[],
  nodesById: ReadonlyMap<string, V1Node>,
  callEdges: readonly V1CallEdge[],
  transitions: readonly V1Transition[],
  findings: V1Finding[],
): void {
  const outByFrom = new Map<string, V1CallEdge[]>();
  for (const e of callEdges) {
    const arr = outByFrom.get(e.from) ?? [];
    arr.push(e);
    outByFrom.set(e.from, arr);
  }
  const extDoors = nodes.filter((n) => n.kind === "door" && (n.exposure === "public" || n.exposure === "webhook"));
  const nonOpenExtServices = new Set(extDoors.filter((d) => !d.open).map((d) => d.owner));
  const reported = new Set<string>();

  for (const extDoor of extDoors) {
    const queue: string[] = [extDoor.id];
    if (!extDoor.open || !nonOpenExtServices.has(extDoor.owner)) queue.push(svcSrn(extDoor.owner));
    const visited = new Set<string>(queue);
    while (queue.length > 0) {
      const place = queue.shift()!;
      for (const edge of outByFrom.get(place) ?? []) {
        if (edge.open || edge.trust_anchors !== null) continue;
        const target = nodesById.get(edge.to);
        if (isQueueResSrn(edge.to)) {
          if (!visited.has(edge.to)) { visited.add(edge.to); queue.push(edge.to); }
          continue;
        }
        const isPublicWebTarget = isPublicWebResSrn(edge.to);
        if (target?.kind === "door") {
          if (target.open || isAnchoredMintingBoundary(target, transitions)) continue;
        } else if (target?.kind !== "svc" && !isPublicWebTarget) {
          continue;
        }
        if (!reported.has(edge.id)) {
          reported.add(edge.id);
          const decl = edge.declarations[0];
          findings.push({
            gate: "G-Trust",
            slug: "trust-unanchored-path",
            tier: "error",
            file: decl?.path ?? "<graph>",
            line: decl?.line ?? 1,
            symbol: decl?.symbol ?? edge.id,
            message: `External door '${extDoor.id}' reaches non-open target '${edge.to}' via '${edge.id}' with empty trust_anchors`,
            fix: "Require a minted object state from an anchored verifier/transition before this hop, or declare open: { because }",
          });
        }
        if (target?.kind === "door") {
          const nextSvc = svcSrn(target.owner);
          if (!visited.has(target.id)) { visited.add(target.id); queue.push(target.id); }
          if (!visited.has(nextSvc)) { visited.add(nextSvc); queue.push(nextSvc); }
        } else if (target?.kind === "svc" && !visited.has(target.id)) {
          visited.add(target.id);
          queue.push(target.id);
        }
      }
    }
  }
}

/** Validate G-Mint, G-Trust, and G-Coherence invariants directly over a GraphV1 + optional observations. */
export function validateGraphV1(graph: GraphV1, observations?: V1Observations): V1Finding[] {
  const findings: V1Finding[] = [];
  const obsMap = new Map<string, V1AnchorObservation>();
  for (const a of observations?.anchors ?? []) obsMap.set(a.srn, a);

  const nodesById = new Map<string, V1Node>(graph.nodes.map((n) => [n.id, n]));
  const readEdges = graph.edges.filter((e): e is V1ReadEdge => e.type === "reads");
  const estateReadTargets = new Set<string>(readEdges.map((r) => r.to));
  const callEdges: V1CallEdge[] = graph.edges
    .filter((e): e is V1CallEdge => e.type === "calls")
    .map((e) => ({ ...e, trust_anchors: applyAnchorObservations(e.trust_anchors, obsMap) }));
  const transitions: V1Transition[] = graph.transitions.map((t) => ({
    ...t,
    anchor: applyAnchorObservations(normalizeAnchorExpr(t.anchor), obsMap),
  }));
  const stateAnchors = computeStateAnchors(transitions, nodesById);
  const serviceEnvs = observations?.service_envs ?? {};

  for (const t of transitions) {
    const decl = t.declarations[0];
    const file = decl?.path ?? "<graph>";
    const line = decl?.line ?? 1;
    const symbol = decl?.symbol ?? t.name;
    const base = baseObjectSrn(t.to);
    const st = objectStateOf(t.to);
    const stateDef = base && st ? nodesById.get(base)?.states?.[st] : undefined;
    const expectedOwner = stateDef?.owner ?? parseSrn(t.to)?.owner;

    if (expectedOwner && stateDef?.kind !== "entry" && t.owner !== expectedOwner) {
      findings.push({
        gate: "G-Mint", slug: "mint-owner-violation", tier: "error", file, line, symbol,
        message: `Service '${t.owner}' mints '${t.to}', which is owned by '${expectedOwner}'`,
        fix: `Move the mint transition to '${expectedOwner}'`,
      });
    }
    if (t.anchor === null) {
      findings.push({
        gate: "G-Mint", slug: "mint-unanchored", tier: "error", file, line, symbol,
        message: `Transition '${t.name}' mints '${t.to}' without a trust anchor`,
        fix: "Declare a cryptographic or probed external anchor on the transition",
      });
      continue;
    }

    const leaves = collectAnchorLeaves(t.anchor);
    const targetEnv = t.env ?? serviceEnvs[t.owner];
    const leafEnvs = new Set<string>();
    for (const leaf of leaves) {
      if (leaf.env) leafEnvs.add(leaf.env);
      if (!isEstateHeldLeaf(leaf, estateReadTargets)) {
        const probe = leaf.probe ?? nodesById.get(leaf.srn)?.probe;
        if (!probe || probe.trim() === "") {
          findings.push({
            gate: "G-Mint", slug: "anchor-unprobed", tier: "error", file, line, symbol,
            message: `External trust anchor '${leaf.srn}' on '${t.name}' has no probe contract`,
            fix: `Add a non-empty probe contract to anchor '${leaf.srn}'`,
          });
        } else if (!isValidProbeSpec(probe)) {
          findings.push({
            gate: "G-Mint", slug: "anchor-probe-invalid", tier: "error", file, line, symbol,
            message: `Probe '${probe}' on external trust anchor '${leaf.srn}' of '${t.name}' matches no allowed probe prefix`,
            fix: `Use one of: ${V1_PROBE_GRAMMAR_HINT}`,
          });
        }
        if (leaf.observed === false) {
          findings.push({
            gate: "G-Trust", slug: "trust-anchor-unobserved", tier: "error", file, line, symbol,
            message: `External trust anchor '${leaf.srn}' on '${t.name}' has observed=false`,
            fix: `Run and verify probe '${probe ?? "<probe>"}' for '${leaf.srn}'`,
          });
        }
      }
      if (targetEnv && leaf.env && leaf.env !== targetEnv) {
        findings.push({
          gate: "G-Coherence", slug: "env-anchor-mismatch", tier: "error", file, line, symbol,
          message: `Anchor '${leaf.srn}' (env='${leaf.env}') crosses into '${targetEnv}' transition '${t.name}'`,
          fix: `Bind a '${targetEnv}' anchor for '${t.name}' instead of '${leaf.env}'`,
        });
      }
    }
    if (leafEnvs.size > 1) {
      findings.push({
        gate: "G-Coherence", slug: "env-anchor-mismatch", tier: "error", file, line, symbol,
        message: `Transition '${t.name}' mixes trust anchors from multiple environments: ${[...leafEnvs].sort().join(", ")}`,
        fix: "Ensure every anchor in a transition belongs to the same environment",
      });
    }
    if (stateDef?.independent) {
      const effective = stateAnchors.get(stripSrnVersion(t.to)) ?? t.anchor;
      if (effective && isSelfForgeable(effective, estateReadTargets)) {
        findings.push({
          gate: "G-Trust", slug: "trust-self-forgeable", tier: "error", file, line, symbol,
          message: `Independent state '${t.to}' has self-forgeable anchor formula ${formatAnchorFormula(effective)}`,
          fix: "Require an external non-estate-held anchor via allOf",
        });
      }
    }
  }

  checkUnanchoredExternalPaths(graph.nodes, nodesById, callEdges, transitions, findings);
  checkCoherenceInvariants(graph.nodes, nodesById, callEdges, readEdges, transitions, serviceEnvs, findings);
  return findings;
}
