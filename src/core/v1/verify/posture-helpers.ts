/**
 * Pure field-diff and principal/state-widening helpers for `diffV1Graphs`. Zero I/O.
 */

import { baseObjectSrn, objectStateOf, stripSrnVersion, type V1Finding, type V1Node } from "../../../contracts/v1/index";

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
        break;
      }
    }
  }
}
