/**
 * Deterministic Pragma mapper from `pragma diff` architecture and target-gate
 * diffs into `linear:extension` v1 `riskScore` blocks. Pure (zero I/O).
 */

import type { Edge, Node } from "../../contracts/graph-schema";
import { kindFromSrn } from "../../contracts/srn";
import type { GraphDiffBody, RecordDiff } from "../graph/target-diff";
import {
  clampRiskList,
  formatRiskScoreExtension,
  LINEAR_RISK_MAX_EXPLANATION,
  LINEAR_RISK_MAX_EXPLANATIONS,
  type LinearRiskArea,
  type LinearRiskLevel,
  type LinearRiskScorePlugin,
} from "./render";
import {
  makeRiskArea,
  maxRiskLevel,
  optionalShaField,
  sortAndCapRiskAreas,
  type RiskScoreCommitOptions,
} from "./risk-score";

export interface DiffRiskScoreOptions extends RiskScoreCommitOptions {
  readonly contextGraph?: { readonly nodes: readonly Node[] };
}

const ENTRYPOINT_SECURITY_FIELDS: ReadonlySet<string> = new Set([
  "auth",
  "exposure",
  "principals",
  "impact_floor",
  "security_relevant",
]);

function isResourceId(id: string, lookup: ReadonlyMap<string, Node>): boolean {
  return (lookup.get(id)?.kind ?? kindFromSrn(id)) === "resource";
}

function isServiceOrEventId(id: string, lookup: ReadonlyMap<string, Node>): boolean {
  const kind = lookup.get(id)?.kind ?? kindFromSrn(id);
  return kind === "service" || kind === "event";
}

function isHighGovernanceNode(node: Node | undefined): boolean {
  if (!node) return false;
  return (
    node.key_type === "secret" ||
    node.security_relevant === true ||
    node.impact_floor === "U2" ||
    node.impact_floor === "U3"
  );
}

function isHighGovernanceNodeChange(change: RecordDiff, lookup: ReadonlyMap<string, Node>): boolean {
  if (isHighGovernanceNode(lookup.get(change.id))) return true;
  return change.fields.some(
    (f) => f.field === "key_type" || f.field === "security_relevant" || f.field === "impact_floor",
  );
}

function isHighGovernanceEdge(edge: Edge): boolean {
  return (edge.acts ?? []).some((act) => act.fail === "open");
}

function isHighGovernanceEdgeChange(change: RecordDiff): boolean {
  return change.fields.some((f) => (f.field === "gated_by" && f.state === "unstated") || f.field === "acts");
}

/** Map a `pragma diff` `GraphDiffBody` into a validated `LinearRiskScorePlugin` object. */
export function graphDiffToRiskScore(
  diff: GraphDiffBody,
  options: DiffRiskScoreOptions = {},
): LinearRiskScorePlugin {
  const lookup = new Map<string, Node>();
  for (const n of options.contextGraph?.nodes ?? []) lookup.set(n.id, n);
  for (const n of diff.nodes.removed) lookup.set(n.id, n);
  for (const n of diff.nodes.added) lookup.set(n.id, n);

  const rawAreas: LinearRiskArea[] = [];
  const highlights: string[] = [];

  if (diff.gate !== null) {
    const g = diff.gate;
    const gateFailed =
      g.missing > 0 ||
      g.extra > 0 ||
      g.changed > 0 ||
      g.unowned.length > 0 ||
      g.unmeasured_intended.length > 0 ||
      g.retained.length > 0;
    if (gateFailed) {
      const parts = [
        `missing=${g.missing}`,
        `extra=${g.extra}`,
        `changed=${g.changed}`,
        ...(g.unowned.length > 0 ? [`unowned=${g.unowned.length}`] : []),
        ...(g.unmeasured_intended.length > 0 ? [`unmeasured_intended=${g.unmeasured_intended.length}`] : []),
        ...(g.retained.length > 0 ? [`retained=${g.retained.length}`] : []),
      ];
      const msg = `Rendered graph diverges from target delta (${parts.join(", ")}).`;
      rawAreas.push(makeRiskArea("Target Delta", 4, msg));
      highlights.push(msg);
    } else if (g.unmeasured.length > 0) {
      const legs = g.unmeasured.map((u) => `${u.leg} (${u.reason})`).join(", ");
      const msg = `Target gate passed with unmeasured leg(s): ${legs}.`;
      rawAreas.push(makeRiskArea("Target Delta", 2, msg));
      highlights.push(msg);
    } else {
      rawAreas.push(
        makeRiskArea("Target Delta", 1, `Rendered graph matches target across ${g.estate_services.length} service(s).`),
      );
    }
  }

  const epAdded = diff.nodes.added.filter((n) => n.kind === "entrypoint");
  const epRemoved = diff.nodes.removed.filter((n) => n.kind === "entrypoint");
  const epChanged = diff.nodes.changed.filter((c) => (lookup.get(c.id)?.kind ?? kindFromSrn(c.id)) === "entrypoint");
  if (epAdded.length > 0 || epRemoved.length > 0 || epChanged.length > 0) {
    const authTouched = epChanged.some((c) => c.fields.some((f) => ENTRYPOINT_SECURITY_FIELDS.has(f.field)));
    const lvl: LinearRiskLevel = epAdded.length > 0 || authTouched ? 3 : 2;
    const names = [...epAdded.map((n) => `+${n.id}`), ...epChanged.map((c) => `~${c.id}`), ...epRemoved.map((n) => `-${n.id}`)];
    const msg = `Entrypoint delta (+${epAdded.length} / -${epRemoved.length} / ~${epChanged.length}): ${names.slice(0, 3).join(", ")}.`;
    rawAreas.push(makeRiskArea("External Entrypoints", lvl, msg));
    highlights.push(msg);
  }

  const resAdded = diff.nodes.added.filter((n) => n.kind === "resource");
  const resRemoved = diff.nodes.removed.filter((n) => n.kind === "resource");
  const resChanged = diff.nodes.changed.filter((c) => isResourceId(c.id, lookup));
  const vEdgeAdded = diff.edges.added.filter((e) => isResourceId(e.to, lookup) || isResourceId(e.from, lookup));
  const vEdgeRemoved = diff.edges.removed.filter((e) => isResourceId(e.to, lookup) || isResourceId(e.from, lookup));
  const vEdgeIds = new Set([...vEdgeAdded, ...vEdgeRemoved].map((e) => e.id));
  const vEdgeChanged = diff.edges.changed.filter((c) => c.id.includes("srn:resource:"));
  if (
    resAdded.length + resRemoved.length + resChanged.length + vEdgeAdded.length + vEdgeRemoved.length + vEdgeChanged.length >
    0
  ) {
    const lvl: LinearRiskLevel = resAdded.length > 0 || vEdgeAdded.length > 0 ? 3 : 2;
    const sample =
      vEdgeAdded[0]?.to ?? resAdded[0]?.id ?? vEdgeRemoved[0]?.to ?? resRemoved[0]?.id ?? resChanged[0]?.id ?? "resource";
    const msg = `Vendor seams: nodes +${resAdded.length}/-${resRemoved.length}/~${resChanged.length}, edges +${vEdgeAdded.length}/-${vEdgeRemoved.length}/~${vEdgeChanged.length} (${sample}).`;
    rawAreas.push(makeRiskArea("Vendor Seams", lvl, msg));
    highlights.push(msg);
  }

  const govNodes = [
    ...diff.nodes.added.filter((n) => n.kind !== "entrypoint" && isHighGovernanceNode(n)).map((n) => `+${n.id}`),
    ...diff.nodes.removed.filter((n) => n.kind !== "entrypoint" && isHighGovernanceNode(n)).map((n) => `-${n.id}`),
    ...diff.nodes.changed
      .filter((c) => (lookup.get(c.id)?.kind ?? kindFromSrn(c.id)) !== "entrypoint" && isHighGovernanceNodeChange(c, lookup))
      .map((c) => `~${c.id}`),
  ];
  const govEdges = [
    ...diff.edges.added.filter(isHighGovernanceEdge).map((e) => `+${e.id}`),
    ...diff.edges.changed.filter(isHighGovernanceEdgeChange).map((c) => `~${c.id}`),
  ];
  if (govNodes.length > 0 || govEdges.length > 0) {
    const sample = [...govNodes, ...govEdges].slice(0, 3).join(", ");
    const msg = `Secrets or governance controls changed (${govNodes.length + govEdges.length}): ${sample}.`;
    rawAreas.push(makeRiskArea("Secrets & Governance", 3, msg));
    highlights.push(msg);
  }

  const topoNodes =
    diff.nodes.added.filter((n) => n.kind === "service" || n.kind === "event").length +
    diff.nodes.removed.filter((n) => n.kind === "service" || n.kind === "event").length +
    diff.nodes.changed.filter((c) => isServiceOrEventId(c.id, lookup)).length;
  const topoEdges =
    diff.edges.added.filter((e) => !vEdgeIds.has(e.id)).length +
    diff.edges.removed.filter((e) => !vEdgeIds.has(e.id)).length +
    diff.edges.changed.filter((c) => !c.id.includes("srn:resource:")).length;
  if (topoNodes > 0 || topoEdges > 0) {
    const msg = `Service/event topology changed (${topoNodes} node delta(s), ${topoEdges} edge delta(s)).`;
    rawAreas.push(makeRiskArea("Service & Event Topology", 2, msg));
    highlights.push(msg);
  }

  const isAuxKind = (k: string | null | undefined) =>
    k !== undefined && k !== null && k !== "service" && k !== "event" && k !== "resource" && k !== "entrypoint";
  const auxCount =
    diff.nodes.added.filter((n) => isAuxKind(n.kind)).length +
    diff.nodes.removed.filter((n) => isAuxKind(n.kind)).length +
    diff.nodes.changed.filter((c) => isAuxKind(lookup.get(c.id)?.kind ?? kindFromSrn(c.id))).length;
  if (auxCount > 0) {
    const msg = `Config keys, flags, or contracts changed (${auxCount} item(s)).`;
    rawAreas.push(makeRiskArea("Config & Contracts", 2, msg));
    highlights.push(msg);
  }

  if (rawAreas.length === 0) {
    return {
      plugin: "riskScore",
      ...optionalShaField(options.sha),
      level: 1,
      ...(options.override !== undefined ? { override: options.override } : {}),
      explanations: ["Architecture diff is clean (0 node or edge changes)."],
      areas: [makeRiskArea("Target Delta", 1, "No architecture node or edge changes detected.")],
    };
  }

  const areas = sortAndCapRiskAreas(rawAreas);
  const level = maxRiskLevel(areas.map((a) => a.level));
  const summary = `Architecture diff (${diff.status}): nodes +${diff.nodes.added.length}/-${diff.nodes.removed.length}/~${diff.nodes.changed.length}, edges +${diff.edges.added.length}/-${diff.edges.removed.length}/~${diff.edges.changed.length}.`;
  const explanations = clampRiskList(
    [summary, ...highlights],
    LINEAR_RISK_MAX_EXPLANATIONS,
    LINEAR_RISK_MAX_EXPLANATION,
    "more area(s)",
  );

  return {
    plugin: "riskScore",
    ...optionalShaField(options.sha),
    level,
    ...(options.override !== undefined ? { override: options.override } : {}),
    explanations,
    areas,
  };
}

/** Render `pragma diff` output directly as a `<!-- linear:extension {...} -->` HTML comment. */
export function formatDiffLinearExtension(diff: GraphDiffBody, options: DiffRiskScoreOptions = {}): string {
  const plugin = graphDiffToRiskScore(diff, options);
  return formatRiskScoreExtension({ ...plugin, ...(options.visible !== undefined ? { visible: options.visible } : {}) });
}
