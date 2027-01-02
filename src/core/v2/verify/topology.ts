/** G-Archetype: vendors, keys, queue hand-off and service-to-service calls an archetype allows. */

import { reachedOutsideQueueDoors } from "../handler-reads";
import type { ParsedClient } from "../ir";
import { asClient, type ServiceFacts, type VerifyContext } from "./context";
import { vendorOf } from "./source-facts";

/** Declared clients, then the source calls no declaration covers. */
export const clientsOf = (f: ServiceFacts): readonly ParsedClient[] => [...f.service.clients, ...f.undeclared.calls.map(asClient)];

export function targetServiceOf(to: string): string | null {
  if (to.startsWith("srn:svc:")) return to.slice("srn:svc:".length);
  if (to.startsWith("srn:door:")) return to.slice("srn:door:".length).split("/")[0]!;
  return null;
}

const bare = (vendor: string): string => vendor.replace(/^srn:res:/, "");

function verifyVendors(ctx: VerifyContext, facts: ServiceFacts): void {
  const { service, archetype, mode } = facts;
  const rule = archetype?.graph?.vendors;
  if (rule === undefined) return;
  const reached = new Map<string, { file: string; line: number }>(service.vendors.map((v) => [bare(v), service]));
  for (const c of clientsOf(facts)) {
    const vendor = vendorOf(c.to);
    if (vendor) reached.set(vendor, c);
  }
  if (rule !== "none" && "max" in rule) {
    if (reached.size > rule.max) {
      ctx.emit({
        gate: "G-Archetype", slug: "arch-vendor-limit-exceeded", service: service.name, symbol: service.name,
        message: `${archetype!.name} '${service.name}' reaches ${reached.size} vendors (max ${rule.max}): ${[...reached.keys()].sort().join(", ")}`,
      }, service, mode);
    }
    return;
  }
  const allowed = new Set(rule === "none" ? [] : rule.allow.map(bare));
  for (const [vendor, at] of reached) {
    if (allowed.has(vendor)) continue;
    ctx.emit({
      gate: "G-Archetype", slug: "arch-vendor-forbidden", service: service.name, symbol: vendor,
      message: `${archetype!.name} '${service.name}' may not reach vendor '${vendor}'`,
    }, at, mode);
  }
}

function verifyKeys(ctx: VerifyContext, { service, archetype, mode, undeclared }: ServiceFacts): void {
  const rule = archetype?.graph?.keys;
  if (!rule) return;
  // Source alone gives a key no category, so only its name prefix can be judged.
  const held = [...service.keys, ...undeclared.keys.map((k) => ({ ...k, category: null }))];
  for (const k of held) {
    const badCategory = k.category !== null && rule.allowCategories && !rule.allowCategories.includes(k.category);
    const badPrefix = rule.forbidPrefixes?.find((p) => k.name.startsWith(p));
    if (!badCategory && badPrefix === undefined) continue;
    const why = badCategory ? `category '${k.category}' is not allowed` : `prefix '${badPrefix}' is forbidden`;
    ctx.emit({
      gate: "G-Archetype", slug: "arch-key-forbidden", service: service.name, symbol: k.name,
      message: `${archetype!.name} '${service.name}' may not hold key '${k.name}': ${why}`,
    }, k, mode);
  }
}

const isQueue = (c: ParsedClient): boolean => c.via === "queue:push" || c.to.startsWith("srn:res:cloudflare/queue/");

function verifyQueueHandoff(ctx: VerifyContext, facts: ServiceFacts): void {
  const { service, archetype, mode } = facts;
  if (archetype?.graph?.mustTerminateOn !== "queue") return;
  const clients = clientsOf(facts);
  const report = (message: string, at: { file: string; line: number }, symbol: string) =>
    ctx.emit({ gate: "G-Archetype", slug: "arch-ingest-must-queue", service: service.name, symbol, message }, at, mode);
  if (!clients.some(isQueue)) report(`${archetype.name} '${service.name}' must publish to a queue`, service, service.name);
  // Consuming from a queue is already past the hand-off, so a call made from that door may be synchronous.
  const queueDoors = new Set(service.doors.filter((d) => d.exposure === "queue").map((d) => d.door));
  for (const c of clients) {
    if (isQueue(c) || !targetServiceOf(c.to)) continue;
    const fromQueue = c.from !== undefined && queueDoors.has(c.from);
    if (fromQueue && !reachedOutsideQueueDoors(ctx.ws, service, c.key)) continue;
    const why = fromQueue ? `: it is declared from '${c.from}', but a createWorker handler outside a queue door reads it or cannot be read` : "";
    report(`${archetype.name} '${service.name}' may not call '${c.to}' synchronously${why}`, c, c.key);
  }
}

function verifyCalls(ctx: VerifyContext, facts: ServiceFacts): void {
  const { service, archetype, mode } = facts;
  const rule = archetype?.graph?.calls;
  for (const c of clientsOf(facts)) {
    const target = targetServiceOf(c.to);
    if (!target) continue;
    if (service.isolatedFrom.includes(target)) {
      ctx.emit({
        gate: "G-Archetype", slug: "arch-isolated-call", service: service.name, symbol: c.key,
        message: `'${service.name}' is isolated from '${target}' and may not call '${c.to}'`,
      }, c, mode);
    }
    if (!rule) continue;
    const kind = ctx.byName.get(target)?.archetype?.name;
    // A target outside the repository has no known archetype, so an allow list cannot admit it.
    const denied =
      (rule.allowServices && !rule.allowServices.includes(target)) ||
      (rule.allowArchetypes && !(kind && rule.allowArchetypes.includes(kind))) ||
      (rule.forbidArchetypes && kind && rule.forbidArchetypes.includes(kind));
    if (!denied) continue;
    ctx.emit({
      gate: "G-Archetype", slug: "arch-call-denied", service: service.name, symbol: c.key,
      message: `${archetype!.name} '${service.name}' may not call '${target}' (${kind ?? "archetype unknown"})`,
    }, c, mode);
  }
}

export function verifyTopology(ctx: VerifyContext): void {
  for (const s of ctx.services) {
    verifyVendors(ctx, s);
    verifyKeys(ctx, s);
    verifyQueueHandoff(ctx, s);
    verifyCalls(ctx, s);
  }
}
