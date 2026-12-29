/** A compact architectural slice of one service, door or object, for an agent's context window. Zero I/O. */

import type { ParsedDoor, ParsedObject, ParsedService, V2Workspace } from "./ir";

/** Lines a slice may use, whatever the estate holds. */
export const INSPECT_MAX_LINES = 10;

const list = (items: readonly string[], cap = 4): string =>
  items.length === 0 ? "none" : items.length <= cap ? items.join(", ") : `${items.slice(0, cap).join(", ")} +${items.length - cap}`;

function doorLabel(d: ParsedDoor): string {
  const bits = [d.exposure ?? "binding", d.allowedCallers ? `callers=${list(d.allowedCallers, 3)}` : "", d.money ? "money" : ""];
  return `${d.key}(${bits.filter(Boolean).join(" ")})`;
}

function serviceSlice(ws: V2Workspace, s: ParsedService): string[] {
  const objects = s.objectRefs.map((o) => o.name);
  const dos = s.durableObjects.map((d) => `${d.className}:${d.jurisdiction}`);
  const zones = ws.zones.filter((z) => z.dir === s.dir || z.dir.startsWith(`${s.dir}/`)).map((z) => z.name);
  return [
    `service ${s.name} (${s.file}:${s.line})`,
    `archetype ${s.archetypeRef?.name ?? "none"} · tenant ${s.tenantRef?.name ?? "none"}`,
    `owns objects=[${list(objects)}] dos=[${list(dos)}]`,
    `keys [${list(s.keys.map((k) => `${k.name}:${k.category}`))}] · vendors [${list(s.vendors)}]`,
    `doors ${list(s.doors.map(doorLabel), 5)}`,
    `clients ${list(s.clients.map((c) => `${c.key}->${c.to}${c.via ? `[${c.via}]` : ""}`), 5)}`,
    ...(zones.length > 0 ? [`zones [${list(zones)}]`] : []),
  ];
}

function doorSlice(owner: ParsedService, d: ParsedDoor): string[] {
  return [
    `door ${d.door} (${d.file}:${d.line})`,
    `service ${owner.name} · key ${d.key} · exposure ${d.exposure ?? "binding"}${d.entrypoint ? ` · entrypoint ${d.entrypoint}` : ""}`,
    `accepts [${list(d.accepts)}]`,
    `allowedCallers ${d.allowedCallers ? `[${list(d.allowedCallers)}]` : "unrestricted"}`,
    `guards [${list(d.guards ?? [])}]${d.money ? " · money" : ""}${d.open ? " · open" : ""}`,
  ];
}

function objectSlice(ws: V2Workspace, o: ParsedObject): string[] {
  const owner = ws.services.find((s) => s.objectRefs.some((r) => r.name === o.symbol || r.name === o.id));
  const takers = ws.services.flatMap((s) => s.doors.filter((d) => d.accepts.some((a) => a.startsWith(`${o.id}#`))).map((d) => `${s.name}/${d.key}`));
  return [
    `object ${o.id} (${o.file}:${o.line})`,
    `symbol ${o.symbol} · domain ${o.domain} · owner ${owner?.name ?? "none"}`,
    `states ${list(Object.entries(o.states).map(([k, v]) => `${k}:${v}`), 6)}`,
    `custody [${list(o.custody ?? [])}] · private [${list(o.privateFields ?? [])}]`,
    `accepted by [${list(takers)}]`,
  ];
}

/** Slice for a service name, a door SRN or `service/key`, or an object symbol or id. Null when nothing matches. */
export function inspectV2(ws: V2Workspace, target: string): string | null {
  const svc = ws.services.find((s) => s.name === target);
  if (svc) return cap(serviceSlice(ws, svc));
  for (const s of ws.services) {
    const d = s.doors.find((x) => x.door === target || `${s.name}/${x.key}` === target);
    if (d) return cap(doorSlice(s, d));
  }
  const obj = ws.pragmaFiles.flatMap((f) => f.objects).find((o) => o.symbol === target || o.id === target);
  return obj ? cap(objectSlice(ws, obj)) : null;
}

function cap(lines: readonly string[]): string {
  return lines.slice(0, INSPECT_MAX_LINES).join("\n");
}

/** Names `inspectV2` accepts, for the not-found line. */
export function inspectTargets(ws: V2Workspace): readonly string[] {
  return ws.services.map((s) => s.name);
}
