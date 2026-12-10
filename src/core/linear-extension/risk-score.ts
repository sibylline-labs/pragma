/**
 * Deterministic Pragma mapper from `pragma check` boundary results into
 * `linear:extension` v1 `riskScore` blocks, plus shared area-ranking helpers.
 * Pure (zero I/O).
 */

import type { BoundaryRule } from "../../contracts/errors";
import { formatBoundaryFinding, type BoundarySourceResult } from "../policy/format";
import {
  clampRiskList,
  clampRiskText,
  formatRiskScoreExtension,
  LINEAR_RISK_MAX_AREAS,
  LINEAR_RISK_MAX_AREA_NAME,
  LINEAR_RISK_MAX_EXPLANATION,
  LINEAR_RISK_MAX_EXPLANATIONS,
  type LinearRiskArea,
  type LinearRiskLevel,
  type LinearRiskScorePlugin,
} from "./render";

export type CheckRiskAreaName =
  | "Pragma Boundaries"
  | "Vendor Seams"
  | "Config & Event Boundaries"
  | "Entrypoint Posture"
  | "Target Delta";

const CHECK_AREA_ORDER: readonly CheckRiskAreaName[] = [
  "Pragma Boundaries",
  "Vendor Seams",
  "Config & Event Boundaries",
  "Entrypoint Posture",
  "Target Delta",
];

/** Compile-time exhaustive partition of every `BoundaryRule` slug. */
export const BOUNDARY_RULE_RISK: Record<
  BoundaryRule,
  { readonly area: CheckRiskAreaName; readonly level: LinearRiskLevel }
> = {
  "forbidden-import": { area: "Pragma Boundaries", level: 4 },
  "isolated-call": { area: "Pragma Boundaries", level: 4 },
  "unknown-service": { area: "Pragma Boundaries", level: 4 },
  "planned-present": { area: "Pragma Boundaries", level: 2 },
  "stale-allow": { area: "Pragma Boundaries", level: 2 },
  "vendor-edge": { area: "Vendor Seams", level: 4 },
  "edge-key": { area: "Config & Event Boundaries", level: 4 },
  "event-edge": { area: "Config & Event Boundaries", level: 4 },
  "auth-weakened": { area: "Entrypoint Posture", level: 4 },
  "principal-widened": { area: "Entrypoint Posture", level: 4 },
  "delegated-dangling": { area: "Entrypoint Posture", level: 4 },
  "exposure-widened": { area: "Entrypoint Posture", level: 3 },
  "delta-unapplied": { area: "Target Delta", level: 4 },
  "delta-unchecked": { area: "Target Delta", level: 3 },
};

export interface RiskScoreCommitOptions {
  readonly sha?: string | null;
  readonly override?: boolean;
  readonly visible?: boolean;
}

export function maxRiskLevel(levels: readonly LinearRiskLevel[], fallback: LinearRiskLevel = 1): LinearRiskLevel {
  let hi = fallback;
  for (const lvl of levels) {
    if (lvl > hi) hi = lvl;
  }
  return hi;
}

export function makeRiskArea(name: string, level: LinearRiskLevel, explanation: string): LinearRiskArea {
  return {
    name: clampRiskText(name, LINEAR_RISK_MAX_AREA_NAME),
    level,
    explanation: clampRiskText(explanation, LINEAR_RISK_MAX_EXPLANATION),
  };
}

export function sortAndCapRiskAreas(areas: readonly LinearRiskArea[]): LinearRiskArea[] {
  const indexed = areas.map((area, idx) => ({ area, idx }));
  indexed.sort((a, b) => b.area.level - a.area.level || a.idx - b.idx);
  return indexed.slice(0, LINEAR_RISK_MAX_AREAS).map((entry) => entry.area);
}

export function optionalShaField(sha: string | null | undefined): { readonly sha?: string } {
  if (sha === undefined || sha === null) return {};
  return { sha };
}

/** Map `pragma check` source results into a validated `LinearRiskScorePlugin` object. */
export function boundaryCheckToRiskScore(
  results: readonly BoundarySourceResult[],
  options: RiskScoreCommitOptions = {},
): LinearRiskScorePlugin {
  const flat: Array<{ readonly line: string; readonly area: CheckRiskAreaName; readonly level: LinearRiskLevel }> = [];
  for (const r of results) {
    for (const f of r.findings) {
      const meta = BOUNDARY_RULE_RISK[f.rule];
      flat.push({ line: formatBoundaryFinding(r.source, f), area: meta.area, level: meta.level });
    }
  }

  const sourcesLabel = results.length > 0 ? results.map((r) => r.source).join(", ") : "workspace";
  const deltaSources = results.map((r) => r.source).filter((s) => s.endsWith(".json") && s.includes("delta"));

  if (flat.length === 0) {
    const areas: LinearRiskArea[] = [
      makeRiskArea("Pragma Boundaries", 1, `All checked sources conform to boundary policy (${sourcesLabel}).`),
    ];
    if (deltaSources.length > 0) {
      areas.push(makeRiskArea("Target Delta", 1, `Checked ${deltaSources.length} target delta file(s) with 0 violations.`));
    }
    return {
      plugin: "riskScore",
      ...optionalShaField(options.sha),
      level: 1,
      ...(options.override !== undefined ? { override: options.override } : {}),
      explanations: [
        clampRiskText(`Boundary policy check passed with 0 findings (${sourcesLabel}).`, LINEAR_RISK_MAX_EXPLANATION),
      ],
      areas,
    };
  }

  const rawAreas: LinearRiskArea[] = [];
  for (const areaName of CHECK_AREA_ORDER) {
    const hits = flat.filter((item) => item.area === areaName);
    if (hits.length === 0) continue;
    const lvl = maxRiskLevel(hits.map((h) => h.level));
    const detail = hits.length === 1 ? hits[0]!.line : `${hits.length} findings; first: ${hits[0]!.line}`;
    rawAreas.push(makeRiskArea(areaName, lvl, detail));
  }
  if (!rawAreas.some((a) => a.name === "Pragma Boundaries")) {
    rawAreas.push(makeRiskArea("Pragma Boundaries", 1, "Service isolation and import boundaries passed."));
  }

  const areas = sortAndCapRiskAreas(rawAreas);
  const level = maxRiskLevel(areas.map((a) => a.level));
  const summary = `Pragma boundary check found ${flat.length} issue(s) across ${areas.filter((a) => a.level > 1).length} area(s).`;
  const explanations = clampRiskList(
    [summary, ...flat.map((h) => h.line)],
    LINEAR_RISK_MAX_EXPLANATIONS,
    LINEAR_RISK_MAX_EXPLANATION,
    "more finding(s)",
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

/** Render `pragma check` results directly as a `<!-- linear:extension {...} -->` HTML comment. */
export function formatCheckLinearExtension(
  results: readonly BoundarySourceResult[],
  options: RiskScoreCommitOptions = {},
): string {
  const plugin = boundaryCheckToRiskScore(results, options);
  return formatRiskScoreExtension({ ...plugin, ...(options.visible !== undefined ? { visible: options.visible } : {}) });
}
