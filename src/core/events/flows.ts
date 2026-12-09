/**
 * Event flows: the sites that emit, consume or relay events,
 * and the `event` nodes and edges they derive. One pure model shared by `pragma graph`,
 * `pragma lint` and any host that assembles the same graph (zero I/O: file reads come
 * in through a callback).
 *
 * Topology per site, with the hop and the semantic edge drawn side by side:
 *
 *   emit     service -calls-> queue|bus  (events)      service -emits-> event
 *   consume  service -consumes-> queue|bus (events)    service -consumes-> event
 *   relay    service -calls-> target (events)          (no semantic edge)
 */

import type { EdgeType } from "../../contracts/graph-schema";
import { eventNodeSrn } from "../../contracts/srn";
import type { EventConsumerRole, FlowTransport } from "../pragma/consumes";
import type { LiftedPragmas } from "../pragma/index";
import { catalogueEntryFor } from "./catalogue";
import type { CatalogueSet, CatalogueTransport, ResolvedCatalogue } from "./catalogue-set";
import type { EventDescriptor } from "./descriptors";

export interface FlowSite {
  readonly service: string;
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly direction: "emit" | "consume" | "relay";
  readonly transport: FlowTransport;
  readonly kinds: readonly string[];
  readonly subjects?: readonly string[];
  readonly role: EventConsumerRole | null;
  readonly dead_letter_queue: string | null;
  readonly source: "pragma" | "descriptor";
}

/**
 * Every place the code states an event flow: queue emits, typed `@pragma:queue`
 * handlers, `@pragma:consumes`, relay hops (`events:` on a call) and descriptors.
 * A site outside every service's scope is dropped, as other pragmas are.
 */
export function collectFlowSites(
  lifted: LiftedPragmas,
  descriptors: readonly EventDescriptor[],
  owningService: (file: string) => string | null | undefined,
): FlowSite[] {
  const sites: FlowSite[] = [];
  const push = (file: string, site: Omit<FlowSite, "service" | "file">) => {
    const service = owningService(file);
    if (service) sites.push({ service, file, ...site });
  };
  for (const e of lifted.emits) {
    if (e.transport !== "queue") continue;
    push(e.file, { line: e.marker_line, symbol: e.symbol, direction: "emit", transport: { queue: e.queue }, kinds: e.messages, role: null, dead_letter_queue: null, source: "pragma" });
  }
  for (const q of lifted.queues) {
    if (q.messages === undefined) continue;
    push(q.file, {
      line: q.marker_line,
      symbol: q.symbol,
      direction: q.role === "producer" ? "emit" : "consume",
      transport: { queue: q.queue },
      kinds: q.messages,
      role: null,
      dead_letter_queue: q.dead_letter_queue,
      source: "pragma",
    });
  }
  for (const c of lifted.consumes) {
    push(c.file, {
      line: c.marker_line,
      symbol: c.symbol,
      direction: "consume",
      transport: c.transport,
      kinds: c.consumes,
      ...(c.subjects !== undefined ? { subjects: c.subjects } : {}),
      role: c.role,
      dead_letter_queue: c.dead_letter_queue,
      source: "pragma",
    });
  }
  for (const s of lifted.seams) {
    if (s.events === undefined) continue;
    push(s.file, { line: s.marker_line, symbol: s.symbol, direction: "relay", transport: { service: s.calls }, kinds: s.events, role: null, dead_letter_queue: null, source: "pragma" });
  }
  for (const d of descriptors) {
    push(d.file, {
      line: d.line,
      symbol: d.symbol,
      direction: d.direction,
      transport: d.transport,
      kinds: d.kinds,
      ...(d.subjects !== undefined ? { subjects: d.subjects } : {}),
      role: d.role,
      dead_letter_queue: d.dead_letter_queue,
      source: "descriptor",
    });
  }
  return sites;
}

export function transportId(t: FlowTransport): string {
  return "queue" in t ? t.queue : t.service;
}

/** Do `cat` and a site's transport meet? A relay meets every catalogue. */
function governs(cat: CatalogueTransport, site: FlowSite): boolean {
  if (site.direction === "relay") return true;
  if ("anyQueue" in cat) return "queue" in site.transport;
  if ("queue" in cat) return "queue" in site.transport && site.transport.queue === cat.queue;
  return "service" in site.transport && site.transport.service === cat.service;
}

export interface EventResolution {
  readonly srn: string;
  /** true: listed; false: not in any governing catalogue; null: no governing catalogue could be read. */
  readonly catalogued: boolean | null;
  readonly governing: readonly ResolvedCatalogue[];
}

/** The event node one kind on one site resolves to, and whether its transport's catalogue lists it. */
export function resolveEvent(site: FlowSite, kind: string, set: CatalogueSet): EventResolution {
  const governing = set.catalogues.filter((c) => governs(c.transport, site));
  for (const c of governing) {
    const entry = catalogueEntryFor(c.catalogue.kinds, kind);
    if (entry !== null) return { srn: eventNodeSrn(c.owner, entry), catalogued: true, governing };
  }
  const failed = set.failures.filter((f) => f.transport === null || site.direction === "relay" || governs(f.transport, site));
  if (failed.length > 0) return { srn: eventNodeSrn(failed[0]!.owner, kind), catalogued: null, governing };
  if (governing.length > 0 && site.direction !== "relay") {
    return { srn: eventNodeSrn(governing[0]!.owner, kind), catalogued: false, governing };
  }
  return { srn: eventNodeSrn(site.service, kind), catalogued: null, governing };
}

export interface EventDecl {
  readonly path: string;
  readonly symbol?: string;
}

export interface EventNodeSpec {
  readonly id: string;
  readonly name: string;
  readonly actions?: readonly string[];
  readonly subjects?: readonly string[];
  readonly envelope?: string;
  readonly declarations: readonly EventDecl[];
}

export interface EventEdgeSpec {
  readonly type: EdgeType;
  readonly from: string;
  readonly to: string;
  readonly via?: string;
  readonly events?: readonly string[];
  readonly subjects?: readonly string[];
  readonly role?: EventConsumerRole;
  readonly provenance: "authored" | "derived";
  readonly declarations: readonly EventDecl[];
}

export interface EventGraph {
  readonly nodes: EventNodeSpec[];
  readonly edges: EventEdgeSpec[];
}

const serviceSrnOf = (name: string): string => `srn:service:${name}`;

/** The `event` nodes and edges the catalogues and sites state. Deterministic order. */
export function deriveEventGraph(set: CatalogueSet, sites: readonly FlowSite[]): EventGraph {
  const nodes = new Map<string, EventNodeSpec>();
  const edges: EventEdgeSpec[] = [];

  for (const c of set.catalogues) {
    for (const kind of c.catalogue.kinds) {
      const id = eventNodeSrn(c.owner, kind);
      if (nodes.has(id)) continue;
      const actions = c.catalogue.actions[kind];
      const subjects = c.subjects?.[kind];
      nodes.set(id, {
        id,
        name: kind,
        ...(actions !== undefined ? { actions } : {}),
        ...(subjects !== undefined ? { subjects } : {}),
        ...(c.envelope !== undefined ? { envelope: c.envelope } : {}),
        declarations: [{ path: c.catalogue.path, symbol: c.catalogue.symbol }],
      });
    }
  }

  for (const site of sites) {
    const from = serviceSrnOf(site.service);
    const decl: EventDecl = { path: site.file, ...(site.symbol ? { symbol: site.symbol } : {}) };
    const provenance = site.source === "descriptor" ? "derived" : "authored";
    const events: string[] = [];
    for (const kind of site.kinds) {
      const srn = resolveEvent(site, kind, set).srn;
      if (!events.includes(srn)) events.push(srn);
      if (!nodes.has(srn)) nodes.set(srn, { id: srn, name: srn.slice(srn.indexOf("/") + 1), declarations: [] });
    }
    const hop = transportId(site.transport);
    const via = "queue" in site.transport ? "queue" : site.direction === "relay" ? undefined : "bus";
    const hopExtra = {
      ...(via !== undefined ? { via } : {}),
      events,
      ...(site.subjects !== undefined ? { subjects: site.subjects } : {}),
      ...(site.role !== null ? { role: site.role } : {}),
      provenance,
      declarations: [decl],
    } as const;
    if (site.direction === "consume") {
      edges.push({ type: "consumes", from, to: hop, ...hopExtra });
      for (const ev of events) {
        edges.push({
          type: "consumes",
          from,
          to: ev,
          ...(site.subjects !== undefined ? { subjects: site.subjects } : {}),
          ...(site.role !== null ? { role: site.role } : {}),
          provenance,
          declarations: [decl],
        });
      }
    } else {
      edges.push({ type: "calls", from, to: hop, ...hopExtra });
      if (site.direction === "emit") {
        for (const ev of events) edges.push({ type: "emits", from, to: ev, provenance, declarations: [decl] });
      }
    }
    if (site.dead_letter_queue !== null) {
      edges.push({ type: "calls", from, to: site.dead_letter_queue, via: "queue", provenance, declarations: [decl] });
    }
  }

  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    nodes: [...nodes.values()].sort((a, b) => cmp(a.id, b.id)),
    edges: edges.sort((a, b) => cmp(`${a.type}:${a.from}->${a.to}`, `${b.type}:${b.from}->${b.to}`)),
  };
}
