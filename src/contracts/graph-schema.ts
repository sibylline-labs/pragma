/**
 * Architecture graph schema contract (GraphIngest 0.8.0 compatible).
 * Supports open customer-defined EnvSlug values and optional env_mappings.
 *
 * 0.8.0 adds async flows and external doors: `event` and `entrypoint` node kinds,
 * an `emits` edge (producer -> event), and optional event, entrypoint and edge
 * fields. Every addition is optional, so a 0.7.0 document still parses, and the
 * accepted window is 0.7.0 + 0.8.0.
 */

import { z } from "zod";

export const SCHEMA_VERSION = "0.8.0";
export const ACCEPTED_SCHEMA_VERSIONS = ["0.7.0", SCHEMA_VERSION] as const;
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
  "event", // an async event type, e.g. srn:event:<owner>/<name>@<major>
  "entrypoint", // an external door into a service: API, webhook, callback, web app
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
  "emits", // producer -> event
]);
export type EdgeType = z.infer<typeof EdgeType>;

/** Who can reach an entrypoint, how it checks its caller, and who calls it. */
export const EntrypointExposure = z.enum(["public", "webhook", "binding"]);
export const EntrypointAuthKind = z.enum(["bearer", "session-cookie", "webhook-hmac", "oauth-callback", "delegated", "none"]);
export const EntrypointPrincipal = z.enum(["anonymous", "user", "admin", "service", "vendor", "operator"]);
export const ImpactFloor = z.enum(["U0", "U1", "U2", "U3"]);

/** What a consumer does with an event: run a handler, store it, or pass it on. */
export const EventRole = z.enum(["handle", "archive", "relay"]);

export const KeyType = z.enum(["secret", "plain", "tf"]);
export type KeyType = z.infer<typeof KeyType>;

export const Srn = z.string().regex(/^srn:[a-z_]+:.+$/);

/** One way a door authenticates its caller. An open door says why, and a door that
 *  leaves the check to another service names that service. */
export const EntrypointAuth = z
  .object({
    kind: EntrypointAuthKind,
    gate: Srn.optional(),
    verified_by: Srn.optional(),
    because: z.string().optional(),
  })
  .refine((a) => a.kind !== "none" || Boolean(a.because?.trim()), {
    message: "auth kind 'none' requires a non-empty because",
    path: ["because"],
  })
  .refine((a) => a.kind !== "delegated" || a.verified_by !== undefined, {
    message: "auth kind 'delegated' requires verified_by",
    path: ["verified_by"],
  });
export type EntrypointAuth = z.infer<typeof EntrypointAuth>;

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
  /** [event] The catalogue's actions, subject forms and envelope contract. Absent means not stated. */
  actions: z.array(z.string()).optional(),
  subjects: z.array(z.string()).optional(),
  envelope: z.string().optional(),
  /** [entrypoint] Who can reach the door and how it checks them. Absent `auth` means not
   *  stated, never `none`, so neither list may be empty. Governance metadata only. */
  exposure: EntrypointExposure.optional(),
  auth: z.array(EntrypointAuth).min(1).optional(),
  principals: z.array(EntrypointPrincipal).min(1).optional(),
  impact_floor: ImpactFloor.optional(),
  /** Open vocabularies: what a key or resource is, and how its boundary is trusted. */
  category: z.string().min(1).optional(),
  trust_boundary: z.string().min(1).optional(),
  /** What a derived node was derived from. A statement field: never a difference. */
  derived_from: z.string().min(1).optional(),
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
  /** The state, or every state, the act moves the object out of. */
  from: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
  admits: z.array(z.string()).optional(),
  enforces: z.array(Srn).optional(),
  raises: z.array(Srn).optional(),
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
  /** Absent means the edge holds in every environment. */
  env: EnvSlug.optional(),
  via: z.string().min(1).optional(),
  gated_by: z.array(Srn).optional(),
  contract: Srn.optional(),
  carries: z.array(CarriedObject).optional(),
  acts: z.array(ObjectAct).optional(),
  declarations: z.array(Declaration).default([]),
  provenance: Provenance.optional(),
  derived_from: z.string().min(1).optional(),
  metadata: RedactedRecord.optional(),
  /** The events this hop moves, the subjects it is narrowed to, and what the consumer
   *  does with them. Absent means not stated. */
  events: z.array(Srn).optional(),
  subjects: z.array(z.string()).optional(),
  role: EventRole.optional(),
});
export type Edge = z.infer<typeof Edge>;

export const EnvMapping = z.object({
  service: z.string().min(1),
  env: EnvSlug,
  target: z.string().min(1).optional(),
  wrangler_env: z.string().min(1).optional(),
  wrangler_config: z.string().min(1).optional(),
  logfire_project: z.string().min(1).optional(),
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
