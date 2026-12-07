/**
 * Delta-invariant target-vs-rendered gate (`gateDiff`) and `measurementOf`.
 * Ensures scope and unmeasured-leg filters apply only to unchanged background
 * and never suppress intended changes or unstated live output. Pure (zero I/O).
 */

import { z } from "zod";
import { compareCodepoints, PragmaCliError, sanitizeDisplay } from "../../contracts/errors";
import type { Edge, GraphIngest, Node } from "../../contracts/graph-schema";
import { kindFromSrn } from "../../contracts/srn";
import {
  comparableFields,
  diffFamily,
  diffFields,
  EDGE_DEFAULTS,
  NODE_DEFAULTS,
  type GateReport,
  type GraphDiffBody,
  type UnmeasuredLeg,
} from "./target-diff";
import { indexById } from "./target-parse";

const GATE_EDGE_TYPES: ReadonlySet<string> = new Set(["calls", "provides", "consumes"]);
const DECLARATIONS_ONLY: ReadonlySet<string> = new Set(["declarations"]);

const MeasurementSchema = z.object({
  unmeasured: z.array(
    z.object({
      leg: z.string().min(1),
      reason: z.string().min(1),
      match: z.record(z.string()).refine((m) => Object.keys(m).length > 0, "match must name at least one edge field"),
    }),
  ),
});

export function measurementOf(raw: unknown): UnmeasuredLeg[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const measurement = (raw as Record<string, unknown>).measurement;
  if (measurement === undefined) return [];
  const r = MeasurementSchema.safeParse(measurement);
  if (!r.success) {
    throw new PragmaCliError({
      slug: "graph-target-invalid",
      what: `rendered graph measurement block is malformed: ${r.error.issues[0]?.message ?? "invalid"}`,
    });
  }
  return r.data.unmeasured;
}

export interface RenderedInput {
  graph: GraphIngest;
  file?: string;
  unmeasured?: readonly UnmeasuredLeg[];
}

export interface GateOptions {
  kinds?: readonly string[];
  baseline?: GraphIngest;
  scoped?: boolean;
}

const selects = (edge: Edge, match: Record<string, string>) =>
  Object.entries(match).every(([k, v]) => Object.hasOwn(edge, k) && (edge as Record<string, unknown>)[k] === v);

export function gateDiff(
  target: GraphIngest,
  rendered: readonly RenderedInput[],
  opts: GateOptions = {},
): { body: GraphDiffBody; failed: boolean } {
  const kinds = opts.kinds === undefined ? null : new Set(opts.kinds);
  const renderedNodes = new Map<string, { rec: Node; file: string }>();
  const renderedEdges = new Map<string, { rec: Edge; file: string }>();
  const legs: UnmeasuredLeg[] = [];
  const owned = new Set<string>();

  rendered.forEach((r, i) => {
    const file = r.file ?? `rendered-${i + 1}`;
    for (const n of r.graph.nodes) {
      const prior = renderedNodes.get(n.id);
      if (prior && diffFields(comparableFields(prior.rec, NODE_DEFAULTS), comparableFields(n, NODE_DEFAULTS), DECLARATIONS_ONLY).length > 0) {
        throw new PragmaCliError({
          slug: "graph-gate-render-conflict",
          what: `node ${sanitizeDisplay(n.id)} rendered differently in ${sanitizeDisplay(prior.file)} and ${sanitizeDisplay(file)}`,
        });
      }
      if (!prior) renderedNodes.set(n.id, { rec: n, file });
      if (n.kind === "service" && (n.declarations ?? []).length > 0) owned.add(n.id);
    }
    for (const e of r.graph.edges) {
      const prior = renderedEdges.get(e.id);
      if (prior && diffFields(comparableFields(prior.rec, EDGE_DEFAULTS), comparableFields(e, EDGE_DEFAULTS)).length > 0) {
        throw new PragmaCliError({
          slug: "graph-gate-render-conflict",
          what: `edge ${sanitizeDisplay(e.id)} rendered differently in ${sanitizeDisplay(prior.file)} and ${sanitizeDisplay(file)}`,
        });
      }
      if (!prior) renderedEdges.set(e.id, { rec: e, file });
      owned.add(e.from);
    }
    legs.push(...(r.unmeasured ?? []));
  });

  const targetNodes = indexById(target.nodes, "node");
  const kindOf = (srn: string) => targetNodes.get(srn)?.kind ?? renderedNodes.get(srn)?.rec.kind ?? kindFromSrn(srn);
  const typeAndKind = (e: Edge) => {
    if (!GATE_EDGE_TYPES.has(e.type)) return false;
    if (kinds === null) return true;
    const from = kindOf(e.from);
    const to = kindOf(e.to);
    return from !== null && to !== null && kinds.has(from) && kinds.has(to);
  };

  const baselineNodes = new Set((opts.baseline?.nodes ?? []).map((n) => n.id));
  const retained = [...baselineNodes].filter((id) => !targetNodes.has(id) && owned.has(id)).sort(compareCodepoints);
  const isNew = (id: string) => !targetNodes.has(id) && !baselineNodes.has(id);
  const inScope = (e: Edge) => typeAndKind(e) && owned.has(e.from) && (!isNew(e.from) || opts.scoped !== true);

  const intended = (() => {
    if (!opts.baseline) return target.edges;
    const before = indexById(opts.baseline.edges, "edge");
    const kept = new Set(target.edges.map((e) => e.id));
    const addedOrChanged = target.edges.filter((e) => {
      const prev = before.get(e.id);
      return !prev || diffFields(comparableFields(prev, EDGE_DEFAULTS), comparableFields(e, EDGE_DEFAULTS)).length > 0;
    });
    return [...addedOrChanged, ...opts.baseline.edges.filter((e) => !kept.has(e.id))];
  })();

  const unowned = intended.filter((e) => !owned.has(e.from)).map((e) => e.id).sort(compareCodepoints);
  const measurable = intended.filter((e) => owned.has(e.from));
  const intendedIds = new Set(measurable.map((e) => e.id));
  const compared = (e: Edge) => inScope(e) || intendedIds.has(e.id);

  const left = target.edges.filter(compared);
  const right = [...renderedEdges.values()].map((x) => x.rec).filter(compared);

  const slots = new Map<string, { leg: string; reason: string; edges: Set<string> }>();
  const excluded = new Set<string>();
  for (const l of legs) {
    const key = `${l.leg}\x00${l.reason}`;
    const slot = slots.get(key) ?? { leg: l.leg, reason: l.reason, edges: new Set<string>() };
    slots.set(key, slot);
    for (const e of [...left, ...measurable]) {
      if (!selects(e, l.match)) continue;
      slot.edges.add(e.id);
      excluded.add(e.id);
    }
  }

  const unmeasuredIntended = [...excluded].filter((id) => intendedIds.has(id)).sort(compareCodepoints);
  const unmeasured = [...slots.values()]
    .map((s) => ({
      leg: s.leg,
      reason: s.reason,
      edges: [...s.edges].filter((id) => !intendedIds.has(id)).sort(compareCodepoints),
    }))
    .sort((a, b) => compareCodepoints(a.leg, b.leg) || compareCodepoints(a.reason, b.reason));

  const edges = diffFamily(
    left.filter((e) => !excluded.has(e.id)),
    right.filter((e) => !excluded.has(e.id)),
    "edge",
    EDGE_DEFAULTS,
    (l) => ((l.declarations ?? []).length === 0 ? DECLARATIONS_ONLY : undefined),
  );

  const services = [...owned].filter((id) => (renderedNodes.get(id)?.rec.kind ?? kindFromSrn(id)) === "service");
  const gate: GateReport = {
    estate_services: services.sort(compareCodepoints),
    estate_nodes_count: owned.size,
    missing: edges.removed.length,
    extra: edges.added.length,
    changed: edges.changed.length,
    unowned,
    unmeasured_intended: unmeasuredIntended,
    retained,
    unmeasured,
  };
  const failed =
    gate.missing > 0 ||
    gate.extra > 0 ||
    gate.changed > 0 ||
    gate.unowned.length > 0 ||
    gate.unmeasured_intended.length > 0 ||
    gate.retained.length > 0;
  return {
    body: { status: failed ? "differs" : "same", nodes: { added: [], removed: [], changed: [] }, edges, gate },
    failed,
  };
}
