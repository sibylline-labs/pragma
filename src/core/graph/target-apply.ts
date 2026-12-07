/**
 * Applies a validated `GraphTargetDelta` to a baseline `GraphIngest` with
 * deterministic refusal ordering: conflict, unknown-id, invalid patch,
 * orphan-edge, dangling-endpoint. Pure (zero I/O).
 */

import type { z } from "zod";
import { compareCodepoints, sanitizeDisplay } from "../../contracts/errors";
import { Edge, GraphIngest, Node, SCHEMA_VERSION } from "../../contracts/graph-schema";
import {
  formatListed,
  formatZodIssues,
  indexById,
  refuseTarget,
  type GraphTargetDelta,
  type RecordChange,
} from "./target-parse";

const byId = (a: { id: string }, b: { id: string }) => compareCodepoints(a.id, b.id);

function patchRecords<T extends { id: string }>(
  existing: ReadonlyMap<string, T>,
  changes: readonly RecordChange[],
  schema: z.ZodTypeAny,
  where: string,
  problems: string[],
): Map<string, T> {
  const patched = new Map<string, T>();
  for (const c of changes) {
    const next: Record<string, unknown> = { ...(existing.get(c.id) as object) };
    for (const f of c.unset) delete next[f];
    for (const [f, v] of Object.entries(c.set)) next[f] = v;
    const r = schema.safeParse(next);
    if (r.success) patched.set(c.id, r.data as T);
    else problems.push(...formatZodIssues(r.error).map((m) => `${where} ${sanitizeDisplay(c.id)}: ${m}`));
  }
  return patched;
}

export function applyDelta(baseline: GraphIngest, delta: GraphTargetDelta): GraphIngest {
  const nodes = indexById(baseline.nodes, "node");
  const edges = indexById(baseline.edges, "edge");

  const conflicts: string[] = [];
  for (const [what, adds, existing] of [
    ["node", delta.nodes.add, nodes],
    ["edge", delta.edges.add, edges],
  ] as const) {
    const seen = new Set<string>();
    for (const a of adds) {
      if (existing.has(a.id) || seen.has(a.id)) conflicts.push(`${what} ${sanitizeDisplay(a.id)}`);
      seen.add(a.id);
    }
  }
  if (conflicts.length > 0) {
    refuseTarget("graph-target-conflict", `${conflicts[0]} already exists`, formatListed(conflicts));
  }

  const unknown: string[] = [];
  const need = (what: string, op: string, ids: readonly string[], map: ReadonlyMap<string, unknown>) => {
    for (const id of ids) if (!map.has(id)) unknown.push(`${what}s.${op} ${sanitizeDisplay(id)}`);
  };
  need("node", "remove", delta.nodes.remove, nodes);
  need("node", "change", delta.nodes.change.map((c) => c.id), nodes);
  need("edge", "remove", delta.edges.remove, edges);
  need("edge", "change", delta.edges.change.map((c) => c.id), edges);
  if (unknown.length > 0) {
    refuseTarget("graph-target-unknown-id", `${unknown[0]} is not in baseline`, formatListed(unknown));
  }

  const patchProblems: string[] = [];
  const patchedNodes = patchRecords(nodes, delta.nodes.change, Node, "nodes.change", patchProblems);
  const patchedEdges = patchRecords(edges, delta.edges.change, Edge, "edges.change", patchProblems);
  if (patchProblems.length > 0) {
    refuseTarget("graph-target-invalid", `change leaves invalid record: ${patchProblems[0]}`, formatListed(patchProblems));
  }

  const removedNodes = new Set(delta.nodes.remove);
  const removedEdges = new Set(delta.edges.remove);
  const orphans = [...edges.values()].filter(
    (e) => !removedEdges.has(e.id) && (removedNodes.has(e.from) || removedNodes.has(e.to)),
  );
  if (orphans.length > 0) {
    refuseTarget(
      "graph-target-orphan-edge",
      `removing node(s) leaves ${orphans.length} orphan edge(s)`,
      formatListed(orphans.map((e) => sanitizeDisplay(e.id))),
    );
  }

  const outNodes = [...nodes.values()]
    .filter((n) => !removedNodes.has(n.id))
    .map((n) => patchedNodes.get(n.id) ?? n)
    .concat(delta.nodes.add);
  const outEdges = [...edges.values()]
    .filter((e) => !removedEdges.has(e.id))
    .map((e) => patchedEdges.get(e.id) ?? e)
    .concat(delta.edges.add);
  const outIds = new Set(outNodes.map((n) => n.id));
  const dangling = outEdges.flatMap((e) =>
    [e.from, e.to]
      .filter((x) => !outIds.has(x))
      .map((x) => `edge ${sanitizeDisplay(e.id)} ends at ${sanitizeDisplay(x)}`),
  );
  if (dangling.length > 0) {
    refuseTarget("graph-target-dangling-endpoint", `${dangling[0]} is not a node in target`, formatListed(dangling));
  }

  const out = GraphIngest.safeParse({
    ...baseline,
    schema_version: SCHEMA_VERSION,
    nodes: outNodes.sort(byId),
    edges: outEdges.sort(byId),
  });
  if (!out.success) {
    refuseTarget("graph-target-invalid", `applied graph failed validation: ${formatZodIssues(out.error)[0]}`);
  }
  return out.data;
}
