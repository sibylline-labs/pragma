/**
 * Structural Zod schemas for pragma `graph-schema 1.0.0-alpha1`.
 * Hard clean break: 8 flat node kinds, 2 edge types (calls, reads),
 * recursive boolean TrustAnchorExpr with zero custody metadata flags,
 * and typed refusal unions attached to `srn:wire:` nodes.
 */

import { z } from "zod";
import { srnKind } from "./srn";
import {
  SCHEMA_VERSION_V1,
  V1_FIELD_BOUNDS,
  V1AnchorSrnSchema,
  V1DeployShaSchema,
  V1DoorExposureSchema,
  V1EnvSlugSchema,
  V1FindingSlugSchema,
  V1GateNameSchema,
  V1ImpactFloorSchema,
  V1NodeKindSchema,
  V1ObjectStateKindSchema,
  V1ObservedAtSchema,
  V1ObjSrnSchema,
  V1ProvenanceSchema,
  V1ReadTargetSrnSchema,
  V1SrnSchema,
  V1TtlSecondsSchema,
  V1ViaSchema,
  V1WireSrnSchema,
} from "./vocab";

export * from "./vocab";

export const TrustAnchorLeafSchema = z
  .object({
    srn: V1AnchorSrnSchema,
    probe: z.string().min(1).max(V1_FIELD_BOUNDS.probe).optional(),
    observed: z.boolean().optional(),
    env: V1EnvSlugSchema.optional(),
    observed_at: V1ObservedAtSchema.optional(),
    ttl_seconds: V1TtlSecondsSchema.optional(),
    stale: z.boolean().optional(),
    deploy_sha: V1DeployShaSchema.optional(),
  })
  .strict();
export type TrustAnchorLeaf = z.infer<typeof TrustAnchorLeafSchema>;

export type TrustAnchorExpr =
  | TrustAnchorLeaf
  | { readonly allOf: readonly TrustAnchorExpr[] }
  | { readonly anyOf: readonly TrustAnchorExpr[] };

export const TrustAnchorExprSchema: z.ZodType<TrustAnchorExpr> = z.lazy(() =>
  z.union([
    TrustAnchorLeafSchema,
    z.object({ allOf: z.array(TrustAnchorExprSchema).min(1) }).strict(),
    z.object({ anyOf: z.array(TrustAnchorExprSchema).min(1) }).strict(),
  ]),
);

export const V1DeclarationSchema = z.object({
  repo: z.string().min(1).max(V1_FIELD_BOUNDS.source).optional(),
  path: z.string().min(1).max(V1_FIELD_BOUNDS.path),
  line: z.number().int().positive(),
  symbol: z.string().min(1).max(V1_FIELD_BOUNDS.symbol).optional(),
  primitive: z.string().min(1).max(V1_FIELD_BOUNDS.name).optional(),
});
export type V1Declaration = z.infer<typeof V1DeclarationSchema>;

export const V1ObjectStateDefSchema = z.object({
  kind: V1ObjectStateKindSchema,
  owner: z.string().min(1).max(V1_FIELD_BOUNDS.owner).optional(),
  independent: z.boolean().optional(),
  terminal: z.boolean().optional(),
});
export type V1ObjectStateDef = z.infer<typeof V1ObjectStateDefSchema>;

export const V1OpenReasonSchema = z
  .object({
    because: z
      .string()
      .max(V1_FIELD_BOUNDS.because)
      .refine((s) => s.trim().length > 0, { message: "open.because must be non-empty" }),
  })
  .strict();
export type V1OpenReason = z.infer<typeof V1OpenReasonSchema>;

export const V1EnvelopeRefusalSchema = z
  .object({
    code: z.string().min(1).max(V1_FIELD_BOUNDS.code),
    retryable: z.boolean().optional(),
  })
  .strict();
export type V1EnvelopeRefusal = z.infer<typeof V1EnvelopeRefusalSchema>;

export const V1NodeSchema = z
  .object({
    id: V1SrnSchema,
    kind: V1NodeKindSchema,
    name: z.string().min(1).max(V1_FIELD_BOUNDS.name),
    owner: z.string().min(1).max(V1_FIELD_BOUNDS.owner),
    declarations: z.array(V1DeclarationSchema).default([]),
    provenance: V1ProvenanceSchema,
    exposure: V1DoorExposureSchema.optional(),
    via: V1ViaSchema.optional(),
    accepts: z.array(V1ObjSrnSchema).optional(),
    returns: z.array(V1ObjSrnSchema).optional(),
    envelope: V1WireSrnSchema.optional(),
    guards: z.array(V1SrnSchema).optional(),
    open: V1OpenReasonSchema.optional(),
    impact_floor: V1ImpactFloorSchema.optional(),
    mints: z.array(V1ObjSrnSchema).optional(),
    states: z.record(z.string(), V1ObjectStateDefSchema).optional(),
    order: z.array(z.tuple([z.string().min(1), z.string().min(1)])).optional(),
    alias: z.string().min(1).max(V1_FIELD_BOUNDS.name).optional(),
    derived_from: z.array(V1SrnSchema).optional(),
    version: z.string().min(1).max(V1_FIELD_BOUNDS.name).optional(),
    refusals: z.array(V1EnvelopeRefusalSchema).optional(),
    probe: z.string().min(1).max(V1_FIELD_BOUNDS.probe).optional(),
    observed: z.boolean().optional(),
    env: V1EnvSlugSchema.optional(),
    observed_at: V1ObservedAtSchema.optional(),
    ttl_seconds: V1TtlSecondsSchema.optional(),
    stale: z.boolean().optional(),
    deploy_sha: V1DeployShaSchema.optional(),
  })
  .refine((n) => srnKind(n.id) === n.kind, {
    message: "node kind must match SRN scheme",
    path: ["kind"],
  })
  .refine((n) => n.refusals === undefined || n.kind === "wire", {
    message: "refusals may only appear on srn:wire nodes",
    path: ["refusals"],
  });
export type V1Node = z.infer<typeof V1NodeSchema>;

export const V1CallEdgeSchema = z
  .object({
    id: z.string().regex(/^calls:.+->.+$/).max(V1_FIELD_BOUNDS.srn * 2 + 16),
    type: z.literal("calls"),
    from: V1SrnSchema,
    to: V1SrnSchema,
    via: V1ViaSchema,
    in: z.array(V1ObjSrnSchema),
    out: z.array(V1ObjSrnSchema),
    envelope: V1WireSrnSchema.optional(),
    guards: z.array(V1SrnSchema).optional(),
    open: V1OpenReasonSchema.optional(),
    pin: z.string().min(1).max(V1_FIELD_BOUNDS.pin).optional(),
    trust_anchors: TrustAnchorExprSchema.nullable(),
    declarations: z.array(V1DeclarationSchema).default([]),
    provenance: V1ProvenanceSchema,
  })
  .refine((e) => e.id === `calls:${e.from}->${e.to}`, {
    message: "calls edge id must equal calls:<from>-><to>",
    path: ["id"],
  });
export type V1CallEdge = z.infer<typeof V1CallEdgeSchema>;

export const V1ReadEdgeSchema = z
  .object({
    id: z.string().regex(/^reads:.+->.+$/).max(V1_FIELD_BOUNDS.srn * 2 + 16),
    type: z.literal("reads"),
    from: V1SrnSchema,
    to: V1ReadTargetSrnSchema,
    required: z.boolean().optional(),
    declarations: z.array(V1DeclarationSchema).default([]),
    provenance: V1ProvenanceSchema,
  })
  .refine((e) => e.id === `reads:${e.from}->${e.to}`, {
    message: "reads edge id must equal reads:<from>-><to>",
    path: ["id"],
  });
export type V1ReadEdge = z.infer<typeof V1ReadEdgeSchema>;

export const V1EdgeSchema = z.union([V1CallEdgeSchema, V1ReadEdgeSchema]);
export type V1Edge = z.infer<typeof V1EdgeSchema>;

export const V1TransitionSchema = z.object({
  name: z.string().min(1).max(V1_FIELD_BOUNDS.name),
  owner: z.string().min(1).max(V1_FIELD_BOUNDS.owner),
  from: z.array(V1ObjSrnSchema),
  to: V1ObjSrnSchema,
  anchor: TrustAnchorExprSchema.nullable(),
  env: V1EnvSlugSchema.optional(),
  declarations: z.array(V1DeclarationSchema).default([]),
});
export type V1Transition = z.infer<typeof V1TransitionSchema>;

export const GraphV1Schema = z.object({
  schema_version: z.literal(SCHEMA_VERSION_V1),
  source: z.string().min(1).max(V1_FIELD_BOUNDS.source),
  generated_at: z.string().datetime(),
  nodes: z.array(V1NodeSchema),
  edges: z.array(V1EdgeSchema),
  transitions: z.array(V1TransitionSchema).default([]),
});
export type GraphV1 = z.infer<typeof GraphV1Schema>;

export const V1FindingSchema = z.object({
  gate: V1GateNameSchema,
  slug: V1FindingSlugSchema,
  tier: z.enum(["error", "warn"]),
  file: z.string().min(1),
  line: z.number().int().positive(),
  symbol: z.string().min(1),
  message: z.string().min(1),
  fix: z.string().min(1),
});
export type V1Finding = z.infer<typeof V1FindingSchema>;

export const V1AnchorObservationSchema = z.object({
  srn: V1AnchorSrnSchema,
  observed: z.boolean(),
  env: V1EnvSlugSchema.optional(),
  probe: z.string().min(1).max(V1_FIELD_BOUNDS.probe).optional(),
  observed_at: V1ObservedAtSchema.optional(),
  ttl_seconds: V1TtlSecondsSchema.optional(),
  stale: z.boolean().optional(),
  deploy_sha: V1DeployShaSchema.optional(),
});
export type V1AnchorObservation = z.infer<typeof V1AnchorObservationSchema>;

export const V1ObservationsSchema = z.object({
  anchors: z.array(V1AnchorObservationSchema).default([]),
  service_envs: z.record(z.string(), V1EnvSlugSchema).default({}),
});
export type V1Observations = z.infer<typeof V1ObservationsSchema>;
