/**
 * Pure Zod schemas for cross-repo object-scoped pin verification caches.
 * Supports offline `unchanged-at-pin` proofs locally and strict fail-closed
 * checks in CI without performing network I/O inside `src/core/`.
 */

import { z } from "zod";
import { V1_FIELD_BOUNDS, V1ObjSrnSchema, V1SrnSchema, V1WireSrnSchema } from "./vocab";

export const V1_PIN_STATUSES = ["pinned", "unchanged-at-pin", "unmeasured", "unpinned"] as const;
export const V1PinStatusSchema = z.enum(V1_PIN_STATUSES);
export type V1PinStatus = z.infer<typeof V1PinStatusSchema>;

export const V1PinObjectHashSchema = z
  .object({
    /** Current cached SHA-256 digest of the referenced object definition. */
    sha256: z.string().regex(/^[0-9a-f]{64}$/i, { message: "expected 64-hex sha256" }),
    /** Digest captured at the pinned ref; equal digests prove object unchanged-at-pin. */
    pinned_sha256: z.string().regex(/^[0-9a-f]{64}$/i, { message: "expected 64-hex sha256" }),
  })
  .strict();
export type V1PinObjectHash = z.infer<typeof V1PinObjectHashSchema>;

export const V1PinCacheEntrySchema = z
  .object({
    door: V1SrnSchema,
    pin: z.string().min(1).max(V1_FIELD_BOUNDS.pin),
    /** True when the remote pin was freshly fetched; false when degraded/offline. */
    reachable: z.boolean().default(false),
    accepts: z.array(V1ObjSrnSchema).optional(),
    returns: z.array(V1ObjSrnSchema).optional(),
    envelope: V1WireSrnSchema.optional(),
    /** Object-scoped SHA-256 cache keyed by unversioned or versioned object SRN. */
    objects: z.record(z.string(), V1PinObjectHashSchema).default({}),
  })
  .strict();
export type V1PinCacheEntry = z.infer<typeof V1PinCacheEntrySchema>;

export const V1PinCacheSchema = z.object({
  entries: z.array(V1PinCacheEntrySchema).default([]),
});
export type V1PinCache = z.infer<typeof V1PinCacheSchema>;

export interface V1EdgePinStatus {
  readonly edgeId: string;
  readonly door: string;
  readonly pin?: string;
  readonly status: V1PinStatus;
  readonly detail: string;
}
