/**
 * Projects resolved doors onto the graph: an `entrypoint` node per door, `host -provides->
 * door`, and `door -calls-> target` for each stated target and each delegated verifier
 * (`PRD`: zero new edge types). Pure (zero I/O).
 */

import { serviceSrn } from "../../contracts/srn";
import type { GraphBuilder } from "../graph/assemble-builder";
import type { Door } from "./doors";

export function applyEntrypointGraph(builder: GraphBuilder, doors: readonly Door[], repo: string): void {
  for (const d of doors) {
    const node = builder.ensureNode(d.id, "entrypoint", d.door);
    if (node.declarations.length > 0) continue; // first declaration wins; duplicates are a lint error
    node.provenance = d.source === "descriptor" ? "derived" : "authored";
    if (d.effective_exposure) node.exposure = d.effective_exposure;
    if (d.auth) node.auth = d.auth.map((a) => ({ ...a }));
    if (d.principals) node.principals = [...d.principals];
    if (d.impact_floor) node.impact_floor = d.impact_floor;
    node.declarations.push(builder.makeDecl(repo, d.file, d.symbol || undefined));
    const host = serviceSrn(d.host);
    builder.ensureNode(host);
    builder.addEdge("provides", host, d.id, { provenance: node.provenance, declarations: [builder.makeDecl(repo, d.file, d.symbol || undefined)] });
    const targets = new Set(d.calls ?? []);
    for (const a of d.auth ?? []) if (a.kind === "delegated" && a.verified_by) targets.add(a.verified_by);
    for (const t of targets) {
      builder.ensureNode(t);
      builder.addEdge("calls", d.id, t, { provenance: "derived", declarations: [builder.makeDecl(repo, d.file, d.symbol || undefined)] });
    }
  }
}
