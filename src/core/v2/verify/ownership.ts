/** G-Ownership, G-Custody and G-Entrypoint: who owns state, who may hold it, who may bind it. */

import { logicalWranglerName } from "../../parse/wrangler-facts";
import type { InfraUnit, ParsedDoor } from "../ir";
import type { ServiceFacts, VerifyContext } from "./context";
import { targetServiceOf } from "./topology";

function verifyOwners(ctx: VerifyContext, { service, objects }: ServiceFacts): void {
  for (const o of objects) {
    const owner = ctx.objectOwners.get(o.id);
    if (owner === undefined) ctx.objectOwners.set(o.id, service.name);
    else if (owner !== service.name) {
      ctx.emit({
        gate: "G-Ownership", slug: "arch-ownership-conflict", service: service.name, symbol: o.symbol,
        message: `'${o.id}' is owned by both '${owner}' and '${service.name}'`,
      }, service, "deny");
    }
  }
}

function verifyOwnsRule(ctx: VerifyContext, { service, archetype, objects, hasTenant, mode }: ServiceFacts): void {
  const rule = archetype?.graph?.owns;
  if (rule === undefined) return;
  const report = (message: string) =>
    ctx.emit({
      gate: "G-Ownership", slug: "arch-ownership-violation", service: service.name, symbol: service.name,
      message: `${archetype!.name} '${service.name}' ${message}`,
    }, service, mode);
  if (rule === "none") {
    if (service.objectRefs.length + service.durableObjects.length > 0) report("may not own objects or Durable Objects");
    return;
  }
  const domains = [...new Set(objects.map((o) => o.domain))].sort();
  if (rule.maxDomains !== undefined && domains.length > rule.maxDomains) report(`spans ${domains.length} domains (${domains.join(", ")}); max ${rule.maxDomains}`);
  for (const d of domains) if (rule.allowDomains && !rule.allowDomains.includes(d)) report(`may not own domain '${d}'`);
  if (rule.durableObjects === "forbidden" && service.durableObjects.length > 0) report("may not own Durable Objects");
  if (rule.tenant === "forbidden" && service.tenantRef) report("may not declare a tenant");
  if (rule.tenant === "required" && !hasTenant) {
    ctx.emit({
      gate: "G-Ownership", slug: "arch-tenant-required", service: service.name, symbol: service.name,
      message: `${archetype!.name} '${service.name}' must declare a tenant`,
    }, service, mode);
  }
}

function verifyCustody(ctx: VerifyContext, { service, archetype, objects }: ServiceFacts): void {
  const rule = archetype?.graph?.custody;
  if (!rule) return;
  const refused = (tag: "pci" | "secret" | "cookie" | "pii") =>
    rule.forbidTags?.includes(tag) || (rule.allowTags !== undefined && !rule.allowTags.includes(tag));
  const held = [
    ...objects.flatMap((o) => (o.custody ?? []).map((tag) => ({ tag, what: o.id, at: service }))),
    ...service.durableObjects.filter((d) => d.pci).map((d) => ({ tag: "pci" as const, what: d.className, at: d })),
    ...service.keys.flatMap((k) => (k.custody ?? []).map((tag) => ({ tag, what: k.name, at: k }))),
  ];
  for (const { tag, what, at } of held) {
    if (!refused(tag)) continue;
    ctx.emit({
      gate: "G-Custody", slug: "custody-scope-violation", service: service.name, symbol: what,
      message: `${archetype!.name} '${service.name}' may not hold ${tag} data ('${what}')`,
    }, at, "deny");
  }
}

function denyCaller(ctx: VerifyContext, caller: string, door: ParsedDoor, at: { file: string; line: number }): void {
  if (!door.allowedCallers || door.allowedCallers.includes(caller)) return;
  ctx.emit({
    gate: "G-Entrypoint", slug: "arch-entrypoint-caller-denied", service: caller, symbol: door.door,
    message: `'${caller}' is not an allowed caller of '${door.door}' (${door.entrypoint ?? "default entrypoint"})`,
  }, at, "deny");
}

/** A binding with no `exportName` reaches the module's default export. */
const entrypointOf = (x: { entrypoint?: string }): string => x.entrypoint ?? "default";

function verifyBindings(ctx: VerifyContext, { service, caller, config }: InfraUnit): void {
  const at = { file: config.file, line: 1 };
  const mode = service ? ctx.byName.get(service.name)!.mode : "deny";
  for (const scope of config.scopes) {
    for (const d of scope.durable_objects) {
      const owner = d.script_name && logicalWranglerName(d.script_name, config.envKeys);
      if (!service || !owner || owner === caller) continue;
      ctx.emit({
        gate: "G-Ownership", slug: "arch-do-ownership-violation", service: caller, symbol: d.name,
        message: `'${caller}' binds Durable Object '${d.class_name}' owned by '${owner}'`,
      }, at, mode);
    }
    for (const b of scope.services) {
      const target = ctx.byName.get(logicalWranglerName(b.service, config.envKeys))?.service;
      if (!target || target.name === caller) continue;
      const doors = target.doors.filter((d) => entrypointOf(d) === entrypointOf(b));
      for (const d of doors) denyCaller(ctx, caller, d, at);
      if (doors.length === 0 && target.doors.some((d) => d.allowedCallers)) {
        ctx.emit({
          gate: "G-Entrypoint", slug: "arch-entrypoint-undeclared", service: caller, symbol: b.binding,
          message: `'${caller}' binds ${b.entrypoint ? `entrypoint '${b.entrypoint}'` : "the default entrypoint"} of '${target.name}', which no door declares`,
        }, at, "deny");
      }
    }
  }
}

export function verifyOwnership(ctx: VerifyContext): void {
  for (const s of ctx.services) {
    verifyOwners(ctx, s);
    verifyOwnsRule(ctx, s);
    verifyCustody(ctx, s);
    for (const c of s.service.clients) {
      const target = ctx.doors.get(c.to);
      if (target && targetServiceOf(c.to) !== s.service.name) denyCaller(ctx, s.service.name, target.door, c);
    }
    for (const door of s.service.doors) {
      for (const caller of door.allowedCallers ?? []) {
        if (ctx.byName.has(caller)) continue;
        ctx.emit({
          gate: "G-Entrypoint", slug: "arch-entrypoint-stale-caller", service: s.service.name, symbol: door.key,
          message: `'${door.door}' allows caller '${caller}', which no pragma.ts declares`,
        }, door, s.mode);
      }
    }
  }
  for (const unit of ctx.ws.infra) verifyBindings(ctx, unit);
}
