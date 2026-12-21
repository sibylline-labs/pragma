/**
 * Deterministic sorted JSON renderer for pragma 1.0.0-alpha1 graphs. Zero I/O.
 */

import { compareCodepoints } from "../../../contracts/errors";
import { GraphV1Schema, type GraphV1 } from "../../../contracts/v1/index";

export function renderV1Json(graph: GraphV1): string {
  const normalized = GraphV1Schema.parse({
    ...graph,
    nodes: [...graph.nodes].sort((a, b) => compareCodepoints(a.id, b.id)),
    edges: [...graph.edges].sort((a, b) => compareCodepoints(a.id, b.id)),
    transitions: [...graph.transitions].sort(
      (a, b) => compareCodepoints(a.name, b.name) || compareCodepoints(a.to, b.to),
    ),
  });
  return `${JSON.stringify(normalized, null, 2)}\n`;
}

export const renderJson = renderV1Json;
