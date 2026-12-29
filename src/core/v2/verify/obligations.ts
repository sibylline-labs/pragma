/** Derives `pragma-dst-obligation@1` records from what archetypes, zones and doors declare. */

import { compareCodepoints } from "../../../contracts/errors";
import { makeDstObligation, type V2DstObligation } from "../../../contracts/v2/obligation";
import { isWithin } from "../paths";
import type { VerifyContext } from "./context";

export function collectObligations(ctx: VerifyContext): readonly V2DstObligation[] {
  const out: V2DstObligation[] = [];
  for (const { service, archetype, objects } of ctx.services) {
    const subjects = objects.length > 0 ? objects.map((o) => o.symbol) : [service.name];
    for (const kind of archetype?.dst ?? []) for (const s of subjects) out.push(makeDstObligation(kind, service.name, s));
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
