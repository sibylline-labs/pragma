/** Runs every `pragma.ts` gate over a parsed workspace. Zero I/O. */

import type { GraphV1, V1Observations } from "../../../contracts/index";
import type { V2Finding, V2OverrideRecord } from "../../../contracts/v2/findings";
import type { V2DstObligation } from "../../../contracts/v2/obligation";
import type { V2Workspace } from "../ir";
import { verifyAstGrep, type AstGrepHit } from "./ast-grep";
import { verifyAuthority, verifyAuthorityMonotonic } from "./authority";
import { VerifyContext } from "./context";
import { verifyHandlers } from "./handlers";
import { verifyIngressRules } from "./ingress";
import { verifyManifest, verifyResolved } from "./manifest";
import { collectObligations } from "./obligations";
import { verifyDurableReconcile, verifyReconcile } from "./reconcile";
import { verifyOwnership } from "./ownership";
import { verifySecurity } from "./security";
import { verifySources } from "./source-rules";
import { verifyTopology } from "./topology";
import { verifyWaivers } from "./waivers";

export { waiveSourceFindings, type SourceWaiverResult } from "./source-waiver";

export interface VerifyV2Options {
  readonly observations?: V1Observations;
  /** The same repository at the base ref, for checks on what a change removes. */
  readonly base?: V2Workspace;
  /** Defaults to the current time. */
  readonly nowMs?: number;
  /** Matches of the ast-grep rules `astGrepPlan` listed, run by the host. */
  readonly astGrepHits?: readonly AstGrepHit[];
  /**
   * What the source reaches, as a graph assembled from source or a saved target. With it, each
   * service's vendors, clients and keys are compared with its declarations and judged by its archetype.
   */
  readonly graph?: GraphV1;
}

export interface VerifyV2Result {
  readonly findings: readonly V2Finding[];
  readonly errors: readonly V2Finding[];
  readonly warnings: readonly V2Finding[];
  readonly overrides: readonly V2OverrideRecord[];
  readonly obligations: readonly V2DstObligation[];
}

function result(ctx: VerifyContext, opts: VerifyV2Options = {}): VerifyV2Result {
  const obligations = collectObligations(ctx);
  verifyResolved(ctx);
  verifyWaivers(ctx, opts);
  const { findings, overrides } = ctx.results();
  return {
    findings, overrides, obligations,
    errors: findings.filter((f) => f.tier === "error"),
    warnings: findings.filter((f) => f.tier === "warn"),
  };
}

export function verifyV2(ws: V2Workspace, opts: VerifyV2Options = {}): VerifyV2Result {
  const ctx = new VerifyContext(ws, opts.observations, opts.nowMs ?? Date.now(), opts.graph);
  verifyManifest(ctx);
  verifyTopology(ctx);
  verifyIngressRules(ctx);
  if (opts.graph) verifyReconcile(ctx);
  verifyDurableReconcile(ctx);
  verifyOwnership(ctx);
  verifyHandlers(ctx);
  verifyAuthority(ctx);
  verifySecurity(ctx);
  verifySources(ctx);
  if (opts.astGrepHits) verifyAstGrep(ctx, opts.astGrepHits);
  if (opts.base) verifyAuthorityMonotonic(ctx, opts.base);
  return result(ctx, opts);
}

/**
 * What a change is judged on against its base: readable, resolvable declarations (an
 * unread one would drop out of `obligations`) and authority that has not widened.
 */
export function checkV2Change(head: V2Workspace, base: V2Workspace | null): VerifyV2Result {
  const ctx = new VerifyContext(head, undefined, 0);
  verifyManifest(ctx);
  if (base) verifyAuthorityMonotonic(ctx, base);
  return result(ctx);
}
