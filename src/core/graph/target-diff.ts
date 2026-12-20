/**
 * Structural graph diffing (`diffGraphs`), payload envelope, and text formatter.
 * Preserves absent vs `[]` semantics and ignores statement-only provenance fields.
 */

import { compareCodepoints } from "../../contracts/errors";
import type { Edge, GraphIngest, Node } from "../../contracts/graph-schema";
import { GRAPH_DIFF_KIND, GRAPH_DIFF_VERSION, indexById, isPlainObject } from "./target-parse";

export type FieldState = "stated" | "unstated" | "changed";

export interface FieldChange {
  field: string;
  state: FieldState;
  left?: unknown;
  right?: unknown;
}

export interface RecordDiff {
  id: string;
  fields: FieldChange[];
}

export interface FamilyDiff<T> {
  added: T[];
  removed: T[];
  changed: RecordDiff[];
}

export interface UnmeasuredLeg {
  leg: string;
  reason: string;
  match: Record<string, string>;
}

export interface UnmeasuredReport {
  leg: string;
  reason: string;
  edges: string[];
}

export interface FileRef {
  file: string;
  sha256: string;
}

export interface GateReport {
  estate_services: string[];
  estate_nodes_count: number;
  missing: number;
  extra: number;
  changed: number;
  unowned: string[];
  unmeasured_intended: string[];
  retained: string[];
  unmeasured: UnmeasuredReport[];
  rendered?: FileRef[];
}

export interface GraphDiffBody {
  status: "same" | "differs";
  nodes: FamilyDiff<Node>;
  edges: FamilyDiff<Edge>;
  gate: GateReport | null;
}

export interface GraphDiffPayload extends GraphDiffBody {
  kind: typeof GRAPH_DIFF_KIND;
  version: typeof GRAPH_DIFF_VERSION;
  left: FileRef;
  right: FileRef;
}

export const STATEMENT_FIELDS: ReadonlySet<string> = new Set(["id", "provenance", "derived_from", "authority"]);
export const NODE_DEFAULTS: Record<string, unknown> = { status: "active", declarations: [] };
export const EDGE_DEFAULTS: Record<string, unknown> = { declarations: [] };
const byId = (a: { id: string }, b: { id: string }) => compareCodepoints(a.id, b.id);

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => compareCodepoints(a, b))
        .map(([k, x]) => [k, canonical(x)]),
    );
  }
  return v;
}

const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

function keyedSet(items: readonly unknown[], keyOf: (item: Record<string, unknown>) => string): unknown[] {
  const byKey = new Map<string, unknown>();
  for (const item of items) {
    const rec = (item ?? {}) as Record<string, unknown>;
    const k = keyOf(rec);
    if (!byKey.has(k)) byKey.set(k, canonical(item));
  }
  return [...byKey.entries()].sort(([a], [b]) => compareCodepoints(a, b)).map(([, v]) => v);
}

function stableDeclarations(decls: readonly unknown[]): unknown[] {
  const stripped = decls.map((d) => {
    const { derived_at: _a, commit_sha: _s, pin, ...rest } = (d ?? {}) as Record<string, unknown>;
    if (!pin || typeof pin !== "object" || Array.isArray(pin)) return rest;
    const { pinned_sha: _p, ...pinRest } = pin as Record<string, unknown>;
    return { ...rest, pin: pinRest };
  });
  return keyedSet(stripped, (d) => `${String(d.repo ?? "")}\x00${String(d.path ?? "")}\x00${String(d.symbol ?? "")}`);
}

function normaliseField(field: string, v: unknown): unknown {
  if (!Array.isArray(v)) return canonical(v);
  if (field === "gated_by") return [...new Set(v.map(String))].sort(compareCodepoints);
  if (field === "carries") return keyedSet(v, (c) => `${String(c.object ?? "")}@${String(c.form ?? "")}`);
  // One `from` state reads the same stated alone or as a one-item list.
  if (field === "acts") return v.map((a) => canonical(isPlainObject(a) && typeof a.from === "string" ? { ...a, from: [a.from] } : a));
  if (field === "declarations") return stableDeclarations(v);
  return canonical(v);
}

export function comparableFields(rec: object, defaults: Record<string, unknown>): Map<string, unknown> {
  const fields = new Map<string, unknown>();
  for (const [k, v] of Object.entries(rec)) {
    if (!STATEMENT_FIELDS.has(k) && v !== undefined) fields.set(k, normaliseField(k, v));
  }
  for (const [k, v] of Object.entries(defaults)) {
    if (!fields.has(k)) fields.set(k, normaliseField(k, v));
  }
  return fields;
}

export function diffFields(
  left: ReadonlyMap<string, unknown>,
  right: ReadonlyMap<string, unknown>,
  skip?: ReadonlySet<string>,
): FieldChange[] {
  const out: FieldChange[] = [];
  const names = [...new Set([...left.keys(), ...right.keys()])].filter((n) => !skip?.has(n)).sort(compareCodepoints);
  for (const field of names) {
    const hasL = left.has(field);
    const hasR = right.has(field);
    if (hasL && hasR && same(left.get(field), right.get(field))) continue;
    out.push({
      field,
      state: !hasL ? "stated" : !hasR ? "unstated" : "changed",
      ...(hasL ? { left: left.get(field) } : {}),
      ...(hasR ? { right: right.get(field) } : {}),
    });
  }
  return out;
}

export function diffFamily<T extends { id: string }>(
  left: readonly T[],
  right: readonly T[],
  what: "node" | "edge",
  defaults: Record<string, unknown>,
  skipFor?: (l: T) => ReadonlySet<string> | undefined,
): FamilyDiff<T> {
  const l = indexById(left, what);
  const r = indexById(right, what);
  const changed: RecordDiff[] = [];
  for (const [id, lrec] of l) {
    const rrec = r.get(id);
    if (!rrec) continue;
    const fields = diffFields(comparableFields(lrec, defaults), comparableFields(rrec, defaults), skipFor?.(lrec));
    if (fields.length > 0) changed.push({ id, fields });
  }
  return {
    added: [...r.values()].filter((x) => !l.has(x.id)).sort(byId),
    removed: [...l.values()].filter((x) => !r.has(x.id)).sort(byId),
    changed: changed.sort(byId),
  };
}

export function diffGraphs(left: GraphIngest, right: GraphIngest): GraphDiffBody {
  const nodes = diffFamily(left.nodes, right.nodes, "node", NODE_DEFAULTS);
  const edges = diffFamily(left.edges, right.edges, "edge", EDGE_DEFAULTS);
  const sameAll =
    nodes.added.length === 0 &&
    nodes.removed.length === 0 &&
    nodes.changed.length === 0 &&
    edges.added.length === 0 &&
    edges.removed.length === 0 &&
    edges.changed.length === 0;
  return { status: sameAll ? "same" : "differs", nodes, edges, gate: null };
}

export function graphDiffPayload(
  body: GraphDiffBody,
  left: FileRef,
  right: FileRef,
  rendered?: readonly FileRef[],
): GraphDiffPayload {
  return {
    kind: GRAPH_DIFF_KIND,
    version: GRAPH_DIFF_VERSION,
    left,
    right,
    status: body.status,
    nodes: body.nodes,
    edges: body.edges,
    gate: body.gate === null || rendered === undefined ? body.gate : { ...body.gate, rendered: [...rendered] },
  };
}

export function formatDiffText(body: GraphDiffBody): string {
  const lines: string[] = [`status  ${body.status}`];
  lines.push(`nodes   +${body.nodes.added.length} -${body.nodes.removed.length} ~${body.nodes.changed.length}`);
  for (const n of body.nodes.added) lines.push(`  + ${n.id} (${n.kind})`);
  for (const n of body.nodes.removed) lines.push(`  - ${n.id} (${n.kind})`);
  for (const c of body.nodes.changed) lines.push(`  ~ ${c.id} (${c.fields.map((f) => `${f.field}:${f.state}`).join(", ")})`);
  lines.push(`edges   +${body.edges.added.length} -${body.edges.removed.length} ~${body.edges.changed.length}`);
  const hop = (e: { readonly via?: string; readonly events?: readonly string[] }) =>
    `${e.via ? ` [${e.via}]` : ""}${e.events?.length ? ` · ${e.events.length} event${e.events.length === 1 ? "" : "s"}` : ""}`;
  for (const e of body.edges.added) lines.push(`  + ${e.id}${hop(e)}`);
  for (const e of body.edges.removed) lines.push(`  - ${e.id}${hop(e)}`);
  for (const c of body.edges.changed) lines.push(`  ~ ${c.id} (${c.fields.map((f) => `${f.field}:${f.state}`).join(", ")})`);
  return `${lines.join("\n")}\n`;
}
