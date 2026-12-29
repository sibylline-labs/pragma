/** Derives `pragma-dst-obligation@1` records from what archetypes, zones and doors declare. */

import { compareCodepoints } from "../../../contracts/errors";
import { makeDstObligation, type DstEvidenceFields, type DstObligationKind, type V2DstObligation } from "../../../contracts/v2/obligation";
import { isWithin } from "../paths";
import type { ServiceFacts, VerifyContext } from "./context";

function evidenceFor(ctx: VerifyContext, facts: ServiceFacts, kind: DstObligationKind): DstEvidenceFields {
  const { service, archetype, mode } = facts;
  const spec = archetype?.dstEvidence?.[kind];
  if (!archetype?.dstEvidence) return {};
  const base = { gate: "G-Archetype", service: service.name, symbol: kind } as const;
  if (!spec?.negativeMutants.length) {
    ctx.emit({ ...base, slug: "dst-negative-mutants-missing", message: `${archetype.name} owes '${kind}' but names no negative mutant that must fail` }, service, mode);
  }
  const rel = spec?.projectionModule?.replace(/^\.\//, "");
  const projectionModule = rel === undefined ? undefined : service.dir === "" ? rel : `${service.dir}/${rel}`;
  if (projectionModule !== undefined && !ctx.ws.sources.some((s) => s.path === projectionModule)) {
    ctx.emit({ ...base, slug: "dst-projection-missing", message: `projectionModule '${projectionModule}' is not a source file of '${service.name}'` }, service, mode);
  }
  return { negativeMutants: spec?.negativeMutants, projectionModule };
}

export function collectObligations(ctx: VerifyContext): readonly V2DstObligation[] {
  const out: V2DstObligation[] = [];
  for (const facts of ctx.services) {
    const { service, archetype, objects } = facts;
    const subjects = objects.length > 0 ? objects.map((o) => o.symbol) : [service.name];
    for (const kind of archetype?.dst ?? []) {
      const evidence = evidenceFor(ctx, facts, kind);
      for (const s of subjects) out.push(makeDstObligation(kind, service.name, s, evidence));
    }
    for (const door of service.doors) {
      const object = door.queryObject && ctx.resolver.object(door.queryObject, door, door.key);
      if (object?.privateFields?.length) {
        out.push(makeDstObligation("private-field-non-interference", service.name, `${object.symbol}.privateFields`));
      }
    }
  }
  for (const { zone, archetype } of ctx.zones.values()) {
    const owner = ctx.ws.services.filter((s) => isWithin(zone.dir, s.dir)).sort((a, b) => a.dir.length - b.dir.length).pop();
    for (const kind of archetype?.dst ?? []) out.push(makeDstObligation(kind, owner?.name ?? zone.name, zone.name));
  }
  const unique = new Map(out.map((o) => [o.obligationId, o]));
  return [...unique.values()].sort((a, b) =>
    compareCodepoints(a.service, b.service) || compareCodepoints(a.kind, b.kind) || compareCodepoints(a.subject, b.subject));
}
