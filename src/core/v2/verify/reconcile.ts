/** G-Archetype: what a service's source and Worker config reach, compared with what its `pragma.ts` declares. */

import { logicalWranglerName } from "../../parse/wrangler-facts";
import type { ServiceFacts, VerifyContext } from "./context";
import { reachKey, vendorOf } from "./source-facts";

const kindOf = (to: string): string => (vendorOf(to) ? "vendor" : "client");

function reconcile(ctx: VerifyContext, facts: ServiceFacts): void {
  const { service, archetype, mode, source, undeclared } = facts;
  if (!source || service.planned !== undefined) return;
  const emit = (
    slug: "arch-declaration-missing" | "arch-declaration-stale" | "arch-client-binding-mismatch",
    symbol: string,
    message: string,
    at: { file: string; line: number },
  ) => ctx.emit({ gate: "G-Archetype", slug, service: service.name, symbol, message }, at, mode);

  for (const c of undeclared.calls) {
    emit("arch-declaration-missing", c.to, `'${service.name}' source reaches ${kindOf(c.to)} '${c.to}' but its pragma.ts does not declare it`, c);
  }
  const declaredByKey = new Map(service.clients.map((c) => [c.key, c]));
  for (const b of source.factories) {
    const declared = declaredByKey.get(b.factory);
    if (!declared || reachKey(b.to) === reachKey(declared.to)) continue;
    const detail =
      b.to === `env.${b.binding}`
        ? `binds '${b.to}', which cannot be verified against declared target '${declared.to}'`
        : `binds '${b.binding}' -> '${b.to}', but pragma.ts declares '${declared.to}'`;
    emit("arch-client-binding-mismatch", b.factory, `'${service.name}' client factory '${b.factory}' ${detail}`, b);
  }
  const { reached } = source;
  for (const v of service.vendors) {
    if (!reached.has(`srn:res:${v.replace(/^srn:res:/, "")}`)) {
      emit("arch-declaration-stale", v, `'${service.name}' declares vendor '${v}' but no source reaches it`, service);
    }
  }
  for (const c of service.clients) {
    if (!reached.has(reachKey(c.to))) emit("arch-declaration-stale", c.key, `'${service.name}' declares client '${c.key}' to '${c.to}' but no source calls it`, c);
  }

  // Keys carry a category the source cannot show, so only a service whose archetype limits keys is compared.
  if (!archetype?.graph?.keys) return;
  for (const k of undeclared.keys) {
    emit("arch-declaration-missing", k.name, `'${service.name}' source reads key '${k.name}' but its pragma.ts does not declare it`, k);
  }
  const read = new Set(source.keys.map((k) => k.name));
  for (const k of service.keys) {
    if (!read.has(k.name)) emit("arch-declaration-stale", k.name, `'${service.name}' declares key '${k.name}' but no source reads it`, k);
  }
}

export function verifyReconcile(ctx: VerifyContext): void {
  for (const f of ctx.services) reconcile(ctx, f);
}

/** The Durable Object classes a service's Worker configs bind to itself or export, across every mode. */
function ownedClasses(ctx: VerifyContext, { service }: ServiceFacts) {
  const owned = new Map<string, { how: string; file: string }>();
  const migrated = new Set<string>();
  let configured = false;
  let unknown = false;
  for (const { service: owner, caller, config } of ctx.ws.infra) {
    if (owner !== service) continue;
    configured = true;
    for (const scope of config.scopes) {
      for (const d of scope.durable_objects) {
        if (d.script_name && logicalWranglerName(d.script_name, config.envKeys) !== caller) continue;
        owned.set(d.class_name, { how: `binds (${d.name})`, file: config.file });
      }
      for (const name of scope.durable_exports ?? []) {
        if (!owned.has(name)) owned.set(name, { how: "exports", file: config.file });
      }
      for (const name of scope.durable_migrated ?? []) migrated.add(name);
      unknown ||= scope.durable_exports_unknown === true;
    }
  }
  return { owned, migrated, configured, unknown };
}

/** Needs no graph: the Worker config says which Durable Objects a service has. */
export function verifyDurableReconcile(ctx: VerifyContext): void {
  for (const facts of ctx.services) {
    const { service, mode } = facts;
    if (service.planned !== undefined) continue;
    const { owned, migrated, configured, unknown } = ownedClasses(ctx, facts);
    const declared = new Set(service.durableObjects.map((d) => d.className));
    for (const [className, { how, file }] of owned) {
      if (declared.has(className)) continue;
      ctx.emit({
        gate: "G-Archetype", slug: "arch-declaration-missing", service: service.name, symbol: className,
        message: `'${service.name}' ${how} Durable Object '${className}' but its pragma.ts does not declare it in owns.durableObjects`,
      }, { file, line: 1 }, mode);
    }
    if (!configured || unknown) continue;
    for (const d of service.durableObjects) {
      if (owned.has(d.className) || migrated.has(d.className)) continue;
      ctx.emit({
        gate: "G-Archetype", slug: "arch-declaration-stale", service: service.name, symbol: d.className,
        message: `'${service.name}' declares Durable Object '${d.className}' but its Worker config neither binds nor exports it`,
      }, d, mode);
    }
  }
}
