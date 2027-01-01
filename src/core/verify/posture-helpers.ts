/**
 * Pure field-diff and principal/state-widening helpers for `diffV1Graphs`. Zero I/O.
 */

import {
  baseObjectSrn,
  combineAnyOf,
  objectStateOf,
  stripSrnVersion,
  type TrustAnchorExpr,
  type V1Finding,
  type V1Node,
  type V1Transition,
} from "../../contracts/index";

export interface FieldDelta {
  readonly field: string;
  readonly before: unknown;
  readonly after: unknown;
}

export interface EntityChange<T> {
  readonly id: string;
  readonly before: T;
  readonly after: T;
  readonly fields: readonly FieldDelta[];
}

export function diffFields(before: Record<string, unknown>, after: Record<string, unknown>, keys: readonly string[]): FieldDelta[] {
  const out: FieldDelta[] = [];
  for (const field of keys) {
    if (JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null)) {
      out.push({ field, before: before[field], after: after[field] });
    }
  }
  return out;
}

/** What any one of `transitions` accepts; `null` when one of them needs no proof. */
export function anyOfAnchors(transitions: readonly V1Transition[]): TrustAnchorExpr | null {
  if (transitions.some((t) => t.anchor === null)) return null;
  return combineAnyOf(transitions.map((t) => t.anchor));
}

export function isStateStrictlyWeaker(
  candidateWeaker: string,
  candidateStronger: string,
  baseObj: V1Node | undefined,
  headObj: V1Node | undefined,
): boolean {
  if (candidateWeaker === candidateStronger) return false;
  const states = { ...(baseObj?.states ?? {}), ...(headObj?.states ?? {}) };
  if (states[candidateWeaker]?.kind === "entry" && states[candidateStronger]?.kind === "minted") return true;
  const adj = new Map<string, Set<string>>();
  for (const [lo, hi] of [...(baseObj?.order ?? []), ...(headObj?.order ?? [])]) {
    const s = adj.get(lo) ?? new Set<string>();
    s.add(hi);
    adj.set(lo, s);
  }
  const queue = [candidateWeaker];
  const seen = new Set<string>(queue);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const next of adj.get(cur) ?? []) {
      if (next === candidateStronger) return true;
      if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
  }
  return false;
}

function stateKindOf(
  srn: string,
  primary: ReadonlyMap<string, V1Node>,
  fallback: ReadonlyMap<string, V1Node>,
): "entry" | "minted" | undefined {
  const base = baseObjectSrn(srn);
  const st = objectStateOf(srn);
  if (!base || !st) return undefined;
  return primary.get(base)?.states?.[st]?.kind ?? fallback.get(base)?.states?.[st]?.kind;
}

export function checkStateWidening(
  id: string,
  label: string,
  baseList: readonly string[],
  headList: readonly string[],
  baseNodes: ReadonlyMap<string, V1Node>,
  headNodes: ReadonlyMap<string, V1Node>,
  file: string,
  line: number,
  findings: V1Finding[],
): void {
  const baseSet = new Set(baseList.map(stripSrnVersion));
  const headSet = new Set(headList.map(stripSrnVersion));
  const reportedH = new Set<string>();
  const reportedB = new Set<string>();

  for (const h of headList) {
    if (baseSet.has(stripSrnVersion(h))) continue;
    const hBase = baseObjectSrn(h);
    const hState = objectStateOf(h);
    if (!hBase || !hState) continue;
    for (const b of baseList) {
      const bState = objectStateOf(b);
      if (baseObjectSrn(b) !== hBase || !bState) continue;
      if (isStateStrictlyWeaker(hState, bState, baseNodes.get(hBase), headNodes.get(hBase))) {
        findings.push({
          gate: "G-Posture", slug: "posture-state-widened", tier: "error", file, line, symbol: id,
          message: `${label} '${id}' widened accepted state from '${b}' to weaker state '${h}'`,
          fix: `Restore requirement for '${b}' (or a strictly stronger state) on '${id}'`,
        });
        reportedH.add(h);
        reportedB.add(b);
        break;
      }
    }
  }

  const baseMintedBases = new Set<string>();
  const headMintedBases = new Set<string>();
  let headMintedCount = 0;
  for (const b of baseList) {
    if (stateKindOf(b, baseNodes, headNodes) === "minted") {
      const bBase = baseObjectSrn(b);
      if (bBase) baseMintedBases.add(bBase);
    }
  }
  for (const h of headList) {
    if (stateKindOf(h, headNodes, baseNodes) === "minted") {
      headMintedCount++;
      const hBase = baseObjectSrn(h);
      if (hBase) headMintedBases.add(hBase);
    }
  }

  const uncoveredRemovedMinted = baseList.filter((b) => {
    if (reportedB.has(b) || headSet.has(stripSrnVersion(b))) return false;
    if (stateKindOf(b, baseNodes, headNodes) !== "minted") return false;
    const bBase = baseObjectSrn(b);
    return !bBase || !headMintedBases.has(bBase);
  });
  if (uncoveredRemovedMinted.length === 0) return;

  const newCrossBaseMintedCount = headList.filter((h) => {
    if (baseSet.has(stripSrnVersion(h))) return false;
    if (stateKindOf(h, headNodes, baseNodes) !== "minted") return false;
    const hBase = baseObjectSrn(h);
    return !hBase || !baseMintedBases.has(hBase);
  }).length;
  if (uncoveredRemovedMinted.length <= newCrossBaseMintedCount) return;

  const addedNonMinted = headList.filter((h) => {
    if (reportedH.has(h) || baseSet.has(stripSrnVersion(h))) return false;
    const kind = stateKindOf(h, headNodes, baseNodes);
    return kind === "entry" || (kind === undefined && baseObjectSrn(h) !== null);
  });
  if (addedNonMinted.length > 0) {
    for (const h of addedNonMinted) {
      const b = uncoveredRemovedMinted.find((rm) => baseObjectSrn(rm) !== baseObjectSrn(h)) ?? uncoveredRemovedMinted[0]!;
      findings.push({
        gate: "G-Posture", slug: "posture-state-widened", tier: "error", file, line, symbol: id,
        message: `${label} '${id}' widened accepted state from minted '${b}' to weaker state '${h}'`,
        fix: `Restore requirement for '${b}' (or a strictly stronger minted state) on '${id}'`,
      });
    }
    return;
  }

  if (headMintedCount === 0) {
    const b = uncoveredRemovedMinted[0]!;
    const remainingEntry = headList.find((h) => stateKindOf(h, headNodes, baseNodes) === "entry");
    findings.push({
      gate: "G-Posture", slug: "posture-state-widened", tier: "error", file, line, symbol: id,
      message: remainingEntry
        ? `${label} '${id}' dropped minted state '${b}', leaving weaker entry state '${remainingEntry}'`
        : `${label} '${id}' dropped minted state '${b}' with no minted replacement`,
      fix: `Restore requirement for '${b}' (or a strictly stronger minted state) on '${id}'`,
    });
  }
}
