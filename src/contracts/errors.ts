/**
 * Closed error-slug vocabulary for `@sibylline-labs/pragma`.
 * Every slug listed here maps 1:1 to a `### <slug>` heading in `docs/ERRORS.md`.
 */

import { V1_FINDING_SLUGS, type V1FindingSlug } from "./v1/vocab";

export const SEAM_SLUGS = [
  "seam-marker-unlifted",
  "seam-line-comment",
  "seam-duplicate-marker",
  "seam-duplicate-key",
  "seam-srn-invalid",
  "seam-block-malformed",
  "seam-declared-twice",
] as const;
export type SeamSlug = (typeof SEAM_SLUGS)[number];

export const KEY_SLUGS = [
  "key-marker-unlifted",
  "key-line-comment",
  "key-duplicate-marker",
  "key-duplicate-key",
  "key-block-malformed",
  "key-srn-invalid",
  "key-enum-invalid",
  "key-alias-computed",
  "key-declared-twice",
  "key-unattributed",
  "key-consumed-by-on-plain",
  "key-ungoverned",
  "key-governed-elsewhere",
  "key-site-drift",
  "key-grant-unread",
  "key-undeclared",
] as const;
export type KeySlug = (typeof KEY_SLUGS)[number];

export const USES_SLUGS = [
  "uses-marker-unlifted",
  "uses-line-comment",
  "uses-duplicate-marker",
  "uses-duplicate-key",
  "uses-srn-invalid",
  "uses-block-malformed",
  "uses-declared-twice",
] as const;
export type UsesSlug = (typeof USES_SLUGS)[number];

export const EMITS_SLUGS = [
  "emits-marker-unlifted",
  "emits-line-comment",
  "emits-duplicate-marker",
  "emits-duplicate-key",
  "emits-block-malformed",
  "emits-event-invalid",
  "emits-duplicate-event",
  "emits-owner-unresolved",
  "emits-queue-invalid",
  "emits-unknown-event",
  "emits-queue-unbound",
  "emits-queue-declared-twice",
] as const;
export type EmitsSlug = (typeof EMITS_SLUGS)[number];

export const QUEUE_SLUGS = [
  "queue-marker-unlifted",
  "queue-line-comment",
  "queue-duplicate-marker",
  "queue-duplicate-key",
  "queue-block-malformed",
  "queue-name-invalid",
  "queue-producer-undeclared",
  "queue-consumer-undeclared",
  "queue-dlq-undeclared",
  "queue-consumer-unbound",
] as const;
export type QueueSlug = (typeof QUEUE_SLUGS)[number];

export const ACTS_SLUGS = [
  "acts-marker-unlifted",
  "acts-line-comment",
  "acts-duplicate-marker",
  "acts-duplicate-key",
  "acts-block-malformed",
  "acts-srn-invalid",
  "acts-owner-unresolved",
  "acts-object-unresolved",
  "acts-fail-open-unreasoned",
  "acts-restates-derived",
] as const;
export type ActsSlug = (typeof ACTS_SLUGS)[number];

export const CONSUMES_SLUGS = [
  "consumes-marker-unlifted",
  "consumes-line-comment",
  "consumes-duplicate-marker",
  "consumes-duplicate-key",
  "consumes-block-malformed",
  "consumes-transport-invalid",
  "consumes-kind-invalid",
] as const;
export type ConsumesSlug = (typeof CONSUMES_SLUGS)[number];

/** Event-flow gates: catalogue, completeness and liveness. */
export const EVENT_SLUGS = [
  "kind-catalogue-unreadable",
  "descriptor-unreadable",
  "event-uncatalogued",
  "emits-derived-redundant",
  "consumes-derived-redundant",
  "queue-messages-missing",
  "event-unemitted",
  "event-archive-only",
] as const;
export type EventSlug = (typeof EVENT_SLUGS)[number];

/** External doors (`@pragma:entry`, `defineEntrypoint`): authoring and the G-Auth gates. */
export const ENTRY_SLUGS = [
  "entry-marker-unlifted",
  "entry-line-comment",
  "entry-duplicate-marker",
  "entry-duplicate-key",
  "entry-block-malformed",
  "entry-vocab-unknown",
  "entry-srn-invalid",
  "entry-auth-missing",
  "entry-auth-none-unjustified",
  "entry-delegated-unverified",
  "entry-exposure-missing",
  "entry-host-unresolved",
  "entry-door-duplicate",
  "entry-derived-redundant",
  "entry-undeclared",
] as const;
export type EntrySlug = (typeof ENTRY_SLUGS)[number];

export type PragmaSlug = SeamSlug | KeySlug | UsesSlug | EmitsSlug | QueueSlug | ActsSlug | ConsumesSlug | EntrySlug;

export const GRAPH_TARGET_SLUGS = [
  "graph-target-invalid",
  "graph-target-conflict",
  "graph-target-unknown-id",
  "graph-target-orphan-edge",
  "graph-target-dangling-endpoint",
  "graph-target-baseline-drift",
  "graph-gate-render-conflict",
] as const;
export type GraphTargetSlug = (typeof GRAPH_TARGET_SLUGS)[number];

export const BOUNDARY_RULES = [
  "edge-key",
  "vendor-edge",
  "unknown-service",
  "stale-allow",
  "planned-present",
  "isolated-call",
  "delta-unapplied",
  "delta-unchecked",
  "forbidden-import",
  "event-edge",
  "auth-weakened",
  "principal-widened",
  "delegated-dangling",
  "exposure-widened",
] as const;
export type BoundaryRule = (typeof BOUNDARY_RULES)[number];

export const POLICY_SLUGS = ["policy-invalid", "policy-not-found"] as const;
export type PolicySlug = (typeof POLICY_SLUGS)[number];

export const RUNTIME_SLUGS = [
  "manifest-invalid",
  "manifest-ambiguous",
  "manifest-not-found",
  "wrangler-invalid",
  "scanner-missing",
  "scanner-failed",
  "push-url-missing",
  "push-failed",
  "verbose-fetch-set",
  "cli-usage",
] as const;
export type RuntimeSlug = (typeof RUNTIME_SLUGS)[number];

export type ErrorSlug =
  | PragmaSlug
  | EventSlug
  | GraphTargetSlug
  | BoundaryRule
  | PolicySlug
  | RuntimeSlug
  | V1FindingSlug;

export const ALL_ERROR_SLUGS: readonly ErrorSlug[] = [
  ...SEAM_SLUGS,
  ...KEY_SLUGS,
  ...USES_SLUGS,
  ...EMITS_SLUGS,
  ...QUEUE_SLUGS,
  ...ACTS_SLUGS,
  ...CONSUMES_SLUGS,
  ...ENTRY_SLUGS,
  ...EVENT_SLUGS,
  ...GRAPH_TARGET_SLUGS,
  ...BOUNDARY_RULES,
  ...POLICY_SLUGS,
  ...RUNTIME_SLUGS,
  ...V1_FINDING_SLUGS,
];

export interface PragmaFailure<TSlug extends ErrorSlug = ErrorSlug> {
  readonly slug: TSlug;
  readonly what: string;
  readonly fix?: string;
}

export class PragmaCliError<TSlug extends ErrorSlug = ErrorSlug> extends Error {
  constructor(readonly failure: PragmaFailure<TSlug>) {
    super(failure.what);
    this.name = "PragmaCliError";
  }

  get slug(): TSlug {
    return this.failure.slug;
  }
}

/** Strips ANSI escapes and control bytes from operator-facing strings. */
export function sanitizeDisplay(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: deliberate control-byte sanitization
  return text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "?");
}

/** Deterministic UTF-16 codepoint comparator (independent of OS locale). */
export function compareCodepoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
