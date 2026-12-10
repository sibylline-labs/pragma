/**
 * Projects resolved doors onto the graph: an `entrypoint` node per door, `host -provides->
 * door`, and `door -calls-> target` for each stated target and each delegated verifier (zero
 * new edge types). `deriveEntrypointGraph` is the pure projection a consumer with its own
 * graph builder reads; `applyEntrypointGraph` writes it into pragma's. Pure (zero I/O).
 */

import { compareCodepoints } from "../../contracts/errors";
import { serviceSrn } from "../../contracts/srn";
import type { GraphBuilder } from "../graph/assemble-builder";
import type { Door } from "./doors";
import type { DoorAuth, DoorExposure, DoorImpactFloor, DoorPrincipal } from "./types";

export interface EntrypointNodeSpec {
  readonly id: string;
  readonly name: string;
  readonly host: string;
  readonly provenance: "derived" | "authored";
  readonly exposure?: DoorExposure;
  readonly auth?: readonly DoorAuth[];
  readonly principals?: readonly DoorPrincipal[];
  readonly impact_floor?: DoorImpactFloor;
  readonly file: string;
  readonly symbol: string;
}

export interface EntrypointEdgeSpec {
  readonly type: "provides" | "calls";
  readonly from: string;
  readonly to: string;
  readonly provenance: "derived" | "authored";
  readonly file: string;
  readonly symbol: string;
}

export interface EntrypointGraph {
  readonly nodes: EntrypointNodeSpec[];
  readonly edges: EntrypointEdgeSpec[];
}

/** The doors' nodes and edges, first declaration of each door winning. Deterministic order. */
export function deriveEntrypointGraph(doors: readonly Door[]): EntrypointGraph {
  const nodes = new Map<string, EntrypointNodeSpec>();
  const edges: EntrypointEdgeSpec[] = [];
  for (const d of doors) {
    if (nodes.has(d.id)) continue; // a duplicate door is a lint error; the first one is drawn
    const provenance = d.source === "descriptor" ? "derived" : "authored";
    nodes.set(d.id, {
      id: d.id,
      name: d.door,
      host: serviceSrn(d.host),
      provenance,
      ...(d.effective_exposure ? { exposure: d.effective_exposure } : {}),
      ...(d.auth ? { auth: d.auth } : {}),
      ...(d.principals ? { principals: d.principals } : {}),
      ...(d.impact_floor ? { impact_floor: d.impact_floor } : {}),
      file: d.file,
      symbol: d.symbol,
    });
    edges.push({ type: "provides", from: serviceSrn(d.host), to: d.id, provenance, file: d.file, symbol: d.symbol });
    const targets = new Set(d.calls ?? []);
    for (const a of d.auth ?? []) if (a.kind === "delegated" && a.verified_by) targets.add(a.verified_by);
    for (const t of [...targets].sort(compareCodepoints)) {
      edges.push({ type: "calls", from: d.id, to: t, provenance: "derived", file: d.file, symbol: d.symbol });
    }
  }
  return { nodes: [...nodes.values()].sort((a, b) => compareCodepoints(a.id, b.id)), edges };
}

export function applyEntrypointGraph(builder: GraphBuilder, doors: readonly Door[], repo: string): void {
  const g = deriveEntrypointGraph(doors);
  for (const n of g.nodes) {
    const node = builder.ensureNode(n.id, "entrypoint", n.name);
    node.provenance = n.provenance;
    if (n.exposure) node.exposure = n.exposure;
    if (n.auth) node.auth = n.auth.map((a) => ({ ...a }));
    if (n.principals) node.principals = [...n.principals];
    if (n.impact_floor) node.impact_floor = n.impact_floor;
    node.declarations.push(builder.makeDecl(repo, n.file, n.symbol || undefined));
  }
  for (const e of g.edges) {
    builder.ensureNode(e.from);
    builder.ensureNode(e.to);
    builder.addEdge(e.type, e.from, e.to, { provenance: e.provenance, declarations: [builder.makeDecl(repo, e.file, e.symbol || undefined)] });
  }
}
