/** G-Manifest: `@pragma-allow` comments that match no finding, and would silence the next one of their slug. */

import type { AllowComment, V2Workspace } from "../ir";
import { isWithin } from "../paths";
import type { VerifyContext } from "./context";

/** Judged by `waiveSourceFindings`, since the source scanner raises it outside this kernel. */
export const SOURCE_SLUG = "boundary-raw-transport";

/** What a run was given. A gate that did not run says nothing about the comments on its findings. */
export interface WaiverInputs {
  readonly graph?: unknown;
  readonly astGrepHits?: unknown;
  readonly base?: unknown;
  readonly observations?: unknown;
}

const NEEDS: Readonly<Record<string, keyof WaiverInputs>> = {
  "arch-ast-rule-violation": "astGrepHits",
  "finance-authority-widened": "base",
  "finance-anchor-frozen": "observations",
};

/** A file that cannot be read was not checked, so its comments are not judged either. */
function unread(ws: V2Workspace, file: string): boolean {
  return ws.sources.some((s) => s.path === file && s.toks === null);
}

export function unusedAllow(ws: V2Workspace, a: AllowComment) {
  const owner = ws.services.filter((s) => isWithin(a.file, s.dir)).sort((x, y) => x.dir.length - y.dir.length).pop();
  return {
    gate: "G-Manifest", slug: "pragma-allow-unused", service: owner?.name ?? "estate", symbol: a.slug,
    message: `'@pragma-allow ${a.slug}' matches no finding on its line or the line below it`,
  } as const;
}

export function verifyWaivers(ctx: VerifyContext, inputs: WaiverInputs): void {
  if (!inputs.graph) return;
  for (const a of ctx.ws.allows) {
    const needs = Object.hasOwn(NEEDS, a.slug) ? NEEDS[a.slug] : undefined;
    if (a.slug === SOURCE_SLUG || ctx.matched(a) || (needs && !inputs[needs]) || unread(ctx.ws, a.file)) continue;
    ctx.warn(unusedAllow(ctx.ws, a), a);
  }
}

/** Unused comments for the source scanner's slug. `used` holds the ones its findings matched. */
export function unusedSourceAllows(ws: V2Workspace, used: ReadonlySet<AllowComment>): readonly AllowComment[] {
  return ws.allows.filter((a) => a.slug === SOURCE_SLUG && !used.has(a) && !unread(ws, a.file));
}
