/**
 * Architecture graph schema contract (GraphIngest 0.7.0 compatible).
 * Supports open customer-defined EnvSlug values and optional env_mappings.
 */

import { z } from "zod";

export const SCHEMA_VERSION = "0.7.0";
export const ACCEPTED_SCHEMA_VERSIONS = ["0.6.0", SCHEMA_VERSION] as const;
export const AcceptedSchemaVersion = z.enum(ACCEPTED_SCHEMA_VERSIONS);

export const NodeKind = z.enum([
  "service",
  "flag",
  "dynamic_config",
  "contract",
  "pint_scope",
  "sri_resource",
  "chain_address",
  "resource",
  "config_key",
]);
export type NodeKind = z.infer<typeof NodeKind>;

/** Open environment slug: lowercase alphanumeric with `.`, `_`, `-`, max 64 chars. */
export const EnvSlug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "expected an environment slug matching /^[a-z0-9][a-z0-9._-]{0,63}$/");
export type EnvSlug = z.infer<typeof EnvSlug>;

export const Authority = z.enum(["git", "linear_intent"]);
export const GovernanceTier = z.enum(["governed", "indexed"]);
export const Provenance = z.enum(["authored", "stamped", "derived", "proposed"]);
export const EdgeType = z.enum([
  "consumes",
  "inherits",
  "shares_resource",
  "maps_to",
  "calls",
  "provides",
]);
export type EdgeType = z.infer<typeof EdgeType>;

export const KeyType = z.enum(["secret", "plain", "tf"]);
export type KeyType = z.infer<typeof KeyType>;

export const Srn = z.string().regex(/^srn:[a-z_]+:.+$/);

export const FINGERPRINT = z
  .string()
  .regex(/^[0-9a-f]{12}$/, "expected a 12-character lowercase hex fingerprint");

export const REDACTED_MAX_KEY_LENGTH = 64;
export const REDACTED_MAX_STRING_LENGTH = 256;
export const REDACTED_MAX_ARRAY_ITEMS = 64;
export const REDACTED_MAX_DEPTH = 4;
export const REDACTED_MAX_BYTES = 8192;

function redactedRecordProblem(
  root: Record<string, unknown>,
): { message: string; path: (string | number)[] } | null {
  const isPlain = (v: unknown): v is Record<string, unknown> => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
  };
  const stack: { value: Record<string, unknown> | unknown[]; depth: number; path: (string | number)[] }[] = [
    { value: root, depth: 1, path: [] },
  ];
  while (stack.length > 0) {
    const { value, depth, path } = stack.pop()!;
    if (Array.isArray(value) && value.length > REDACTED_MAX_ARRAY_ITEMS) {
      return { message: `array exceeds ${REDACTED_MAX_ARRAY_ITEMS} items`, path };
    }
    const members: [string | number, unknown, (string | number)[]][] = Array.isArray(value)
      ? value.map((item, i) => [i, item, [...path, i]])
      : Object.keys(value).map((k) => [k, value[k], [...path, "<key>"]]);
    for (const [name, member, at] of members) {
      if (typeof name === "string" && name.length > REDACTED_MAX_KEY_LENGTH) {
        return { message: `key exceeds ${REDACTED_MAX_KEY_LENGTH} characters`, path: at };
      }
      if (Array.isArray(member) || isPlain(member)) {
        if (Array.isArray(member) && Array.isArray(value)) {
          return { message: "arrays may not contain arrays", path: at };
        }
        if (depth + 1 > REDACTED_MAX_DEPTH) {
          return { message: `nesting exceeds depth ${REDACTED_MAX_DEPTH}`, path: at };
        }
        stack.push({ value: member, depth: depth + 1, path: at });
      } else if (typeof member === "string") {
        if (member.length > REDACTED_MAX_STRING_LENGTH) {
          return { message: `string exceeds ${REDACTED_MAX_STRING_LENGTH} characters`, path: at };
        }
      } else if (
        !(typeof member === "number" && Number.isFinite(member)) &&
        typeof member !== "boolean" &&
        member !== null
      ) {
        return { message: "value must be a string, number, boolean, null, array or record", path: at };
      }
    }
  }
  if (new TextEncoder().encode(JSON.stringify(root)).length > REDACTED_MAX_BYTES) {
    return { message: `serialized size exceeds ${REDACTED_MAX_BYTES} bytes`, path: [] };
  }
  return null;
}

export const RedactedRecord = z.record(z.string(), z.unknown()).superRefine((record, ctx) => {
  const problem = redactedRecordProblem(record);
  if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, ...problem });
});
export type RedactedRecord = z.infer<typeof RedactedRecord>;

export const Declaration = z.object({
  repo: z.string(),
  path: z.string(),
  symbol: z.string().optional(),
  encoding: z.string().optional(),
  commit_sha: z.string(),
  pin: z
    .object({
      upstream_repo: z.string(),
      upstream_path: z.string(),
      pinned_sha: z.string(),
    })
    .optional(),
  derived_at: z.string().datetime(),
});
export type Declaration = z.infer<typeof Declaration>;

export const Node = z.object({
  id: Srn,
  kind: NodeKind,
  name: z.string(),
  description: z.string().optional(),
  owner: z.string().min(1).optional(),
  tier: GovernanceTier.optional(),
  security_relevant: z.boolean().optional(),
  key_type: KeyType.optional(),
  status: z.enum(["active", "deprecated", "retired"]).default("active"),
  authority: Authority.optional(),
  declarations: z.array(Declaration).default([]),
  provenance: Provenance.optional(),
  metadata: RedactedRecord.optional(),
});
export type Node = z.infer<typeof Node>;

export const CarriedObject = z.object({
  object: Srn,
  form: z.string().min(1),
});
export type CarriedObject = z.infer<typeof CarriedObject>;

export const ObjectAct = z.object({
  act: z.string().min(1),
  to: z.string().min(1).optional(),
  from: z.string().min(1).optional(),
  fail: z.enum(["open", "closed"]).optional(),
  because: z.string().optional(),
  implements: Srn.optional(),
  form: z.string().min(1).optional(),
});
export type ObjectAct = z.infer<typeof ObjectAct>;

export const Edge = z.object({
  id: z.string().min(1),
  type: EdgeType,
  from: Srn,
  to: Srn,
  via: z.string().min(1).optional(),
  gated_by: z.array(Srn).optional(),
  contract: Srn.optional(),
  carries: z.array(CarriedObject).optional(),
  acts: z.array(ObjectAct).optional(),
  declarations: z.array(Declaration).default([]),
  provenance: Provenance.optional(),
  derived_from: z.string().min(1).optional(),
  metadata: RedactedRecord.optional(),
});
export type Edge = z.infer<typeof Edge>;

export const EnvMapping = z.object({
  service: z.string().min(1),
  env: EnvSlug,
  target: z.string().min(1).optional(),
  wrangler_env: z.string().min(1).optional(),
  wrangler_config: z.string().min(1).optional(),
  metadata: RedactedRecord.optional(),
});
export type EnvMapping = z.infer<typeof EnvMapping>;

export const GraphIngest = z.object({
  schema_version: AcceptedSchemaVersion,
  source: z.string().min(1),
  generated_at: z.string().datetime(),
  nodes: z.array(Node),
  edges: z.array(Edge),
  env_mappings: z.array(EnvMapping).optional(),
  observations: z.array(z.unknown()).default([]),
  verdicts: z.array(z.unknown()).default([]),
  bindings: z.array(z.unknown()).default([]),
  proposals: z.array(z.unknown()).default([]),
  probe_definitions: z.array(z.unknown()).default([]),
});
export type GraphIngest = z.infer<typeof GraphIngest>;
