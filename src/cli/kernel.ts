/** Connects the `pragma.ts` kernel to the CLI commands and the GitHub Action. */

import { PragmaCliError } from "../contracts/errors";
import type { GraphV1, V1Finding, V1Observations } from "../contracts/index";
import type { AstGrepHit } from "../core/v2/verify/ast-grep";
import { checkV2Change, verifyV2, type V2Workspace, type VerifyV2Result } from "../core/index";
import { isWithin } from "../core/v2/paths";

/** Is a finding in the directories `--only` names? Everything is when it names none. */
export function withinOnly(onlyDirs: readonly string[] | undefined): (x: { readonly file: string }) => boolean {
  const dirs = (onlyDirs ?? []).map((d) => d.replace(/^\.?\/+|\/+$/g, ""));
  return (x) => dirs.length === 0 || dirs.some((d) => isWithin(x.file, d));
}

/** Leaves out an unreadable Worker config the kernel already reports. */
export function unreportedByKernel(ws: V2Workspace, findings: readonly V1Finding[]): V1Finding[] {
  return findings.filter((f) => f.slug !== "wrangler-invalid" || !ws.infraProblems.some((p) => p.file === f.file));
}

/** `--only` narrows what is reported. Reading stays repository-wide, since rules cascade. */
function limitTo(result: VerifyV2Result, onlyDirs: readonly string[] | undefined): VerifyV2Result {
  if (!onlyDirs?.length) return result;
  const keep = withinOnly(onlyDirs);
  return {
    ...result,
    findings: result.findings.filter(keep),
    errors: result.errors.filter(keep),
    warnings: result.warnings.filter(keep),
    overrides: result.overrides.filter(keep),
  };
}

export function lintKernel(
  ws: V2Workspace,
  opts: { readonly observations?: V1Observations; readonly onlyDirs?: readonly string[]; readonly astGrepHits?: readonly AstGrepHit[]; readonly graph?: GraphV1 },
): VerifyV2Result {
  return limitTo(verifyV2(ws, { observations: opts.observations, astGrepHits: opts.astGrepHits, graph: opts.graph }), opts.onlyDirs);
}

export function checkKernel(head: V2Workspace, base: V2Workspace | null, onlyDirs?: readonly string[]): VerifyV2Result {
  return limitTo(checkV2Change(head, base), onlyDirs);
}

/** For commands that render and do not report findings: a graph built past a YAML manifest would be wrong. */
export function refuseYamlManifests(ws: V2Workspace): void {
  if (ws.yamlManifests.length === 0) return;
  throw new PragmaCliError({
    slug: "yaml-manifest-deprecated",
    what: `YAML manifests are no longer read: ${ws.yamlManifests.join(", ")}`,
    fix: "delete each one and declare its service with defineService in a pragma.ts beside it",
  });
}
