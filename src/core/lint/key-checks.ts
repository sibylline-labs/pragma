/**
 * Estate-level key lint checks: attribution, double-declaration, plain-key
 * consumed_by warning, manifest drift, root/leaf conflict, unread secret grant,
 * and undeclared binding sites (`key-undeclared`).
 */

import type { LoadedManifest } from "../../contracts/manifest-schema";
import { owningService, readersOfFile, type ServiceScope } from "../graph/read-scope";
import type { LiftedPragmas } from "../pragma/index";
import type { LintFinding } from "./checks";

export function checkEstateKeys(
  findings: LintFinding[],
  manifests: readonly LoadedManifest[],
  lifted: LiftedPragmas,
  scopes: readonly ServiceScope[],
): void {
  const rootDoc = manifests.find((m) => m.isRoot);
  const byService = new Map(manifests.map((m) => [m.manifest.service, m]));
  const leafServices = new Set(manifests.filter((m) => !m.isRoot).map((m) => m.manifest.service));

  const seenByOwnerKey = new Map<string, { file: string; line: number }>();
  const declaredKeys = new Set<string>();
  const ungovernedKeys = new Set<string>();

  for (const m of manifests) {
    for (const k of Object.keys(m.manifest.keys ?? {})) declaredKeys.add(k);
    for (const u of m.manifest.ungoverned ?? []) ungovernedKeys.add(u);
    for (const u of m.manifest.discover?.ungoverned ?? []) ungovernedKeys.add(u);
  }

  for (const k of lifted.keys) {
    declaredKeys.add(k.key);
    const svc = owningService(k.file, scopes);
    if (svc === null) {
      findings.push({
        severity: "error",
        slug: "key-unattributed",
        file: k.file,
        line: k.marker_line,
        symbol: k.symbol,
        message: `key \`${k.key}\` is not covered by any manifest's discover.paths`,
      });
      continue;
    }

    const dedupeKey = `${svc}\x00${k.key}`;
    const prev = seenByOwnerKey.get(dedupeKey);
    if (prev) {
      findings.push({
        severity: "error",
        slug: "key-declared-twice",
        file: k.file,
        line: k.marker_line,
        symbol: k.symbol,
        message: `key \`${k.key}\` for service ${svc} already declared at ${prev.file}:${prev.line}`,
      });
    } else {
      seenByOwnerKey.set(dedupeKey, { file: k.file, line: k.marker_line });
    }

    if (k.type !== "secret" && k.consumed_by !== undefined && k.consumed_by.length > 0) {
      findings.push({
        severity: "warning",
        slug: "key-consumed-by-on-plain",
        file: k.file,
        line: k.marker_line,
        symbol: k.symbol,
        message: `\`consumed_by\` on ${k.type} key \`${k.key}\` is ignored — plain/tf consumers are derived automatically`,
      });
    }

    const doc = byService.get(svc);
    const manifestEntry = doc?.manifest.keys?.[k.key];
    if (manifestEntry) {
      if (manifestEntry.type && manifestEntry.type !== k.type) {
        findings.push({
          severity: "error",
          slug: "key-site-drift",
          file: k.file,
          line: k.marker_line,
          symbol: k.symbol,
          message: `key \`${k.key}\` has type \`${k.type}\` in code but \`${manifestEntry.type}\` in ${doc.file}`,
        });
      }
      if (manifestEntry.srn && k.srn && manifestEntry.srn !== k.srn) {
        findings.push({
          severity: "error",
          slug: "key-site-drift",
          file: k.file,
          line: k.marker_line,
          symbol: k.symbol,
          message: `key \`${k.key}\` has srn \`${k.srn}\` in code but \`${manifestEntry.srn}\` in ${doc.file}`,
        });
      }
    }

    if (rootDoc && !doc?.isRoot && rootDoc.manifest.keys && Object.hasOwn(rootDoc.manifest.keys, k.key)) {
      findings.push({
        severity: "error",
        slug: "key-governed-elsewhere",
        file: k.file,
        line: k.marker_line,
        symbol: k.symbol,
        message: `key \`${k.key}\` belongs to leaf ${svc} but is still listed on root ${rootDoc.file}`,
      });
    }

    if (k.type === "secret" && k.consumed_by) {
      const allowedReaders = new Set([svc, ...readersOfFile(k.file, svc, scopes)]);
      for (const srn of k.consumed_by) {
        if (!srn.startsWith("srn:service:")) continue;
        const target = srn.slice("srn:service:".length);
        if (leafServices.has(target) && !allowedReaders.has(target)) {
          findings.push({
            severity: "error",
            slug: "key-grant-unread",
            file: k.file,
            line: k.marker_line,
            symbol: k.symbol,
            message: `secret \`${k.key}\` grants ${srn}, which neither owns nor reads ${k.file}`,
          });
        }
      }
    }
  }

  for (const site of lifted.key_sites) {
    if (declaredKeys.has(site.key) || ungovernedKeys.has(site.key)) continue;
    const svc = owningService(site.file, scopes);
    if (svc === null) continue;
    findings.push({
      severity: "error",
      slug: "key-undeclared",
      file: site.file,
      line: site.line,
      symbol: site.symbol,
      message: `env key \`${site.key}\` bound at ${site.symbol} has no @pragma:key, manifest keys: entry, or ungoverned: exemption`,
    });
  }
}
