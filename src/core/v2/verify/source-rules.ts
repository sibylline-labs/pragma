/** Archetype and zone rules applied to the source files a `pragma.ts` governs. */

import { findPrimitiveCalls, objMember, type StaticExpr } from "../../parse/expr-eval";
import type { LexTok } from "../../parse/lex";
import type { ParsedZone, SourceUnit } from "../ir";
import { factoryLookup, forgedCasts, type FactoryLookup } from "../minted";
import { inlineTemplates } from "../named-calls";
import { isWithin } from "../paths";
import { unprecededCalls } from "../precede";
import { unbrandedCallArgs } from "../rail-args";
import { callsOf, importsOf, mentions, unwrappedCalls } from "../tokens";
import { pureSourceFinding } from "./purity";
import type { ServiceFacts, VerifyContext, ZoneFacts } from "./context";

const MINT_CALLS = new Set(["verifier", "defineTransition"]);
const CLIENT_CALLS = new Set(["defineClient", "bffClient", "rpcBoundary", "queueClient", "rpcClient", "httpRpcClient"]);

function bannedImports(toks: readonly LexTok[], banned: readonly string[] | undefined) {
  if (!banned?.length) return [];
  return importsOf(toks).flatMap((i) => {
    const hit = banned.find((b) => i.from === b || i.from.startsWith(`${b}/`) || i.names.includes(b));
    return hit ? [{ hit, line: i.line }] : [];
  });
}

function verifyServiceSource(ctx: VerifyContext, src: SourceUnit, toks: readonly LexTok[], facts: ServiceFacts, imported: FactoryLookup): void {
  const { service, archetype, mode } = facts;
  const ast = archetype?.ast;
  const at = (line: number) => ({ file: src.path, line });
  const base = { service: service.name };

  // Substitutions are read too. An inlined template is a group, so it never reads as a string literal.
  const inlined = inlineTemplates(toks);

  for (const { hit, line } of bannedImports(inlined, ast?.forbidImports)) {
    ctx.emit({ ...base, gate: "G-Archetype", slug: "arch-import-forbidden", symbol: hit, message: `${archetype!.name} '${service.name}' may not import '${hit}'` }, at(line), mode);
  }
  for (const rule of ast?.requireWrapper ?? []) {
    for (const { binding } of service.durableObjects) {
      for (const line of unwrappedCalls(inlined, binding, rule.memberCall)) {
        ctx.emit({ ...base, gate: "G-Ownership", slug: "arch-wrapper-required", symbol: binding, message: `${rule.message} ('${binding}.${rule.memberCall}' without ${rule.via})` }, at(line), mode);
      }
    }
  }
  for (const rule of ast?.mustPrecede ?? []) {
    for (const line of unprecededCalls(inlined, rule.before, rule.target)) {
      ctx.emit({ ...base, gate: "G-Value", slug: "arch-order-violated", symbol: rule.target, message: `${rule.message} ('${rule.target}' without an earlier '${rule.before}')` }, at(line), mode);
    }
  }
  for (const rule of ast?.mintedArgs ?? []) {
    for (const line of unbrandedCallArgs(inlined, rule.call, rule.brand, imported)) {
      ctx.emit({ ...base, gate: "G-Value", slug: "finance-amount-unminted", symbol: rule.call, message: `${rule.message} ('${rule.call}' argument is not rooted in a '${rule.brand}' value of its own scope)` }, at(line), mode);
    }
    for (const line of forgedCasts(inlined, rule.brand)) {
      ctx.emit({ ...base, gate: "G-Value", slug: "finance-amount-unminted", symbol: rule.brand, message: `${rule.message} (cast to '${rule.brand}' forges a mint)` }, at(line), mode);
    }
  }
  if (ast?.forbidSinkTags?.length) {
    for (const call of callsOf(inlined)) {
      for (const rule of ast.forbidSinkTags) {
        if (!rule.sinks.some((s) => call.chain.includes(s))) continue;
        for (const field of rule.fields.filter((f) => mentions(call.args, f))) {
          ctx.emit({ ...base, gate: "G-Custody", slug: "custody-sink-violation", symbol: field, message: `${rule.message} ('${field}' passed to '${call.chain.join(".")}')` }, at(call.line), mode);
        }
      }
    }
  }
  for (const { what, line } of pureSourceFinding(src, service.dir, ast)) {
    ctx.emit({ ...base, gate: "G-Archetype", slug: "arch-impure-call", symbol: what, message: `${archetype!.name} '${service.name}' keeps '${src.path}' pure, but it uses ${what}` }, at(line), mode);
  }
  for (const call of findPrimitiveCalls(inlined, MINT_CALLS)) {
    const object = targetState(call.args[0])?.split("#")[0];
    const owner = object && ctx.objectOwners.get(object);
    if (!owner || owner === service.name) continue;
    ctx.emit({ ...base, gate: "G-Ownership", slug: "arch-ownership-violation", symbol: object, message: `'${service.name}' mints '${object}', which '${owner}' owns` }, at(call.line), mode);
  }
}

function targetState(spec: StaticExpr | undefined): string | undefined {
  const to = objMember(spec, "to");
  return to?.t === "str" ? to.v : undefined;
}

/** A zone may narrow what its archetype lets it emit, never widen it. */
function mayEmit({ zone, archetype }: ZoneFacts, state: string | null): boolean {
  const limits = [zone.mayEmit, archetype?.mayEmit].filter((x) => x !== undefined);
  return limits.every((allowed) => state !== null && allowed.includes(state));
}

function verifyZoneSource(ctx: VerifyContext, src: SourceUnit, toks: readonly LexTok[], facts: ZoneFacts): void {
  const { zone, archetype, mode } = facts;
  if (!archetype) return;
  const at = (line: number) => ({ file: src.path, line });
  const base = { gate: "G-Zone", service: src.service?.name ?? zone.name } as const;
  const where = `zone '${zone.name}' (${archetype.name})`;

  const inlined = inlineTemplates(toks);

  for (const { hit, line } of bannedImports(inlined, archetype.forbidImports)) {
    ctx.emit({ ...base, slug: "zone-import-forbidden", symbol: hit, message: `${where} may not import '${hit}'` }, at(line), mode);
  }
  for (const c of archetype.forbidMinting ? findPrimitiveCalls(inlined, MINT_CALLS) : []) {
    ctx.emit({ ...base, slug: "zone-mint-forbidden", symbol: c.symbol || c.callee, message: `${where} may not mint states (${c.callee})` }, at(c.line), mode);
  }
  for (const c of archetype.forbidClients ? findPrimitiveCalls(inlined, CLIENT_CALLS) : []) {
    ctx.emit({ ...base, slug: "zone-client-forbidden", symbol: c.symbol || c.callee, message: `${where} may not declare clients (${c.callee})` }, at(c.line), mode);
  }
  for (const c of findPrimitiveCalls(inlined, new Set(["emitState"]))) {
    const state = c.args[0]?.t === "str" ? c.args[0].v : null;
    if (mayEmit(facts, state)) continue;
    ctx.emit({ ...base, slug: "zone-emit-disallowed", symbol: "emitState", message: `${where} may not emit ${state ? `'${state}'` : "a state that is not a string literal"}` }, at(c.line), mode);
  }
}

/** Code that a zone contains cannot declare its own way out in a nested `pragma.ts`. */
function verifyZoneDeclarations(ctx: VerifyContext): void {
  for (const f of ctx.ws.pragmaFiles) {
    const zone: ParsedZone | undefined = ctx.ws.zones.find((z) => isWithin(f.dir, z.dir));
    if (!zone) continue;
    const others = [...f.estates, ...f.archetypes, ...f.zoneArchetypes, ...f.tenants, ...f.packs, ...f.objects, ...f.services];
    for (const d of others) {
      ctx.emit({
        gate: "G-Zone", slug: "zone-declaration-forbidden", service: zone.name, symbol: "name" in d ? d.name : d.id,
        message: `a pragma.ts inside zone '${zone.name}' may only declare zones`,
      }, d, ctx.zones.get(zone)!.mode);
    }
  }
}

export function verifySources(ctx: VerifyContext): void {
  verifyZoneDeclarations(ctx);
  const factories = factoryLookup(ctx.ws.sources);
  for (const src of ctx.ws.sources) {
    const service = src.service ? ctx.byName.get(src.service.name) : undefined;
    if (!src.toks) {
      const raw = { gate: "G-Manifest", slug: "source-unreadable", service: src.service?.name ?? "estate", symbol: src.path, message: `'${src.path}' cannot be read statically, so its rules were not checked` } as const;
      const zone = src.zones[0];
      if (zone) ctx.emit(raw, { file: src.path, line: 1 }, ctx.zones.get(zone)!.mode);
      else if (service?.mode === "deny" && service.archetype) ctx.emit(raw, { file: src.path, line: 1 }, service.mode);
      else if (service?.archetype?.ast || src.path.endsWith(".py")) ctx.warn(raw, { file: src.path, line: 1 });
      continue;
    }
    if (service) verifyServiceSource(ctx, src, src.toks, service, factories(src.path));
    for (const zone of src.zones) verifyZoneSource(ctx, src, src.toks, ctx.zones.get(zone)!);
  }
}
