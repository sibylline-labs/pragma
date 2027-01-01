import { describe, expect, test } from "bun:test";
import type { GraphV1, TrustAnchorExpr, V1Transition } from "../src/contracts/index";
import { diffV1Graphs } from "../src/core/verify/posture";

const leaf = (name: string): TrustAnchorExpr => ({ srn: `srn:res:idp/${name}` });
const any = (...anyOf: TrustAnchorExpr[]): TrustAnchorExpr => ({ anyOf });
const [A, B, C, X] = ["a", "b", "c", "x"].map(leaf) as [
  TrustAnchorExpr, TrustAnchorExpr, TrustAnchorExpr, TrustAnchorExpr,
];
const mint = (name: string, anchor: TrustAnchorExpr | null): V1Transition => ({
  name, owner: "srn:svc:o", from: [], to: "srn:obj:o/Job#done", anchor, declarations: [],
});
const graph = (...transitions: V1Transition[]): GraphV1 => ({
  schema_version: "1.0.0-alpha1", source: "test", generated_at: "1970-01-01T00:00:00.000Z",
  nodes: [], edges: [], transitions,
});
const weakened = (base: GraphV1, head: GraphV1): string[] =>
  diffV1Graphs(base, head).findings.map((f) => `${f.slug}:${f.symbol}`);

describe("diffV1Graphs with several mints of one state", () => {
  // admits: algorithmic: indexing base mints by state alone compared a mint with its sibling's anchor.
  test("an unchanged graph has no findings", () => {
    for (const x of [
      graph(mint("t1", A), mint("t2", B)),
      graph(mint("t1", any(A, B)), mint("t2", any(A, C))),
      graph(mint("t1", null), mint("t2", B)),
      graph(mint("t1", A), mint("t1", B)),
    ]) expect(weakened(x, x)).toEqual([]);
  });

  // admits: algorithmic: per-name matching must not hide a mint that takes a sibling's anchor or a new one.
  test("a weakened mint and a new weaker mint are reported", () => {
    const base = graph(mint("t1", A), mint("t2", B));
    expect(weakened(base, graph(mint("t1", B), mint("t2", B)))).toEqual(["posture-trust-lost:t1"]);
    expect(weakened(base, graph(mint("t1", A), mint("t2", any(A, B))))).toEqual(["posture-trust-lost:t2"]);
    expect(weakened(base, graph(mint("t1", A), mint("t2", B), mint("t3", X)))).toEqual(["posture-trust-lost:t3"]);
    expect(weakened(base, graph(mint("renamed", A), mint("t2", B)))).toEqual([]);
  });
});
