/** Boundary checks for credential, admin, sunset and private-field mistakes. */

import type { ServiceFacts, VerifyContext } from "./context";

/** `<domain>:<permission>`. Wildcard and default domains, and SRNs, are not domain-scoped. */
const DOMAIN_GUARD_RE = /^(?!(?:default|global|srn|\*):)[^:\s]+:[^:\s]/;

/** A path into a private field reveals it as much as the field itself does. */
const exposes = (field: string, hidden: string): boolean => field === hidden || field.startsWith(`${hidden}.`);

function verifyDoors(ctx: VerifyContext, { service, mode }: ServiceFacts): void {
  for (const d of service.doors) {
    const guards = d.guards ?? [];
    if (d.admin && !guards.some((g) => DOMAIN_GUARD_RE.test(g))) {
      ctx.emit({
        gate: "G-Authority", slug: "sec-default-admin-inherited", service: service.name, symbol: d.key,
        message: `admin door '${d.door}' has no domain-scoped guard (guards: ${guards.join(", ") || "none"})`,
      }, d, mode);
    }
    if (d.deprecated && ctx.nowMs >= Date.parse(d.deprecated.sunsetBefore)) {
      ctx.emit({
        gate: "G-Archetype", slug: "sec-deprecated-door-expired", service: service.name, symbol: d.key,
        message: `deprecated door '${d.door}' is past its sunset '${d.deprecated.sunsetBefore}'`,
      }, d, mode);
    }
    const object = d.queryObject && ctx.resolver.object(d.queryObject, d, d.key);
    if (!object) continue;
    const queryable = [...new Set([...(d.filterableFields ?? []), ...(d.sortableFields ?? [])])];
    for (const field of queryable.filter((f) => object.privateFields?.some((p) => exposes(f, p)))) {
      ctx.emit({
        gate: "G-Custody", slug: "sec-private-field-queryable", service: service.name, symbol: d.key,
        message: `door '${d.door}' can filter or sort by '${field}', a private field of '${object.id}'`,
      }, d, mode);
    }
  }
}

export function verifySecurity(ctx: VerifyContext): void {
  for (const s of ctx.services) {
    verifyDoors(ctx, s);
    for (const c of s.service.clients) {
      if (!c.dynamicHost || !c.serviceIdentity) continue;
      // Never overridable: the credential leaves the estate on the first request.
      ctx.emit({
        gate: "G-Custody", slug: "sec-dynamic-host-credential", service: s.service.name, symbol: c.key,
        message: `client '${c.key}' sends service credentials to a host taken from user input`,
      }, c, "deny");
    }
  }
}
