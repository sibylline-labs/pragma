/**
 * Pure G-Coherence helpers for `validateGraphV1`: orphaned minted states,
 * `derived_from` governed parameter reads, and edge environment monotonicity.
 */

import type { V1CallEdge, V1Finding, V1Node, V1ReadEdge, V1Transition } from "./schema";
import { baseObjectSrn, objectStateOf, objSrn, parseSrn, srnOwner, stripSrnVersion } from "./srn";
import { collectAnchorLeaves } from "./trust-anchors";

export function checkCoherenceInvariants(
  nodes: readonly V1Node[],
  nodesById: ReadonlyMap<string, V1Node>,
  callEdges: readonly V1CallEdge[],
  readEdges: readonly V1ReadEdge[],
  transitions: readonly V1Transition[],
  serviceEnvs: Readonly<Record<string, string>>,
  findings: V1Finding[],
): void {
  // 1. Edge env-monotonicity
  for (const edge of callEdges) {
    const targetSvc = srnOwner(edge.to);
    const targetEnv = targetSvc ? serviceEnvs[targetSvc] : undefined;
    if (!targetEnv) continue;
    const decl = edge.declarations[0];
    for (const leaf of collectAnchorLeaves(edge.trust_anchors)) {
      if (leaf.env && leaf.env !== targetEnv) {
        findings.push({
          gate: "G-Coherence",
          slug: "env-anchor-mismatch",
          tier: "error",
          file: decl?.path ?? "<graph>",
          line: decl?.line ?? 1,
          symbol: decl?.symbol ?? edge.id,
          message: `Edge '${edge.id}' carries '${leaf.env}' anchor '${leaf.srn}' into '${targetEnv}' service '${targetSvc}'`,
          fix: `Ensure '${edge.id}' carries only '${targetEnv}'-verified trust anchors`,
        });
      }
    }
  }

  // 2. Orphaned minted states (excluding explicit `terminal: true`)
  const consumed = new Set<string>();
  for (const e of callEdges) for (const s of e.in) consumed.add(stripSrnVersion(s));
  for (const n of nodes) if (n.kind === "door") for (const a of n.accepts ?? []) consumed.add(stripSrnVersion(a));
  for (const t of transitions) for (const f of t.from) consumed.add(stripSrnVersion(f));

  const reportedOrphans = new Set<string>();
  for (const t of transitions) {
    const key = stripSrnVersion(t.to);
    const base = baseObjectSrn(t.to);
    const st = objectStateOf(t.to);
    if (consumed.has(key) || reportedOrphans.has(key) || (base && st && nodesById.get(base)?.states?.[st]?.terminal)) {
      continue;
    }
    reportedOrphans.add(key);
    const decl = t.declarations[0];
    findings.push({
      gate: "G-Coherence",
      slug: "obj-state-orphaned",
      tier: "error",
      file: decl?.path ?? "<graph>",
      line: decl?.line ?? 1,
      symbol: decl?.symbol ?? t.name,
      message: `Minted state '${t.to}' has zero downstream consumers`,
      fix: `Wire '${t.to}' into a downstream boundary or mark it terminal: true`,
    });
  }

  // 3. Declared minted states and `derived_from` parameter read coherence
  const readsByService = new Map<string, Set<string>>();
  for (const r of readEdges) {
    const svc = srnOwner(r.from);
    if (!svc) continue;
    const set = readsByService.get(svc) ?? new Set<string>();
    set.add(r.to);
    readsByService.set(svc, set);
  }

  for (const node of nodes) {
    if (node.kind !== "obj") continue;
    const parsed = parseSrn(node.id);
    if (parsed?.kind === "obj" && node.states) {
      for (const [stName, def] of Object.entries(node.states)) {
        if (def.kind !== "minted" || def.terminal) continue;
        const stSrn = objSrn(parsed.owner, parsed.name, stName);
        if (consumed.has(stSrn) || reportedOrphans.has(stSrn)) continue;
        reportedOrphans.add(stSrn);
        const decl = node.declarations[0];
        findings.push({
          gate: "G-Coherence",
          slug: "obj-state-orphaned",
          tier: "error",
          file: decl?.path ?? "<graph>",
          line: decl?.line ?? 1,
          symbol: decl?.symbol ?? stSrn,
          message: `Declared minted state '${stSrn}' has zero downstream consumers`,
          fix: `Consume '${stSrn}' at a boundary or mark it terminal: true`,
        });
      }
    }
    if (!node.derived_from || node.derived_from.length === 0) continue;
    const participants = new Set<string>();
    for (const t of transitions) {
      if (baseObjectSrn(t.to) === node.id || t.from.some((f) => baseObjectSrn(f) === node.id)) participants.add(t.owner);
    }
    for (const d of nodes) {
      if (d.kind === "door" && [...(d.accepts ?? []), ...(d.returns ?? [])].some((s) => baseObjectSrn(s) === node.id)) {
        participants.add(d.owner);
      }
    }
    if (participants.size === 0) participants.add(node.owner);
    for (const svc of participants) {
      const reads = readsByService.get(svc) ?? new Set<string>();
      for (const paramSrn of node.derived_from) {
        if (!reads.has(paramSrn)) {
          const decl = node.declarations[0];
          findings.push({
            gate: "G-Coherence",
            slug: "derived-param-missing",
            tier: "error",
            file: decl?.path ?? "<graph>",
            line: decl?.line ?? 1,
            symbol: `${svc}:${node.name}`,
            message: `Service '${svc}' participates in derived object '${node.id}' without reading '${paramSrn}'`,
            fix: `Declare a reads edge from '${svc}' to '${paramSrn}'`,
          });
        }
      }
    }
  }
}
