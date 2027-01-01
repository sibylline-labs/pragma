/**
 * Verifier 5: G-Posture & Structural Graph Diff (`diffV1Graphs`).
 * Detects trust regressions, state widening (partial order + minted->entry),
 * removed guards, new unanchored paths, and advisory exposure widening. Zero I/O.
 */

import { compareCodepoints } from "../../contracts/errors";
import {
  formatAnchorFormula,
  isTrustAnchorWeakened,
  stripSrnVersion,
  type GraphV1,
  type TrustAnchorExpr,
  type V1Edge,
  type V1Finding,
  type V1Node,
  type V1ReadEdge,
  type V1Transition,
} from "../../contracts/index";
import { anyOfAnchors, checkStateWidening, diffFields, type EntityChange, type FieldDelta } from "./posture-helpers";
import { findUnanchoredExternalPaths } from "./trust";

export type { EntityChange, FieldDelta } from "./posture-helpers";

export interface GraphV1Diff {
  readonly status: "same" | "differs";
  readonly baseSource: string;
  readonly headSource: string;
  readonly nodes: {
    readonly added: readonly V1Node[];
    readonly removed: readonly V1Node[];
    readonly changed: readonly EntityChange<V1Node>[];
  };
  readonly edges: {
    readonly added: readonly V1Edge[];
    readonly removed: readonly V1Edge[];
    readonly changed: readonly EntityChange<V1Edge>[];
  };
  readonly doors: {
    readonly added: readonly V1Node[];
    readonly removed: readonly V1Node[];
    readonly changed: readonly EntityChange<V1Node>[];
  };
  readonly trustChanges: readonly {
    readonly edgeId: string;
    readonly before: TrustAnchorExpr | null;
    readonly after: TrustAnchorExpr | null;
  }[];
  readonly findings: readonly V1Finding[];
}

const EXPOSURE_RANK: Readonly<Record<string, number>> = { binding: 0, cron: 0, queue: 1, webhook: 2, public: 3 };
const readTargetSet = (graph: GraphV1): Set<string> =>
  new Set(graph.edges.filter((e): e is V1ReadEdge => e.type === "reads").map((e) => e.to));

export function diffV1Graphs(
  base: GraphV1,
  head: GraphV1,
  headParseFindings: readonly V1Finding[] = [],
): GraphV1Diff {
  const baseNodes = new Map(base.nodes.map((n) => [n.id, n]));
  const headNodes = new Map(head.nodes.map((n) => [n.id, n]));
  const baseEdges = new Map(base.edges.map((e) => [e.id, e]));
  const headEdges = new Map(head.edges.map((e) => [e.id, e]));

  const nodesAdded: V1Node[] = [];
  const nodesRemoved: V1Node[] = [];
  const nodesChanged: EntityChange<V1Node>[] = [];

  for (const [id, hn] of headNodes) {
    const bn = baseNodes.get(id);
    if (!bn) { nodesAdded.push(hn); continue; }
    const fields = diffFields(bn as unknown as Record<string, unknown>, hn as unknown as Record<string, unknown>, [
      "exposure", "via", "accepts", "returns", "envelope", "guards", "open", "impact_floor", "mints", "states", "order", "alias", "derived_from", "refusals",
    ]);
    if (fields.length > 0) nodesChanged.push({ id, before: bn, after: hn, fields });
  }
  for (const [id, bn] of baseNodes) if (!headNodes.has(id)) nodesRemoved.push(bn);

  const edgesAdded: V1Edge[] = [];
  const edgesRemoved: V1Edge[] = [];
  const edgesChanged: EntityChange<V1Edge>[] = [];
  const trustChanges: { edgeId: string; before: TrustAnchorExpr | null; after: TrustAnchorExpr | null }[] = [];

  for (const [id, he] of headEdges) {
    const be = baseEdges.get(id);
    if (!be) {
      edgesAdded.push(he);
      if (he.type === "calls" && he.trust_anchors !== null) trustChanges.push({ edgeId: id, before: null, after: he.trust_anchors });
      continue;
    }
    const fields = diffFields(be as unknown as Record<string, unknown>, he as unknown as Record<string, unknown>, [
      "via", "in", "out", "envelope", "guards", "open", "pin", "trust_anchors", "required",
    ]);
    if (fields.length > 0) edgesChanged.push({ id, before: be, after: he, fields });
    if (be.type === "calls" && he.type === "calls" && JSON.stringify(be.trust_anchors) !== JSON.stringify(he.trust_anchors)) {
      trustChanges.push({ edgeId: id, before: be.trust_anchors, after: he.trust_anchors });
    }
  }
  for (const [id, be] of baseEdges) {
    if (!headEdges.has(id)) {
      edgesRemoved.push(be);
      if (be.type === "calls" && be.trust_anchors !== null) trustChanges.push({ edgeId: id, before: be.trust_anchors, after: null });
    }
  }

  const findings: V1Finding[] = [...headParseFindings.filter((f) => f.gate === "G-Posture")];
  const baseReads = readTargetSet(base);
  const headReads = readTargetSet(head);

  for (const [id, he] of headEdges) {
    const be = baseEdges.get(id);
    if (!be || be.type !== "calls" || he.type !== "calls") continue;
    const chk = isTrustAnchorWeakened(be.trust_anchors, he.trust_anchors, baseReads, headReads);
    if (chk.weakened) {
      const decl = he.declarations[0];
      findings.push({
        gate: "G-Posture", slug: "posture-trust-lost", tier: "error",
        file: decl?.path ?? "<diff>", line: decl?.line ?? 1, symbol: id,
        message: `Edge '${id}' lost trust posture (${formatAnchorFormula(be.trust_anchors)} -> ${formatAnchorFormula(he.trust_anchors)}): ${chk.reason}`,
        fix: "Restore the mandatory trust anchors on this boundary path",
      });
    }
  }
  const baseTrByState = new Map<string, V1Transition[]>();
  for (const t of base.transitions) {
    const state = stripSrnVersion(t.to);
    baseTrByState.set(state, [...(baseTrByState.get(state) ?? []), t]);
  }
  for (const ht of head.transitions) {
    const sameState = baseTrByState.get(stripSrnVersion(ht.to));
    if (!sameState) continue;
    const named = sameState.filter((t) => t.name === ht.name);
    const before = anyOfAnchors(named.length > 0 ? named : sameState);
    const chk = isTrustAnchorWeakened(before, ht.anchor, baseReads, headReads);
    if (chk.weakened) {
      const decl = ht.declarations[0];
      findings.push({
        gate: "G-Posture", slug: "posture-trust-lost", tier: "error",
        file: decl?.path ?? "<diff>", line: decl?.line ?? 1, symbol: ht.name,
        message: `Transition '${ht.name}' (${ht.to}) weakened anchor (${formatAnchorFormula(before)} -> ${formatAnchorFormula(ht.anchor)}): ${chk.reason}`,
        fix: "Restore the prior mandatory anchor requirements on this transition",
      });
    }
  }

  for (const [id, hn] of headNodes) {
    if (hn.kind !== "door") continue;
    const bn = baseNodes.get(id);
    const decl = hn.declarations[0];
    const file = decl?.path ?? "<diff>";
    const line = decl?.line ?? 1;
    if (bn) {
      checkStateWidening(id, "Door", bn.accepts ?? [], hn.accepts ?? [], baseNodes, headNodes, file, line, findings);
      const headGuards = new Set(hn.guards ?? []);
      for (const g of bn.guards ?? []) {
        if (!headGuards.has(g)) {
          findings.push({
            gate: "G-Posture", slug: "posture-guard-removed", tier: "error", file, line, symbol: id,
            message: `Door '${id}' removed guard '${g}'`, fix: `Restore guard '${g}' on '${id}'`,
          });
        }
      }
      const bRank = EXPOSURE_RANK[bn.exposure ?? "binding"] ?? 0;
      const hRank = EXPOSURE_RANK[hn.exposure ?? "binding"] ?? 0;
      if (hRank > bRank || (!bn.open && hn.open)) {
        findings.push({
          gate: "G-Posture", slug: "posture-exposure-widened", tier: "warn", file, line, symbol: id,
          message: !bn.open && hn.open
            ? `Door '${id}' changed from guarded/authenticated to open ('${hn.open.because}')`
            : `Door '${id}' widened exposure from '${bn.exposure ?? "binding"}' to '${hn.exposure}'`,
          fix: "Verify widened exposure is intentional (advisory diff signal, non-blocking)",
        });
      }
    } else if (hn.exposure === "public" || hn.exposure === "webhook") {
      findings.push({
        gate: "G-Posture", slug: "posture-exposure-widened", tier: "warn", file, line, symbol: id,
        message: `New external door '${id}' added with exposure='${hn.exposure}'`,
        fix: "Confirm external exposure is intended (advisory diff signal, non-blocking)",
      });
    }
  }

  for (const [id, he] of headEdges) {
    const be = baseEdges.get(id);
    if (!be || be.type !== "calls" || he.type !== "calls") continue;
    const decl = he.declarations[0];
    const file = decl?.path ?? "<diff>";
    const line = decl?.line ?? 1;
    checkStateWidening(id, "Edge", be.in, he.in, baseNodes, headNodes, file, line, findings);
    const headGuards = new Set(he.guards ?? []);
    for (const g of be.guards ?? []) {
      if (!headGuards.has(g)) {
        findings.push({
          gate: "G-Posture", slug: "posture-guard-removed", tier: "error", file, line, symbol: id,
          message: `Edge '${id}' removed guard '${g}'`, fix: `Restore guard '${g}' on '${id}'`,
        });
      }
    }
  }

  const baseUnanchored = new Set(findUnanchoredExternalPaths(base).map((r) => `${r.entryDoor}=>${r.edge.id}`));
  for (const hit of findUnanchoredExternalPaths(head)) {
    const key = `${hit.entryDoor}=>${hit.edge.id}`;
    if (baseUnanchored.has(key)) continue;
    const decl = hit.edge.declarations[0];
    findings.push({
      gate: "G-Posture", slug: "posture-new-unanchored-path", tier: "error",
      file: decl?.path ?? "<diff>", line: decl?.line ?? 1, symbol: hit.edge.id,
      message: `New unanchored path from external door '${hit.entryDoor}' to '${hit.edge.to}' via '${hit.edge.id}'`,
      fix: "Require a minted object state from an anchored verifier before reaching this internal target",
    });
  }

  findings.sort((a, b) => compareCodepoints(a.slug, b.slug) || compareCodepoints(a.symbol, b.symbol));
  const status =
    nodesAdded.length + nodesRemoved.length + nodesChanged.length +
    edgesAdded.length + edgesRemoved.length + edgesChanged.length === 0
      ? "same"
      : "differs";

  return {
    status,
    baseSource: base.source,
    headSource: head.source,
    nodes: { added: nodesAdded, removed: nodesRemoved, changed: nodesChanged },
    edges: { added: edgesAdded, removed: edgesRemoved, changed: edgesChanged },
    doors: {
      added: nodesAdded.filter((n) => n.kind === "door"),
      removed: nodesRemoved.filter((n) => n.kind === "door"),
      changed: nodesChanged.filter((c) => c.after.kind === "door"),
    },
    trustChanges,
    findings,
  };
}
