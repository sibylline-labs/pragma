/**
 * Manifest schema for `pragma.yaml` (and backwards-compatible `eris.yaml`).
 */

import { z } from "zod";
import { EnvSlug, GovernanceTier, KeyType } from "./graph-schema";
import { isSrn, OBJECT_NAME_RE, SERVICE_NAME_RE } from "./srn";

export const KEY_CATEGORIES = [
  "database",
  "cache",
  "queue",
  "storage",
  "saas",
  "log_store",
  "analytics",
  "tee_security",
  "worker",
  "external",
  "unknown",
] as const;
export type KeyCategory = (typeof KEY_CATEGORIES)[number];

export const TRUST_BOUNDARIES = [
  "federated_identity",
  "workload_identity",
  "api_key",
  "oauth",
  "cf_binding",
  "mtls",
  "none_public",
  "unknown",
] as const;
export type TrustBoundary = (typeof TRUST_BOUNDARIES)[number];

export const CREATED_AT_RE = /^\d{4}-\d{2}-\d{2}$/;

const ValidSrn = z.string().refine(isSrn, "must be a valid SRN");

const KeyMetaSchema = z
  .object({
    type: KeyType.optional(),
    owner: z.string().min(1).optional(),
    required: z.boolean().optional(),
    srn: ValidSrn.optional(),
    category: z.enum(KEY_CATEGORIES).optional(),
    trust_boundary: z.enum(TRUST_BOUNDARIES).optional(),
    consumed_by: z.union([ValidSrn, z.array(ValidSrn)]).optional(),
    created_at: z.string().regex(CREATED_AT_RE).optional(),
    description: z.string().optional(),
  })
  .passthrough();

const SeamCallSchema = z
  .object({
    srn: ValidSrn,
    via: z.string().min(1),
    gated_by: z.union([ValidSrn, z.array(ValidSrn), z.null()]).optional(),
    contract: z.union([ValidSrn, z.null()]).optional(),
  })
  .passthrough();

const SeamConsumeSchema = z
  .object({
    srn: ValidSrn,
    repo: z.string().min(1).optional(),
    path: z.string().min(1).optional(),
    sha: z.string().min(1).optional(),
    note: z.string().optional(),
    producer: z.enum(["external", "client", "iac", "vendor"]).optional(),
  })
  .passthrough();

const ProvideSchema = z
  .object({
    srn: ValidSrn,
    path: z.string().min(1),
  })
  .passthrough();

const ObjectAnchorSchema = z
  .object({
    name: z.string().regex(OBJECT_NAME_RE),
    type: z.string().min(1).optional(),
    states: z.string().min(1).nullable().optional(),
    lifecycle: z.string().min(1).nullable().optional(),
    errors: z.string().min(1).nullable().optional(),
    forms: z.record(z.string(), z.string().nullable()).optional(),
    fail_floor: z.enum(["closed"]).optional(),
  })
  .passthrough();

/** `path.ts#Symbol`: a repo-relative TypeScript file and a module-level symbol in it. */
export const ANCHOR_REF_RE = /^[^#\s]+\.(?:ts|tsx|mts|cts)#[A-Za-z_$][A-Za-z0-9_$]*$/;
const AnchorRef = z.string().regex(ANCHOR_REF_RE, "must be a repo-relative `path.ts#Symbol`");

/** One transport's event catalogue: which queue or bus it governs and where its kinds live. */
export const KindsEntrySchema = z
  .object({
    queue: z.string().min(1).optional(),
    bus: z.string().min(1).optional(),
    catalogue: AnchorRef,
    subjects: AnchorRef.optional(),
    envelope: z.string().min(1).optional(),
  })
  .strict()
  .refine((e) => (e.queue === undefined) !== (e.bus === undefined), {
    message: "a kinds entry names exactly one of `queue` or `bus`",
  });
export type KindsEntry = z.infer<typeof KindsEntrySchema>;

const DiscoverSchema = z
  .object({
    paths: z.array(z.string().min(1)).optional(),
    reads: z.array(z.string().min(1)).optional(),
    events: z.union([z.string().min(1), z.array(z.string().min(1))]).optional(),
    /** A scalar anchor governs every queue; a list scopes each catalogue to one transport. */
    kinds: z.union([AnchorRef, z.array(KindsEntrySchema).min(1)]).optional(),
    objects: z.array(ObjectAnchorSchema).optional(),
    ungoverned: z.array(z.string().min(1)).optional(),
  })
  .passthrough();

const EnvConfigSchema = z
  .object({
    target: z.string().min(1).optional(),
    wrangler_env: z.string().min(1).optional(),
    wrangler_config: z.string().min(1).optional(),
  })
  .passthrough();

const GovernanceSchema = z
  .object({
    owner: z.string().min(1).optional(),
    tier: GovernanceTier.optional(),
    security_relevant: z.boolean().optional(),
  })
  .passthrough();

export const PragmaManifestSchema = z
  .object({
    kind: z.enum(["root", "leaf"]).optional(),
    service: z.string().regex(SERVICE_NAME_RE, "service must be lowercase alphanumeric/._-"),
    description: z.string().optional(),
    repo: z
      .object({
        github: z.string().min(1).optional(),
      })
      .passthrough()
      .optional(),
    governance: GovernanceSchema.optional(),
    envs: z.record(EnvSlug, EnvConfigSchema).optional(),
    keys: z.record(z.string().min(1), KeyMetaSchema).optional(),
    exclude_keys: z.array(z.string().min(1)).optional(),
    ungoverned: z.array(z.string().min(1)).optional(),
    seams: z
      .object({
        calls: z.array(SeamCallSchema).optional(),
        consumes: z.array(SeamConsumeSchema).optional(),
      })
      .passthrough()
      .optional(),
    provides: z.array(ProvideSchema).optional(),
    discover: DiscoverSchema.optional(),
    registry: z
      .object({
        url: z.string().url().optional(),
        source: z.string().min(1).optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export type PragmaManifest = z.infer<typeof PragmaManifestSchema>;
export type ManifestKeyMeta = z.infer<typeof KeyMetaSchema>;

export interface LoadedManifest {
  readonly file: string;
  readonly dir: string;
  readonly isRoot: boolean;
  readonly manifest: PragmaManifest;
}
