/**
 * Closed vocabularies, field bounds, and scalar SRN schemas for pragma 1.0.0-alpha1.
 * Owned by `@sibylline-labs/pragma`; downstream mirrors synchronize from this module.
 */

import { z } from "zod";
import { isAnchorSrn, isSrnKind, isValidSrn, V1_SRN_KINDS, V1_SRN_MAX_LENGTH } from "./srn";

export const SCHEMA_VERSION_V1 = "1.0.0-alpha1" as const;

export const V1_FIELD_BOUNDS = {
  srn: V1_SRN_MAX_LENGTH,
  name: 128,
  owner: 128,
  source: 256,
  because: 512,
  probe: 256,
  pin: 128,
  code: 128,
  env: 64,
  symbol: 256,
  path: 512,
} as const;

export const V1_ENV_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const V1EnvSlugSchema = z.string().regex(V1_ENV_SLUG_RE, {
  message: "environment slug must match ^[a-z0-9][a-z0-9._-]{0,63}$",
});
export type V1EnvSlug = z.infer<typeof V1EnvSlugSchema>;

export const V1SrnSchema = z.string().max(V1_FIELD_BOUNDS.srn).refine(isValidSrn, { message: "invalid v1 SRN" });
export const V1ObjSrnSchema = z
  .string()
  .max(V1_FIELD_BOUNDS.srn)
  .refine((s) => isSrnKind(s, "obj"), { message: "expected srn:obj:..." });
export const V1WireSrnSchema = z
  .string()
  .max(V1_FIELD_BOUNDS.srn)
  .refine((s) => isSrnKind(s, "wire"), { message: "expected srn:wire:..." });
export const V1AnchorSrnSchema = z.string().max(V1_FIELD_BOUNDS.srn).refine(isAnchorSrn, {
  message: "trust anchor leaf must be srn:secret:... or srn:res:...",
});
export const V1ReadTargetSrnSchema = z
  .string()
  .max(V1_FIELD_BOUNDS.srn)
  .refine((s) => isSrnKind(s, "secret") || isSrnKind(s, "flag") || isSrnKind(s, "config"), {
    message: "reads edge target must be srn:secret, srn:flag, or srn:config",
  });

export const V1_NODE_KINDS = V1_SRN_KINDS;
export const V1NodeKindSchema = z.enum(V1_NODE_KINDS);
export type V1NodeKind = z.infer<typeof V1NodeKindSchema>;

export const V1_EDGE_TYPES = ["calls", "reads"] as const;
export const V1EdgeTypeSchema = z.enum(V1_EDGE_TYPES);
export type V1EdgeType = z.infer<typeof V1EdgeTypeSchema>;

export const V1_PROVENANCES = ["derived", "authored"] as const;
export const V1ProvenanceSchema = z.enum(V1_PROVENANCES);
export type V1Provenance = z.infer<typeof V1ProvenanceSchema>;

export const V1_DOOR_EXPOSURES = ["public", "webhook", "binding", "queue", "cron"] as const;
export const V1DoorExposureSchema = z.enum(V1_DOOR_EXPOSURES);
export type V1DoorExposure = z.infer<typeof V1DoorExposureSchema>;

export const V1_IMPACT_FLOORS = ["U0", "U1", "U2", "U3"] as const;
export const V1ImpactFloorSchema = z.enum(V1_IMPACT_FLOORS);
export type V1ImpactFloor = z.infer<typeof V1ImpactFloorSchema>;

export const V1_KNOWN_VIAS = ["binding", "https", "queue:push", "queue:pull", "ws", "cron"] as const;
export const KNOWN_VIAS = V1_KNOWN_VIAS;
export const V1ViaSchema = z.enum(V1_KNOWN_VIAS);
export type V1KnownVia = z.infer<typeof V1ViaSchema>;

export const V1_OBJECT_STATE_KINDS = ["entry", "minted"] as const;
export const V1ObjectStateKindSchema = z.enum(V1_OBJECT_STATE_KINDS);
export type V1ObjectStateKind = z.infer<typeof V1ObjectStateKindSchema>;

export const V1_GATE_NAMES = [
  "G-Boundary",
  "G-Mint",
  "G-Trust",
  "G-Contract",
  "G-Posture",
  "G-Coherence",
] as const;
export const V1GateNameSchema = z.enum(V1_GATE_NAMES);
export type V1GateName = z.infer<typeof V1GateNameSchema>;

export const V1_FINDING_SLUGS = [
  "boundary-raw-transport",
  "boundary-type-missing",
  "obj-type-unresolvable",
  "via-config-mismatch",
  "mint-owner-violation",
  "mint-unanchored",
  "anchor-unprobed",
  "trust-unanchored-path",
  "trust-anchor-unobserved",
  "trust-self-forgeable",
  "contract-target-missing",
  "contract-in-mismatch",
  "contract-out-mismatch",
  "contract-version-mismatch",
  "contract-envelope-mismatch",
  "contract-pin-unmeasured",
  "posture-trust-lost",
  "posture-state-widened",
  "posture-guard-removed",
  "posture-new-unanchored-path",
  "posture-open-unjustified",
  "posture-exposure-widened",
  "obj-state-orphaned",
  "derived-param-missing",
  "env-anchor-mismatch",
] as const;
export const V1FindingSlugSchema = z.enum(V1_FINDING_SLUGS);
export type V1FindingSlug = z.infer<typeof V1FindingSlugSchema>;
