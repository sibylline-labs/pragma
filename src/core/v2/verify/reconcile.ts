/** G-Archetype: what a service's source reaches, compared with what its `pragma.ts` declares. */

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
