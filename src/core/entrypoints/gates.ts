/**
 * G-Auth: fail-closed lint gates over the estate's external doors. Pure (zero I/O).
 *
 * - A Worker its wrangler config exposes publicly declares at least one door (`entry-undeclared`).
 * - Every door states `auth` and `principals` (`entry-auth-missing`): absent is never `none`.
 * - `none` says why and admits `anonymous` (`entry-auth-none-unjustified`).
 * - `delegated` names a verifier that terminates auth concretely (`entry-delegated-unverified`).
 * - A door's exposure is stated or derivable (`entry-exposure-missing`).
 * - A door is declared once, by its owning service, and never restates what is derived
 *   (`entry-door-duplicate`, `entry-host-unresolved`, `entry-derived-redundant`).
 */

import type { EntrySlug } from "../../contracts/errors";
import { serviceSrn } from "../../contracts/srn";
import type { LintFinding } from "../lint/checks";
import { concreteVerifiers, type ResolvedDoors } from "./doors";

export function checkEntrypoints(resolved: ResolvedDoors): LintFinding[] {
  const out: LintFinding[] = [];
  const add = (slug: EntrySlug, file: string, line: number, symbol: string, message: string) =>
    out.push({ severity: "error", slug, file, line, symbol, message });

  for (const s of resolved.unhosted) {
    add("entry-host-unresolved", s.file, s.line, s.symbol, `door ${s.door} sits in a file no service's discover.paths owns, so it has no host`);
  }

  const verifiers = concreteVerifiers(resolved.doors);
  const byId = new Map<string, typeof resolved.doors>();
  for (const d of resolved.doors) byId.set(d.id, [...(byId.get(d.id) ?? []), d]);

  for (const [id, group] of byId) {
    const descriptor = group.find((d) => d.source === "descriptor");
    for (const d of group) {
      if (d === group[0]) continue;
      if (d.source === "pragma" && descriptor) {
        add("entry-derived-redundant", d.file, d.line, d.symbol, `${id} is already declared by the descriptor at ${descriptor.file}:${descriptor.line} — delete the pragma`);
      } else {
        add("entry-door-duplicate", d.file, d.line, d.symbol, `${id} is declared twice (first at ${group[0]!.file}:${group[0]!.line}) — split it under another door name only when exposure, auth, principals or target differ`);
      }
    }
  }

  for (const d of resolved.doors) {
    const derived = resolved.exposure.get(d.host);
    if (d.exposure !== undefined && derived !== undefined && d.exposure === derived.exposure) {
      add("entry-derived-redundant", d.file, d.line, d.symbol, `${d.id} restates exposure ${d.exposure}, which ${derived.because} — delete \`exposure\``);
    }
    if (d.effective_exposure === undefined) {
      add("entry-exposure-missing", d.file, d.line, d.symbol, `${d.id} states no exposure and its host ${d.host} has no wrangler config to derive one — add \`exposure: public|webhook|binding\``);
    }
    if (d.auth === undefined || d.principals === undefined) {
      const missing = [d.auth === undefined ? "auth" : null, d.principals === undefined ? "principals" : null].filter(Boolean).join(" and ");
      add("entry-auth-missing", d.file, d.line, d.symbol, `${d.id} states no ${missing} — absent is never \`none\`; state how the door checks its caller and who may call it`);
    }
    for (const a of d.auth ?? []) {
      if (a.kind === "none") {
        if (!a.because?.trim()) {
          add("entry-auth-none-unjustified", d.file, d.line, d.symbol, `${d.id} has auth kind none without a \`because:\` — say why the door is open`);
        } else if (d.principals !== undefined && !d.principals.includes("anonymous")) {
          add("entry-auth-none-unjustified", d.file, d.line, d.symbol, `${d.id} has auth kind none but its principals (${d.principals.join(", ")}) omit anonymous — an open door admits anyone`);
        }
      }
      if (a.kind === "delegated") {
        if (a.verified_by === undefined) {
          add("entry-delegated-unverified", d.file, d.line, d.symbol, `${d.id} delegates auth without \`verified_by:\` — name the service that verifies the caller`);
        } else if (a.verified_by === serviceSrn(d.host)) {
          add("entry-delegated-unverified", d.file, d.line, d.symbol, `${d.id} delegates auth to its own host — state the concrete auth kind instead`);
        } else if (!verifiers.has(a.verified_by)) {
          add("entry-delegated-unverified", d.file, d.line, d.symbol, `${d.id} delegates auth to ${a.verified_by}, which declares no door with concrete (not delegated, not none) auth in this estate`);
        }
      }
    }
  }

  const hosts = new Set(resolved.doors.map((d) => d.host));
  for (const [service, e] of [...resolved.exposure].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (e.exposure !== "public" || hosts.has(service)) continue;
    add("entry-undeclared", e.file, 1, serviceSrn(service), `${service} is reachable from the internet (${e.because}) but declares no door — add a defineEntrypoint descriptor or @pragma:entry stating its auth and principals`);
  }
  return out;
}
