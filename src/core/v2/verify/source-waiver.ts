/** `// @pragma-allow` for the source-scanner findings that are raised outside the `pragma.ts` kernel. */

import type { V1Finding } from "../../../contracts/index";
import type { V2Finding, V2OverrideRecord } from "../../../contracts/v2/findings";
import type { AllowComment, V2Workspace } from "../ir";
import { isWithin } from "../paths";
import { VerifyContext } from "./context";
import { SOURCE_SLUG, unusedAllow, unusedSourceAllows } from "./waivers";

export interface SourceWaiverResult {
  readonly findings: readonly V1Finding[];
  readonly overrides: readonly V2OverrideRecord[];
  /** Comments for the slug that matched none of `findings`, which must cover the whole repository or be narrowed alike. */
  readonly unused: readonly V2Finding[];
}

/**
 * Downgrades a `boundary-raw-transport` finding whose line (or the line above) carries an allow
 * comment. The deepest owning service and every enclosing zone must permit overrides; a file no
 * service owns cannot be waived.
 */
export function waiveSourceFindings(ws: V2Workspace, findings: readonly V1Finding[]): SourceWaiverResult {
  const ctx = new VerifyContext(ws, undefined, 0);
  const overrides = new Map<string, V2OverrideRecord>();
  const used = new Set<AllowComment>();
  const judged = findings.map((finding): V1Finding => {
    if (finding.slug !== SOURCE_SLUG) return finding;
    const allow = ws.allows.find((a) =>
      a.file === finding.file && a.slug === finding.slug && (a.line === finding.line || a.line === finding.line - 1));
    if (!allow) return finding;
    used.add(allow);
    const owner = ctx.services
      .filter((s) => isWithin(finding.file, s.service.dir))
      .sort((a, b) => a.service.dir.length - b.service.dir.length)
      .pop();
    const honoured = owner?.mode === "warn-and-log" &&
      [...ctx.zones.values()].every((z) => !isWithin(finding.file, z.zone.dir) || z.mode === "warn-and-log");
    overrides.set(`${allow.file}:${allow.line}`, {
      slug: SOURCE_SLUG, service: owner?.service.name ?? "", file: allow.file, line: allow.line, reason: allow.reason, honoured,
    });
    return honoured
      ? { ...finding, tier: "warn", message: `${finding.message} [allowed: ${allow.reason}]` }
      : { ...finding, message: `${finding.message} [@pragma-allow refused here]` };
  });
  for (const a of unusedSourceAllows(ws, used)) ctx.warn(unusedAllow(ws, a), a);
  return { findings: judged, overrides: [...overrides.values()], unused: ctx.results().findings.filter((f) => f.slug === "pragma-allow-unused") };
}
