/**
 * Boolean Trust-Anchor Engine for pragma 1.0.0-alpha1.
 * Derives estate-held vs external leaf custody purely from the SRN URI + estate
 * `reads` edges (zero custody metadata flags) and solves monotone Boolean SAT
 * for `self_forgeable` and posture-weakening checks.
 */

import { compareCodepoints } from "./errors";
import type { TrustAnchorExpr, TrustAnchorLeaf, V1AnchorObservation } from "./schema";
import { parseSrn } from "./srn";

export function isAnchorLeaf(expr: TrustAnchorExpr): expr is TrustAnchorLeaf {
  return "srn" in expr;
}

/** Collect every leaf in a TrustAnchorExpr in deterministic left-to-right order. */
export function collectAnchorLeaves(expr: TrustAnchorExpr | null | undefined): TrustAnchorLeaf[] {
  if (!expr) return [];
  if (isAnchorLeaf(expr)) return [expr];
  if ("allOf" in expr) return expr.allOf.flatMap(collectAnchorLeaves);
  return expr.anyOf.flatMap(collectAnchorLeaves);
}

/** Deterministic structural key for deduplicating and sorting anchor expressions. */
export function anchorKey(expr: TrustAnchorExpr): string {
  if (isAnchorLeaf(expr)) {
    const parts = [expr.srn];
    if (expr.probe) parts.push(`probe=${expr.probe}`);
    if (expr.observed !== undefined) parts.push(`obs=${expr.observed}`);
    if (expr.env) parts.push(`env=${expr.env}`);
    return `leaf(${parts.join(",")})`;
  }
  if ("allOf" in expr) return `allOf(${expr.allOf.map(anchorKey).join(",")})`;
  return `anyOf(${expr.anyOf.map(anchorKey).join(",")})`;
}

/** Flatten nested allOf/anyOf, deduplicate and sort children, unwrap singletons. */
export function normalizeAnchorExpr(expr: TrustAnchorExpr | null | undefined): TrustAnchorExpr | null {
  if (!expr) return null;
  if (isAnchorLeaf(expr)) return expr;
  const op = "allOf" in expr ? "allOf" : "anyOf";
  const rawChildren = "allOf" in expr ? expr.allOf : expr.anyOf;
  const flat: TrustAnchorExpr[] = [];
  for (const child of rawChildren) {
    const norm = normalizeAnchorExpr(child);
    if (!norm) continue;
    if (op === "allOf" && "allOf" in norm) flat.push(...norm.allOf);
    else if (op === "anyOf" && "anyOf" in norm) flat.push(...norm.anyOf);
    else flat.push(norm);
  }
  const byKey = new Map<string, TrustAnchorExpr>();
  const leafBySrn = new Map<string, TrustAnchorLeaf>();
  for (const item of flat) {
    if (isAnchorLeaf(item)) {
      const prev = leafBySrn.get(item.srn);
      if (!prev) leafBySrn.set(item.srn, item);
      else {
        const merged: TrustAnchorLeaf = {
          srn: item.srn,
          ...((prev.probe ?? item.probe) ? { probe: prev.probe ?? item.probe } : {}),
          ...(prev.observed === false || item.observed === false
            ? { observed: false }
            : (prev.observed ?? item.observed) !== undefined
              ? { observed: prev.observed ?? item.observed }
              : {}),
          ...((prev.env ?? item.env) ? { env: prev.env ?? item.env } : {}),
          ...freshnessOf(prev, item),
        };
        leafBySrn.set(item.srn, merged);
      }
    } else {
      byKey.set(anchorKey(item), item);
    }
  }
  for (const leaf of leafBySrn.values()) byKey.set(anchorKey(leaf), leaf);
  const sorted = [...byKey.entries()]
    .sort(([a], [b]) => compareCodepoints(a, b))
    .map(([, v]) => v);
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0]!;
  return op === "allOf" ? { allOf: sorted } : { anyOf: sorted };
}

export function combineAllOf(exprs: readonly (TrustAnchorExpr | null | undefined)[]): TrustAnchorExpr | null {
  const valid = exprs.filter((e): e is TrustAnchorExpr => e !== null && e !== undefined);
  if (valid.length === 0) return null;
  return normalizeAnchorExpr({ allOf: valid });
}

export function combineAnyOf(exprs: readonly (TrustAnchorExpr | null | undefined)[]): TrustAnchorExpr | null {
  const valid = exprs.filter((e): e is TrustAnchorExpr => e !== null && e !== undefined);
  if (valid.length === 0) return null;
  return normalizeAnchorExpr({ anyOf: valid });
}

type Freshness = Pick<TrustAnchorLeaf, "observed_at" | "ttl_seconds" | "stale" | "deploy_sha">;

/** Freshness fields from `primary`, falling back field by field to `fallback`. Absent stays absent. */
export function freshnessOf(primary: Freshness, fallback: Freshness): Freshness {
  const pick = <K extends keyof Freshness>(k: K): Pick<Freshness, K> | Record<string, never> => {
    const v = primary[k] ?? fallback[k];
    return v === undefined ? {} : ({ [k]: v } as Pick<Freshness, K>);
  };
  return { ...pick("observed_at"), ...pick("ttl_seconds"), ...pick("stale"), ...pick("deploy_sha") };
}

/** Merge external anchor observations (`observed`, `env`, `probe`) onto leaves. */
export function applyAnchorObservations(
  expr: TrustAnchorExpr | null,
  observations: ReadonlyMap<string, V1AnchorObservation>,
): TrustAnchorExpr | null {
  if (!expr || observations.size === 0) return expr;
  if (isAnchorLeaf(expr)) {
    const obs = observations.get(expr.srn);
    if (!obs) return expr;
    return {
      srn: expr.srn,
      ...(expr.probe ?? obs.probe ? { probe: expr.probe ?? obs.probe } : {}),
      observed: obs.observed,
      ...(obs.env ?? expr.env ? { env: obs.env ?? expr.env } : {}),
      ...freshnessOf(obs, expr),
    };
  }
  if ("allOf" in expr) {
    return normalizeAnchorExpr({ allOf: expr.allOf.map((c) => applyAnchorObservations(c, observations)!) });
  }
  return normalizeAnchorExpr({ anyOf: expr.anyOf.map((c) => applyAnchorObservations(c, observations)!) });
}

/**
 * Pure URI + estate `reads` custody check (zero invented custody flags):
 * - `srn:secret:<svc>/<key>` is always estate-held.
 * - Any target with an inbound `reads` edge from an estate service is estate-held.
 * - `srn:res:...` with no estate `reads` custody is external.
 */
export function isEstateHeldLeaf(
  leaf: Pick<TrustAnchorLeaf, "srn">,
  estateReadTargets: ReadonlySet<string>,
): boolean {
  if (estateReadTargets.has(leaf.srn)) return true;
  const parsed = parseSrn(leaf.srn);
  return parsed !== null && parsed.kind === "secret";
}

/**
 * Exact monotone SAT check: returns true iff there exists a satisfying assignment
 * of `expr` setting ONLY estate-held leaves to true (external leaves = false).
 */
export function isSelfForgeable(
  expr: TrustAnchorExpr | null,
  estateReadTargets: ReadonlySet<string>,
): boolean {
  if (!expr) return true;
  if (isAnchorLeaf(expr)) return isEstateHeldLeaf(expr, estateReadTargets);
  if ("allOf" in expr) return expr.allOf.every((c) => isSelfForgeable(c, estateReadTargets));
  return expr.anyOf.some((c) => isSelfForgeable(c, estateReadTargets));
}

/** Set of leaf SRNs that MUST hold in EVERY satisfying assignment of `expr`. */
export function requiredAnchorLeaves(expr: TrustAnchorExpr | null): Set<string> {
  if (!expr) return new Set();
  if (isAnchorLeaf(expr)) return new Set([expr.srn]);
  if ("allOf" in expr) {
    const out = new Set<string>();
    for (const c of expr.allOf) for (const s of requiredAnchorLeaves(c)) out.add(s);
    return out;
  }
  const sets = expr.anyOf.map((c) => requiredAnchorLeaves(c));
  if (sets.length === 0) return new Set();
  const out = new Set<string>();
  for (const s of sets[0]!) {
    if (sets.every((other) => other.has(s))) out.add(s);
  }
  return out;
}

/** True iff `head` lost trust relative to `base` (dropped, made self-forgeable, or relaxed a required anchor). */
export function isTrustAnchorWeakened(
  base: TrustAnchorExpr | null,
  head: TrustAnchorExpr | null,
  baseReadTargets: ReadonlySet<string>,
  headReadTargets: ReadonlySet<string>,
): { readonly weakened: boolean; readonly reason?: string } {
  if (!base) return { weakened: false };
  if (!head) return { weakened: true, reason: "trust anchors removed completely" };
  if (!isSelfForgeable(base, baseReadTargets) && isSelfForgeable(head, headReadTargets)) {
    return { weakened: true, reason: "trust anchor formula became self-forgeable by estate-held secrets" };
  }
  const baseReq = requiredAnchorLeaves(base);
  const headReq = requiredAnchorLeaves(head);
  const dropped = [...baseReq].filter((s) => !headReq.has(s)).sort(compareCodepoints);
  if (dropped.length > 0) {
    return { weakened: true, reason: `required trust anchor(s) no longer mandatory: ${dropped.join(", ")}` };
  }
  return { weakened: false };
}

/** Concise human-readable formula rendering for Mermaid, HTML, and Markdown diffs. */
export function formatAnchorFormula(expr: TrustAnchorExpr | null): string {
  if (!expr) return "none";
  if (isAnchorLeaf(expr)) {
    const short = expr.srn.replace(/^srn:/, "");
    const flags: string[] = [];
    if (expr.env) flags.push(expr.env);
    if (expr.observed === false) flags.push("unobserved");
    return flags.length > 0 ? `${short}[${flags.join(",")}]` : short;
  }
  if ("allOf" in expr) return `allOf(${expr.allOf.map(formatAnchorFormula).join(" & ")})`;
  return `anyOf(${expr.anyOf.map(formatAnchorFormula).join(" | ")})`;
}
