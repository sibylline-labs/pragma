import { describe, expect, test } from "bun:test";
import {
  isTrustAnchorWeakened,
  type GraphV1,
  type TrustAnchorExpr,
  type TrustAnchorLeaf,
  type V1CallEdge,
} from "../src/contracts/index";
import { diffV1Graphs } from "../src/core/verify/posture";

const NO_READS: ReadonlySet<string> = new Set();
const leaf = (name: string): TrustAnchorLeaf => ({ srn: `srn:res:idp/${name}` });
const all = (...allOf: TrustAnchorExpr[]): TrustAnchorExpr => ({ allOf });
const any = (...anyOf: TrustAnchorExpr[]): TrustAnchorExpr => ({ anyOf });
const weakened = (base: TrustAnchorExpr, head: TrustAnchorExpr): boolean =>
  isTrustAnchorWeakened(base, head, NO_READS, NO_READS).weakened;

const [A, B, C, D, E] = ["a", "b", "c", "d", "e"].map(leaf) as [
  TrustAnchorLeaf, TrustAnchorLeaf, TrustAnchorLeaf, TrustAnchorLeaf, TrustAnchorLeaf,
];
const QUORUM = any(all(A, B), all(C, D));

function holds(expr: TrustAnchorExpr, held: ReadonlySet<string>): boolean {
  if ("srn" in expr) return held.has(expr.srn);
  return "allOf" in expr ? expr.allOf.every((c) => holds(c, held)) : expr.anyOf.some((c) => holds(c, held));
}

function impliesByTruthTable(head: TrustAnchorExpr, base: TrustAnchorExpr, srns: readonly string[]): boolean {
  for (let mask = 0; mask < 1 << srns.length; mask++) {
    const held = new Set(srns.filter((_, i) => mask & (1 << i)));
    if (holds(head, held) && !holds(base, held)) return false;
  }
  return true;
}

/** `cover` needs one leaf of every neighbouring pair on a ring; `pair` needs both leaves of some pair. */
function ring(size: number): { cover: TrustAnchorExpr; pair: TrustAnchorExpr } {
  const at = (i: number) => leaf(`r${i % size}`);
  const pairs = Array.from({ length: size }, (_, i) => [at(i), at(i + 1)] as const);
  return { cover: all(...pairs.map((p) => any(...p))), pair: any(...pairs.map((p) => all(...p))) };
}

describe("isTrustAnchorWeakened implication", () => {
  // admits: algorithmic: a change confined to anyOf branches was invisible to the mandatory-leaf comparison; no type sees formula meaning.
  test("a quorum drop and an added alternative are weakenings", () => {
    expect(weakened(QUORUM, any(A, B, C, D, E))).toBe(true);
    expect(weakened(QUORUM, any(all(A, B), C))).toBe(true);
    expect(weakened(any(A, B), any(A, B, C))).toBe(true);
    expect(weakened(all(A, any(B, C)), any(A, B, C))).toBe(true);
    expect(isTrustAnchorWeakened(QUORUM, any(all(A, B), C), NO_READS, NO_READS).reason).toContain(
      "accepts srn:res:idp/c,",
    );
  });

  // admits: algorithmic: an over-strict comparison would block equivalent rewrites and tightenings.
  test("tightened, reordered and rewritten formulas are not weakenings", () => {
    expect(weakened(any(A, B), all(A, B))).toBe(false);
    expect(weakened(any(A, B), any(B, A))).toBe(false);
    expect(weakened(QUORUM, all(A, B))).toBe(false);
    expect(weakened(all(A, any(B, C)), any(all(C, A), all(B, A)))).toBe(false);
    expect(weakened(any(A, all(A, B)), A)).toBe(false);
  });

  // admits: algorithmic: a wrong branch in either enumeration gives a wrong verdict on some formula shape.
  test("agrees with a truth table over generated formulas", () => {
    let seed = 7;
    const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const pool = ["a", "b", "c", "d", "e"].map(leaf);
    const formula = (depth: number): TrustAnchorExpr => {
      if (depth === 0 || next(4) === 0) return pool[next(pool.length)]!;
      const kids = Array.from({ length: 2 + next(2) }, () => formula(depth - 1));
      return next(2) === 0 ? all(...kids) : any(...kids);
    };
    const srns = pool.map((l) => l.srn);
    const verdicts = { true: 0, false: 0 };
    for (let i = 0; i < 400; i++) {
      const base = formula(3);
      const head = i % 2 === 0 ? formula(3) : all(formula(2), base);
      const expected = !impliesByTruthTable(head, base, srns);
      expect({ base, head, weakened: weakened(base, head) }).toEqual({ base, head, weakened: expected });
      verdicts[`${expected}`]++;
    }
    expect(Math.min(verdicts.true, verdicts.false)).toBeGreaterThan(50);
  });

  // admits: algorithmic: each size regime takes a different path, and the last must fail closed without flagging an unchanged formula.
  test("large formulas stay exact, and an unprovable change is a weakening", () => {
    const pairs = Array.from({ length: 20 }, (_, i) => [leaf(`x${i}`), leaf(`y${i}`)] as const);
    const wideAny = any(...pairs.map((p) => all(...p)));
    const wideAll = all(...pairs.map((p) => any(...p)));
    expect(weakened(wideAny, any(...[...pairs].reverse().map((p) => all(...p))))).toBe(false);
    expect(weakened(wideAny, any(...pairs.map((p) => all(...p)), A))).toBe(true);
    expect(weakened(wideAll, all(...[...pairs].reverse().map((p) => any(...p))))).toBe(false);
    expect(weakened(wideAll, all(...pairs.slice(1).map((p) => any(...p))))).toBe(true);

    expect(weakened(ring(13).pair, ring(13).cover)).toBe(false);
    expect(weakened(ring(14).pair, ring(14).cover)).toBe(true);

    const { cover, pair } = ring(17);
    expect(isTrustAnchorWeakened(pair, cover, NO_READS, NO_READS).reason).toContain("too large");
    const tooLarge = all(cover, pair);
    expect(weakened(tooLarge, all(pair, cover))).toBe(false);
  });

  // admits: integration: the gate must surface the implication verdict as a blocking finding on the edge.
  test("a quorum drop on a call edge is posture-trust-lost", () => {
    const graph = (trust_anchors: TrustAnchorExpr): GraphV1 => ({
      schema_version: "1.0.0-alpha1",
      source: "test",
      generated_at: "1970-01-01T00:00:00.000Z",
      nodes: [],
      edges: [{
        id: "calls:srn:svc:a->srn:door:b/pay", type: "calls", from: "srn:svc:a", to: "srn:door:b/pay", via: "https",
        in: [], out: [], trust_anchors, declarations: [], provenance: "derived",
      } as V1CallEdge],
      transitions: [],
    });
    const findings = (head: TrustAnchorExpr) =>
      diffV1Graphs(graph(QUORUM), graph(head)).findings.map((f) => `${f.tier}:${f.slug}`);
    expect(findings(any(A, B, C, D, E))).toEqual(["error:posture-trust-lost"]);
    expect(findings(any(all(D, C), all(B, A)))).toEqual([]);
  });
});
