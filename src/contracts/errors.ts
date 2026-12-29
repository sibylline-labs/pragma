/**
 * Closed error-slug vocabulary for `@sibylline-labs/pragma`.
 * Every slug listed here maps 1:1 to a `### <slug>` heading in `docs/ERRORS.md`.
 */

import { V2_FINDING_SLUGS, type V2NewSlug } from "./v2/findings";
import { V1_FINDING_SLUGS, type V1FindingSlug } from "./vocab";
import { WORKFLOW_FINDING_SLUGS, type WorkflowFindingSlug } from "./workflows";

/** Operator-facing runtime failures the CLI and adapters raise outside the six gates. */
export const RUNTIME_SLUGS = ["wrangler-invalid", "verbose-fetch-set", "ast-grep-failed"] as const;
export type RuntimeSlug = (typeof RUNTIME_SLUGS)[number];

export type ErrorSlug = RuntimeSlug | V1FindingSlug | V2NewSlug | WorkflowFindingSlug;

/** Every slug with a `### <slug>` heading in `docs/ERRORS.md` (1:1). */
export const ALL_ERROR_SLUGS: readonly ErrorSlug[] = [
  ...RUNTIME_SLUGS, ...V1_FINDING_SLUGS, ...V2_FINDING_SLUGS, ...WORKFLOW_FINDING_SLUGS,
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
