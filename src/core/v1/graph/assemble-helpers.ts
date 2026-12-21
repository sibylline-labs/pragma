/**
 * Pure deterministic merging and node-factory helpers for `assembleV1Graph`. Zero I/O.
 */

import { compareCodepoints } from "../../../contracts/errors";
import {
  displayNameOfSrn,
  parseSrn,
  type V1Declaration,
  type V1EnvelopeRefusal,
  type V1Node,
} from "../../../contracts/v1/index";

export const sortUnique = (values: Iterable<string>): string[] => [...new Set(values)].sort(compareCodepoints);

export function sortDecls(decls: readonly V1Declaration[]): V1Declaration[] {
  const seen = new Set<string>();
  const out: V1Declaration[] = [];
  for (const d of decls) {
    const key = `${d.path}:${d.line}:${d.symbol ?? ""}:${d.primitive ?? ""}`;
    if (!seen.has(key)) { seen.add(key); out.push(d); }
  }
  return out.sort((a, b) =>
    compareCodepoints(a.path, b.path) || a.line - b.line || compareCodepoints(a.symbol ?? "", b.symbol ?? ""),
  );
}

export function mergeGuards(groups: readonly (readonly string[] | undefined)[]): string[] | undefined {
  let sawExplicit = false;
  const set = new Set<string>();
  for (const g of groups) {
    if (g === undefined) continue;
    sawExplicit = true;
    for (const item of g) set.add(item);
  }
  return sawExplicit ? sortUnique(set) : undefined;
}

export function mergeRefusals(
  existing: readonly V1EnvelopeRefusal[] | undefined,
  incoming: readonly V1EnvelopeRefusal[] | undefined,
): V1EnvelopeRefusal[] | undefined {
  if (!existing && !incoming) return undefined;
  const byCode = new Map<string, V1EnvelopeRefusal>();
  for (const r of [...(existing ?? []), ...(incoming ?? [])]) {
    const prev = byCode.get(r.code);
    const retryable = r.retryable ?? prev?.retryable;
    byCode.set(r.code, { code: r.code, ...(retryable !== undefined ? { retryable } : {}) });
  }
  return [...byCode.values()].sort((a, b) => compareCodepoints(a.code, b.code));
}

export function ensureNode(
  map: Map<string, V1Node>,
  srn: string,
  provenance: "derived" | "authored" = "derived",
): V1Node | null {
  const existing = map.get(srn);
  if (existing) return existing;
  const parsed = parseSrn(srn);
  if (!parsed) return null;
  const node: V1Node = {
    id: srn, kind: parsed.kind, name: displayNameOfSrn(srn), owner: parsed.owner, declarations: [], provenance,
    ...((parsed.kind === "obj" || parsed.kind === "wire") && parsed.version ? { version: parsed.version } : {}),
  };
  map.set(srn, node);
  return node;
}
