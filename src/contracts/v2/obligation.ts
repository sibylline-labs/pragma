/**
 * `pragma-dst-obligation@1`: a simulation-test obligation the linter derives from
 * declarations. Pragma only emits these; a separate runner discharges them and a CI
 * gate matches results by `obligationId`.
 */

import { z } from "zod";
import { sha256Hex } from "./sha256";

export const DST_OBLIGATION_SCHEMA = "pragma-dst-obligation@1" as const;

export const DST_OBLIGATION_KINDS = [
  "value-conservation",
  "private-field-non-interference",
  "mandate-concurrency-no-overspend",
  "envoy-actor-turn-fencing",
  "errand-idempotent-crash-recovery",
  "custody-taint-and-injection-containment",
] as const;
export type DstObligationKind = (typeof DST_OBLIGATION_KINDS)[number];

export const DST_MIN_SEEDS_CI = 250;
export const DST_MIN_SEEDS_NIGHTLY = 10_000;

/**
 * SHA-256 over `kind + "\n" + service + "\n" + subject`, the encoding the simulation runner
 * recomputes. File paths and lines stay out, so moving a declaration keeps its id and any
 * regression seeds pinned to it.
 */
export function dstObligationId(kind: DstObligationKind, service: string, subject: string): string {
  return sha256Hex(`${kind}\n${service}\n${subject}`);
}

export const V2DstObligationSchema = z
  .object({
    schema: z.literal(DST_OBLIGATION_SCHEMA),
    obligationId: z.string().regex(/^[0-9a-f]{64}$/),
    kind: z.enum(DST_OBLIGATION_KINDS),
    service: z.string().min(1),
    subject: z.string().min(1),
    minSeedsCi: z.number().int().positive(),
    minSeedsNightly: z.number().int().positive(),
  })
  .strict()
  .readonly()
  .refine((o) => o.obligationId === dstObligationId(o.kind, o.service, o.subject), {
    message: "obligationId does not match (kind, service, subject)",
  });
export type V2DstObligation = z.infer<typeof V2DstObligationSchema>;

export function makeDstObligation(kind: DstObligationKind, service: string, subject: string): V2DstObligation {
  return {
    schema: DST_OBLIGATION_SCHEMA,
    obligationId: dstObligationId(kind, service, subject),
    kind,
    service,
    subject,
    minSeedsCi: DST_MIN_SEEDS_CI,
    minSeedsNightly: DST_MIN_SEEDS_NIGHTLY,
  };
}
