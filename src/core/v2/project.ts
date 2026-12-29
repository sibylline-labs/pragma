/**
 * Projects the doors and clients of `defineService` declarations into the parsed workspace the
 * graph is assembled from. A boundary that source declares keeps its source declaration. Zero I/O.
 */

import {
  baseObjectSrn, cronResSrn, doorSrn, isSrnKind, isValidSrn, srnOwner, srnVersionOf, stripSrnVersion, svcSrn, V1_FIELD_BOUNDS,
  type V1OpenReason,
} from "../../contracts/index";
import type { OpenSpec } from "../../contracts/v2/descriptors";
import type { ParsedClientDecl, ParsedDoorDecl, ParsedWorkspaceV1 } from "../parse/ir";
import { normalizeCronTarget, normalizeQueueTarget } from "../parse/primitive-helpers";
import type { ParsedClient, ParsedDoor, ParsedService } from "./ir";
import { defined } from "./reader";

type Versioned = (srn: string) => string;

/** Gives an unversioned object or wire SRN the version the workspace declares, when it declares exactly one. */
function versionsOf(ws: ParsedWorkspaceV1): Versioned {
  const byName = new Map<string, Set<string | undefined>>();
  const add = (srn: string, version = srnVersionOf(srn)): void => {
    const key = stripSrnVersion(srn);
    byName.set(key, (byName.get(key) ?? new Set()).add(version));
  };
  for (const e of ws.typeIndex.allEntries()) add(e.srn);
  for (const e of ws.envelopes) add(e.id);
  // An annotated state names its own version; the object's version covers the states nothing annotates.
  const annotated = new Set(byName.keys());
  for (const o of ws.objects) {
    const base = baseObjectSrn(o.id);
    for (const srn of base ? [base, ...Object.keys(o.states).map((state) => `${base}#${state}`)] : []) {
      if (!annotated.has(srn)) add(srn, o.version ?? srnVersionOf(o.id));
    }
  }
  return (srn) => {
    if (srnVersionOf(srn) !== undefined) return srn;
    const [version, ...others] = byName.get(srn) ?? [];
    return version !== undefined && others.length === 0 ? `${srn}@${version}` : srn;
  };
}

const objects = (srns: readonly string[] | undefined, versioned: Versioned): string[] =>
  (srns ?? []).filter((s) => isSrnKind(s, "obj")).map(versioned);

/** Permission names such as `billing:write` stay with the `pragma.ts` gates: a graph guard is an SRN. */
const graphGuards = (guards: readonly string[] | undefined): readonly string[] | undefined => guards?.filter(isValidSrn);

const envelopeOf = (srn: string | undefined, versioned: Versioned): string | undefined =>
  srn !== undefined && isSrnKind(srn, "wire") ? versioned(srn) : undefined;

/** An unusable reason is dropped, which leaves the boundary closed. The descriptor reader reports it. */
const openOf = (open: OpenSpec | undefined): V1OpenReason | undefined =>
  open && open.because.trim() !== "" && open.because.length <= V1_FIELD_BOUNDS.because ? open : undefined;

function doorSourceOf(d: ParsedDoor, service: string): string | undefined {
  const from = d.exposure === "cron" ? normalizeCronTarget(d.from ?? cronResSrn(service))
    : d.exposure === "queue" && d.from ? normalizeQueueTarget(d.from)
    : d.from;
  return from !== undefined && isValidSrn(from) ? from : undefined;
}

function projectDoor(d: ParsedDoor, service: string, versioned: Versioned): ParsedDoorDecl | null {
  const door = d.door.startsWith("srn:") ? d.door : doorSrn(service, d.door);
  if (!isSrnKind(door, "door")) return null;
  return {
    declared: true, door, service, file: d.file, line: d.line, symbol: d.key, primitive: "defineDoor",
    accepts: objects(d.accepts, versioned),
    ...defined({
      authoredExposure: d.exposure,
      authoredVia: d.via,
      from: doorSourceOf(d, service),
      returns: d.returns && objects(d.returns, versioned),
      envelope: envelopeOf(d.envelope, versioned),
      guards: graphGuards(d.guards),
      open: openOf(d.open),
      impact_floor: d.impactFloor,
    }),
  };
}

function projectClient(c: ParsedClient, service: string, versioned: Versioned): ParsedClientDecl | null {
  const from = c.from ?? svcSrn(service);
  if (!isValidSrn(c.to) || !isValidSrn(from)) return null;
  return {
    declared: true, from, to: c.to, service, file: c.file, line: c.line, symbol: c.key, primitive: "defineClient",
    in: objects(c.in, versioned), out: objects(c.out, versioned),
    ...defined({
      authoredVia: c.via,
      envelope: envelopeOf(c.envelope, versioned),
      guards: graphGuards(c.guards),
      open: openOf(c.open),
      pin: c.pin,
    }),
  };
}

/** A call to a service and a call to one of its doors are one declaration; calls to two of its doors are two. */
const sameTarget = (a: string, b: string): boolean =>
  a === b || (srnOwner(a) === srnOwner(b) && ((isSrnKind(a, "svc") && isSrnKind(b, "door")) || (isSrnKind(a, "door") && isSrnKind(b, "svc"))));

/** A service marked `planned` has no source yet, so its boundaries stay out of the graph. */
export function projectDeclaredServices(ws: ParsedWorkspaceV1, services: readonly ParsedService[]): ParsedWorkspaceV1 {
  const live = services.filter((s) => s.planned === undefined);
  if (live.length === 0) return ws;
  const versioned = versionsOf(ws);
  const sourceDoors = new Set(ws.doors.map((d) => d.door));
  const doors = live.flatMap((s) => s.doors.flatMap((d) => projectDoor(d, s.name, versioned) ?? []))
    .filter((d) => !sourceDoors.has(d.door));
  const clients = live.flatMap((s) => s.clients.flatMap((c) => projectClient(c, s.name, versioned) ?? []))
    .filter((c) => !ws.clients.some((x) => x.service === c.service && sameTarget(x.to, c.to)));
  return { ...ws, doors: [...ws.doors, ...doors], clients: [...ws.clients, ...clients] };
}
