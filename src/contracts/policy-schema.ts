/**
 * Declarative boundary policy schema (`pragma.boundaries.yaml|yml|json|ts`).
 * Supports canonical `services` alongside backwards-compatible `workers` alias.
 */

import { z } from "zod";

export const ServicePolicySchema = z
  .object({
    context: z.string().min(1),
    vendors: z.array(z.string().min(1)).default([]),
    planned: z.string().min(1).optional(),
    isolatedFrom: z.array(z.string().min(1)).optional(),
    /** Event allowlists: the event kinds (or `srn:event:` SRNs) this service may emit and consume. */
    events: z
      .object({
        emits: z.array(z.string().min(1)).optional(),
        consumes: z.array(z.string().min(1)).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ServicePolicy = z.infer<typeof ServicePolicySchema>;

export const ForbiddenImportRuleSchema = z
  .object({
    /** Optional custom rule label for messaging (reported under `forbidden-import`). */
    name: z.string().min(1).optional(),
    /** Repo-relative source directory to scan (POSIX separators, e.g. `apps/web/src`). */
    sourceDir: z.string().min(1),
    /** Regex patterns matched against POSIX-normalized repo-relative resolved target paths. */
    forbiddenTargets: z.array(z.string().min(1)).min(1),
    /** Optional file extension regex filter (default: TS/JS `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`). */
    extensions: z.array(z.string().min(1)).optional(),
    /** Custom operator message explaining the boundary. */
    message: z.string().min(1).optional(),
  })
  .strict();
export type ForbiddenImportRule = z.infer<typeof ForbiddenImportRuleSchema>;

export const BoundaryPolicyInputSchema = z
  .object({
    /** Optional root estate service name excluded from `unknown-service` checks. */
    rootService: z.string().min(1).optional(),
    /** Resource prefixes excluded from external `vendor-edge` checks (default: `["cloudflare/"]`). */
    ignoreResourcePrefixes: z.array(z.string().min(1)).optional(),
    /** Canonical service boundary map. */
    services: z.record(z.string().min(1), ServicePolicySchema).optional(),
    /** Backwards-compatible alias for `services`. */
    workers: z.record(z.string().min(1), ServicePolicySchema).optional(),
    /** Allowed keys on edge/shared services (`service -> { KEY: reason }`). */
    edgeKeys: z.record(z.string().min(1), z.record(z.string().min(1), z.string())).default({}),
    /** Optional relative import boundary rules across directories. */
    forbiddenImports: z.array(ForbiddenImportRuleSchema).default([]),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.services === undefined && val.workers === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["services"],
        message: "policy must declare `services` (or `workers`)",
      });
    }
    if (val.services !== undefined && val.workers !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["workers"],
        message: "policy cannot declare both `services` and `workers` — use one key",
      });
    }
  });

export interface BoundaryPolicy {
  readonly rootService?: string;
  readonly ignoreResourcePrefixes: readonly string[];
  readonly services: Readonly<Record<string, ServicePolicy>>;
  readonly edgeKeys: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly forbiddenImports: readonly ForbiddenImportRule[];
}

export const DEFAULT_IGNORED_RESOURCE_PREFIXES: readonly string[] = ["cloudflare/"];

export function normalizeBoundaryPolicy(raw: unknown): BoundaryPolicy {
  const parsed = BoundaryPolicyInputSchema.parse(raw);
  return {
    ...(parsed.rootService !== undefined ? { rootService: parsed.rootService } : {}),
    ignoreResourcePrefixes: parsed.ignoreResourcePrefixes ?? DEFAULT_IGNORED_RESOURCE_PREFIXES,
    services: parsed.services ?? parsed.workers ?? {},
    edgeKeys: parsed.edgeKeys,
    forbiddenImports: parsed.forbiddenImports,
  };
}
