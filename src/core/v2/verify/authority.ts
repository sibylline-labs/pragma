/** G-Authority, G-Value, G-Freshness and G-Hal: money doors, payment clients, anchors and links. */

import { effectiveTtlSeconds } from "../../../contracts/trust-anchors";
import { isValidProbeSpec } from "../../../contracts/vocab";
import type { AnchorSpec } from "../../../contracts/v2/descriptors";
import type { Located, ParsedDoor, V2Workspace } from "../ir";
import type { ServiceFacts, VerifyContext } from "./context";

const VERIFIED_MANDATE_RE = /\/mandate#verified(?:@\d+)?$/i;

function verifyMoneyDoor(ctx: VerifyContext, { service, archetype }: ServiceFacts, door: ParsedDoor): void {
  if (!door.money) return;
  const rule = archetype?.graph?.moneyDoor;
  const report = (slug: "finance-money-door-open" | "finance-mandate-required", message: string) =>
    ctx.emit({ gate: "G-Authority", slug, service: service.name, symbol: door.key, message }, door, "deny");
  if (door.open && rule?.forbidOpen !== false) report("finance-money-door-open", `money door '${door.door}' declares \`open\``);
  if (rule?.requireMandate !== false && !(door.mandateScope && door.accepts.some((a) => VERIFIED_MANDATE_RE.test(a)))) {
    report("finance-mandate-required", `money door '${door.door}' must accept a verified mandate and declare \`mandateScope\``);
  }
}

function verifyAnchor(ctx: VerifyContext, service: string, symbol: string, anchor: AnchorSpec, at: Located): void {
  if (!isValidProbeSpec(anchor.probe)) {
    ctx.emit({
      gate: "G-Freshness", slug: "anchor-probe-invalid", service, symbol,
      message: `anchor '${anchor.srn}' has an invalid probe '${anchor.probe}'`,
    }, at, "deny");
    return;
  }
  // Without observations there is nothing to judge freshness by; probing is the caller's job.
  if (anchor.onStale !== "freeze" || !ctx.observations) return;
  const seen = ctx.observations.anchors.find((o) => o.srn === anchor.srn);
  const ttl = effectiveTtlSeconds(anchor.ttlSeconds, seen?.ttl_seconds);
  const age = seen?.observed_at ? (ctx.nowMs - Date.parse(seen.observed_at)) / 1000 : undefined;
  const why = !seen?.observed ? "is not observed"
    : seen.stale ? "is marked stale"
    : ttl !== undefined && age === undefined ? "has no observation time to compare with its TTL"
    : ttl !== undefined && age! > ttl ? `is older than its ${ttl}s TTL`
    : null;
  if (!why) return;
  ctx.emit({
    gate: "G-Freshness", slug: "finance-anchor-frozen", service, symbol,
    message: `anchor '${anchor.srn}' ${why}, and '${symbol}' freezes when it is stale`,
  }, at, "deny");
}

function verifyPaymentClients(ctx: VerifyContext, { service }: ServiceFacts): void {
  for (const c of service.clients.filter((x) => x.paymentRail)) {
    if (c.maxRetries !== 0) {
      ctx.emit({
        gate: "G-Value", slug: "finance-retry-forbidden", service: service.name, symbol: c.key,
        message: `payment client '${c.key}' must set maxRetries: 0`,
      }, c, "deny");
    }
    if (!/#reserved(?:@\d+)?$/.test(c.amountFrom ?? "")) {
      ctx.emit({
        gate: "G-Value", slug: "finance-amount-contract-missing", service: service.name, symbol: c.key,
        message: `payment client '${c.key}' must take its amount from a #reserved object state`,
      }, c, "deny");
    }
  }
}

function verifyHydrators(ctx: VerifyContext): void {
  const { pragmaFiles, sources } = ctx.ws;
  for (const h of [...pragmaFiles.flatMap((f) => f.hydrators), ...sources.flatMap((s) => s.hydrators)]) {
    for (const c of h.candidates) {
      const at = { file: h.file, line: c.line };
      const target = ctx.doors.get(c.door);
      if (!target) {
        ctx.emit({
          gate: "G-Hal", slug: "finance-hal-door-missing", service: h.name, symbol: c.rel,
          message: `link '${c.rel}' of '${h.name}' targets undeclared door '${c.door}'`,
        }, at, "deny");
        continue;
      }
      const { guards = [], mandateScope } = target.door;
      const owed = [...guards, ...(mandateScope ? [`mandate:${mandateScope.family}`] : [])];
      const absent = owed.filter((g) => !c.requiredGuards.includes(g));
      if (absent.length === 0) continue;
      ctx.emit({
        gate: "G-Hal", slug: "finance-hal-guard-missing", service: h.name, symbol: c.rel,
        message: `link '${c.rel}' of '${h.name}' omits guards of '${c.door}': ${absent.join(", ")}`,
      }, at, "deny");
    }
  }
}

export function verifyAuthority(ctx: VerifyContext): void {
  for (const s of ctx.services) {
    for (const door of s.service.doors) {
      verifyMoneyDoor(ctx, s, door);
      if (door.anchor) verifyAnchor(ctx, s.service.name, door.key, door.anchor, door);
    }
    for (const c of s.service.clients) if (c.anchor) verifyAnchor(ctx, s.service.name, c.key, c.anchor, c);
    verifyPaymentClients(ctx, s);
  }
  verifyHydrators(ctx);
}

/** Base to head: a door's mandate scope may only get stricter. */
export function verifyAuthorityMonotonic(ctx: VerifyContext, base: V2Workspace): void {
  const before = new Map(base.services.flatMap((s) => s.doors).map((d) => [d.door, d]));
  for (const { service } of ctx.services) {
    for (const door of service.doors) {
      const was = before.get(door.door)?.mandateScope;
      if (!was) continue;
      const now = door.mandateScope;
      const lost = !now ? ["the whole scope"] : [
        ...(now.family !== was.family ? [`family '${was.family}'`] : []),
        ...(was.directRootOnly && !now.directRootOnly ? ["directRootOnly"] : []),
        ...was.predicates.filter((p) => !now.predicates.includes(p)).map((p) => `predicate '${p}'`),
      ];
      for (const what of lost) {
        ctx.emit({
          gate: "G-Authority", slug: "finance-authority-widened", service: service.name, symbol: door.key,
          message: `door '${door.door}' dropped ${what} from its mandate scope`,
        }, door, "deny");
      }
    }
  }
}
