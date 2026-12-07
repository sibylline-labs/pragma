/**
 * Target delta schema parser and static validator supporting both
 * `pragma.graph-target` and backwards-compatible `eris.graph-target` (version 1).
 */

import { createHash } from "node:crypto";
import { z } from "zod";
import { PragmaCliError, sanitizeDisplay, type GraphTargetSlug } from "../../contracts/errors";
import { Edge, GraphIngest, Node, NodeKind, SCHEMA_VERSION, Srn } from "../../contracts/graph-schema";

export const GRAPH_TARGET_KINDS = ["pragma.graph-target", "eris.graph-target"] as const;
export type GraphTargetKind = (typeof GRAPH_TARGET_KINDS)[number];
export const GRAPH_TARGET_VERSION = 1;
export const GRAPH_DIFF_KIND = "pragma.graph-diff";
export const GRAPH_DIFF_VERSION = 1;

const MAX_LISTED = 10;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const IMMUTABLE_FIELDS: ReadonlySet<string> = new Set(["id", "type", "from", "to", "kind"]);
const NODE_FIELDS: ReadonlySet<string> = new Set(Object.keys(Node.shape));
const EDGE_FIELDS: ReadonlySet<string> = new Set(Object.keys(Edge.shape));

const defaultedFields = (shape: z.ZodRawShape): ReadonlySet<string> =>
  new Set(Object.entries(shape).filter(([, v]) => v instanceof z.ZodDefault).map(([k]) => k));
const NODE_DEFAULTED = defaultedFields(Node.shape);
const EDGE_DEFAULTED = defaultedFields(Edge.shape);

export function refuseTarget(slug: GraphTargetSlug, what: string, fix?: string): never {
  throw new PragmaCliError<GraphTargetSlug>({ slug, what, ...(fix ? { fix } : {}) });
}

export function formatListed(lines: readonly string[]): string {
  const shown = lines.slice(0, MAX_LISTED).map((l) => `  ${l}`);
  if (lines.length > MAX_LISTED) shown.push(`  ... and ${lines.length - MAX_LISTED} more`);
  return shown.join("\n");
}

export const formatZodIssues = (err: z.ZodError): string[] =>
  err.issues.map((i) => `${i.path.length > 0 ? i.path.join(".") : "(document)"}: ${sanitizeDisplay(i.message)}`);

export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

export function indexById<T extends { id: string }>(
  items: readonly T[],
  what: "node" | "edge",
  slug: GraphTargetSlug = "graph-target-invalid",
): Map<string, T> {
  const out = new Map<string, T>();
  for (const item of items) {
    if (out.has(item.id)) {
      refuseTarget(slug, `graph contains duplicate ${what} id ${sanitizeDisplay(item.id)}`);
    }
    out.set(item.id, item);
  }
  return out;
}

export function sha256Hex(bytes: string | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function checkBaselineSha(bytes: string | Uint8Array, expected: string | undefined, file: string): void {
  if (expected === undefined) return;
  const actual = sha256Hex(bytes);
  if (actual === expected.toLowerCase()) return;
  refuseTarget(
    "graph-target-baseline-drift",
    `${sanitizeDisplay(file)} does not match baseline.sha256`,
    `expected ${sanitizeDisplay(expected)}, got ${actual}`,
  );
}

export interface GraphTargetBaseline {
  file: string;
  sha256?: string;
  seams?: string[];
  depth?: number;
  direction?: "consumers" | "dependencies" | "both";
  kinds?: NodeKind[];
  registry?: string;
  taken_at?: string;
}

export interface RecordChange {
  id: string;
  set: Record<string, unknown>;
  unset: string[];
}

export interface GraphTargetDelta {
  kind: GraphTargetKind;
  version: typeof GRAPH_TARGET_VERSION;
  issue?: string;
  baseline: GraphTargetBaseline;
  nodes: { add: Node[]; remove: string[]; change: RecordChange[] };
  edges: { add: Edge[]; remove: string[]; change: RecordChange[] };
  why: Record<string, string>;
}

const OpsSchema = z
  .object({
    add: z.array(z.unknown()).default([]),
    remove: z.array(z.string().min(1)).default([]),
    change: z
      .array(
        z
          .object({
            id: z.string().min(1),
            set: z.record(z.unknown()).default({}),
            unset: z.array(z.string().min(1)).default([]),
          })
          .strict(),
      )
      .default([]),
  })
  .strict()
  .default({});

const DeltaSchema = z
  .object({
    kind: z.enum(GRAPH_TARGET_KINDS),
    version: z.literal(GRAPH_TARGET_VERSION),
    issue: z.string().optional(),
    baseline: z
      .object({
        file: z.string().min(1),
        sha256: z.string().regex(/^[0-9a-fA-F]{64}$/, "expected 64 hex digits").optional(),
        seams: z.array(Srn).min(1).optional(),
        depth: z.number().int().min(1).max(12).optional(),
        direction: z.enum(["consumers", "dependencies", "both"]).optional(),
        kinds: z.array(NodeKind).min(1).optional(),
        registry: z.string().optional(),
        taken_at: z.string().datetime().optional(),
      })
      .strict(),
    nodes: OpsSchema,
    edges: OpsSchema,
    why: z.record(z.string()).default({}),
  })
  .strict();

function checkAdds<T>(
  items: readonly unknown[],
  schema: z.ZodTypeAny,
  known: ReadonlySet<string>,
  where: string,
  problems: string[],
): T[] {
  const out: T[] = [];
  items.forEach((item, i) => {
    if (!isPlainObject(item)) {
      problems.push(`${where}[${i}]: expected an object`);
      return;
    }
    const label = `${where}[${i}] ${typeof item.id === "string" ? sanitizeDisplay(item.id) : "(no id)"}`;
    const stray = Object.keys(item).filter((k) => !known.has(k) || FORBIDDEN_KEYS.has(k));
    if (stray.length > 0) {
      problems.push(`${label}: unknown field(s) ${stray.map(sanitizeDisplay).join(", ")}`);
      return;
    }
    const r = schema.safeParse(item);
    if (!r.success) problems.push(...formatZodIssues(r.error).map((m) => `${label}: ${m}`));
    else out.push(r.data as T);
  });
  return out;
}

function checkChanges(
  changes: readonly RecordChange[],
  known: ReadonlySet<string>,
  defaulted: ReadonlySet<string>,
  where: string,
  problems: string[],
): void {
  for (const c of changes) {
    const label = `${where} ${sanitizeDisplay(c.id)}`;
    for (const f of [...Object.keys(c.set), ...c.unset]) {
      if (FORBIDDEN_KEYS.has(f) || IMMUTABLE_FIELDS.has(f)) {
        problems.push(`${label}: ${sanitizeDisplay(f)} is immutable`);
      } else if (!known.has(f)) {
        problems.push(`${label}: ${sanitizeDisplay(f)} is not a schema field`);
      }
    }
    for (const f of c.unset) {
      if (Object.hasOwn(c.set, f)) problems.push(`${label}: ${sanitizeDisplay(f)} is both set and unset`);
      if (defaulted.has(f)) problems.push(`${label}: ${sanitizeDisplay(f)} has a schema default and cannot be unset`);
    }
  }
}

export function parseGraphTarget(raw: unknown): GraphTargetDelta {
  const invalid = (problems: readonly string[]): never =>
    refuseTarget("graph-target-invalid", `invalid graph target delta: ${problems[0]}`, formatListed(problems));
  const r = DeltaSchema.safeParse(raw);
  if (!r.success) return invalid(formatZodIssues(r.error));
  const doc = r.data;
  const problems: string[] = [];

  const nodeAdds = checkAdds<Node>(doc.nodes.add, Node, NODE_FIELDS, "nodes.add", problems);
  const edgeAdds = checkAdds<Edge>(doc.edges.add, Edge, EDGE_FIELDS, "edges.add", problems);
  checkChanges(doc.nodes.change, NODE_FIELDS, NODE_DEFAULTED, "nodes.change", problems);
  checkChanges(doc.edges.change, EDGE_FIELDS, EDGE_DEFAULTED, "edges.change", problems);

  for (const n of nodeAdds) {
    if (n.status === "retired") problems.push(`nodes.add ${sanitizeDisplay(n.id)}: cannot add retired node`);
  }
  for (const c of doc.nodes.change) {
    if (Object.hasOwn(c.set, "status")) problems.push(`nodes.change ${sanitizeDisplay(c.id)}: cannot set status; remove node instead`);
  }
  for (const [where, fam] of [["nodes", doc.nodes], ["edges", doc.edges]] as const) {
    const seen = new Set<string>();
    for (const id of [...fam.remove, ...fam.change.map((c) => c.id)]) {
      if (seen.has(id)) problems.push(`${where}: ${sanitizeDisplay(id)} appears in multiple remove/change ops`);
      seen.add(id);
    }
  }
  if (problems.length > 0) return invalid(problems);

  return {
    kind: doc.kind,
    version: doc.version,
    ...(doc.issue !== undefined ? { issue: doc.issue } : {}),
    baseline: doc.baseline,
    nodes: { add: nodeAdds, remove: doc.nodes.remove, change: doc.nodes.change },
    edges: { add: edgeAdds, remove: doc.edges.remove, change: doc.edges.change },
    why: doc.why,
  };
}

export function isGraphTargetDocument(raw: unknown): boolean {
  return isPlainObject(raw) && Object.hasOwn(raw, "kind");
}

export function parseJsonFile(text: string, file: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    refuseTarget("graph-target-invalid", `${sanitizeDisplay(file)} is not valid JSON: ${sanitizeDisplay((e as Error).message)}`);
  }
}

export function parseGraphFile(raw: unknown, file: string): GraphIngest {
  const r = GraphIngest.safeParse(raw);
  if (r.success) return r.data;
  refuseTarget("graph-target-invalid", `${sanitizeDisplay(file)} is not a valid ${SCHEMA_VERSION} GraphIngest document`, formatListed(formatZodIssues(r.error)));
}
