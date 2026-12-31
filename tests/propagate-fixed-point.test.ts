import { describe, expect, test } from "bun:test";
import {
  collectAnchorLeaves,
  type TrustAnchorExpr,
  type V1CallEdge,
  type V1Node,
  type V1Transition,
} from "../src/contracts/index";
import { computeStateAnchors, propagateCallAnchors } from "../src/core/graph/index";

const NODES: ReadonlyMap<string, V1Node> = new Map();
const QUEUE = "srn:res:cloudflare/queue/jobs";
const leaf = (name: string): TrustAnchorExpr => ({ srn: `srn:res:idp/${name}` });
const ROOT = leaf("root");
const door = (i: number | string): string => `srn:door:s${i}/run`;

function edge(from: string, to: string, trust_anchors: TrustAnchorExpr | null = null, accepts: string[] = []): V1CallEdge {
  return {
    id: `calls:${from}->${to}`, type: "calls", from, to, via: "https", in: accepts, out: [],
    trust_anchors, declarations: [], provenance: "derived",
  } as V1CallEdge;
}

function propagate(
  edges: readonly V1CallEdge[],
  states: ReadonlyMap<string, TrustAnchorExpr | null> = new Map(),
): Map<string, TrustAnchorExpr | null> {
  const map = new Map(edges.map((e) => [e.id, e]));
  propagateCallAnchors(map, NODES, states);
  return new Map([...map.values()].map((e) => [e.id, e.trust_anchors]));
}

const chain = (hops: number, root: TrustAnchorExpr | null): V1CallEdge[] => [
  edge("srn:svc:entry", door(0), root),
  ...Array.from({ length: hops }, (_, i) => edge(door(i), door(i + 1))),
];

const mint = (from: string[], to: string, anchor: TrustAnchorExpr): V1Transition =>
  ({
    name: `${from.join("+")}->${to}`, from: from.map((s) => `srn:obj:o/Job#${s}@1`), to: `srn:obj:o/Job#${to}@1`,
    owner: "o", anchor, declarations: [],
  }) as V1Transition;
const stateAnchor = (transitions: V1Transition[], state: string): TrustAnchorExpr | null | undefined =>
  computeStateAnchors(transitions, NODES).get(`srn:obj:o/Job#${state}`);

const reversed = <T>(items: readonly T[]): T[] => [...items].reverse();

/** Fastest of five runs, so a busy machine does not decide the result. */
function fastestMs(run: () => void): number {
  const once = (): number => {
    const start = performance.now();
    run();
    return performance.now() - start;
  };
  return Math.min(...Array.from({ length: 5 }, once));
}

describe("propagateCallAnchors fixed point", () => {
  // admits: algorithmic: a pass cap left the tail of a long chain null whenever edges were visited against the call direction.
  test("a 20-hop chain settles fully in either edge order", () => {
    for (const edges of [chain(20, ROOT), reversed(chain(20, ROOT))]) {
      expect([...propagate(edges).values()]).toEqual(edges.map(() => ROOT));
      expect(fastestMs(() => propagate(edges))).toBeLessThan(5);
    }
    expect([...propagate(reversed(chain(20, null))).values()].every((a) => a === null)).toBe(true);
  });

  // admits: algorithmic: a cycle has no edge whose callers are all anchored, so it must end as null instead of looping or vouching for itself.
  test("a 20-hop service cycle terminates unanchored in either edge order", () => {
    const cycle = [...chain(20, ROOT), edge(door(20), door(0))];
    for (const edges of [cycle, reversed(cycle)]) {
      const out = propagate(edges);
      expect(out.get(cycle[0]!.id)).toEqual(ROOT);
      expect([...out.values()].filter((a) => a !== null)).toHaveLength(1);
      expect(fastestMs(() => propagate(edges))).toBeLessThan(5);
    }
  });

  // admits: algorithmic: a hop that inherited from a consumer edge kept the anchor after an unanchored producer cleared that edge.
  test("an unanchored queue producer clears every hop behind the queue in any edge order", () => {
    const states = new Map([["srn:obj:o/Job#queued", ROOT]]);
    const consumer = edge(QUEUE, door("b"), null, ["srn:obj:o/Job#queued@1"]);
    const edges = [edge(door("b"), door("c")), consumer, edge("srn:svc:producer", QUEUE)];
    for (const order of [edges, reversed(edges)]) {
      expect([...propagate(order, states).values()]).toEqual([null, null, null]);
    }
  });

  // admits: algorithmic: rescanning every edge for each edge took seconds on a 500-service estate.
  test("500 services settle inside the budget", () => {
    const edges = reversed(chain(500, ROOT));
    expect([...propagate(edges).values()].every((a) => a !== null)).toBe(true);
    expect(fastestMs(() => propagate(edges))).toBeLessThan(25);
  });
});

describe("computeStateAnchors fixed point", () => {
  // admits: algorithmic: a pass cap dropped every anchor more than 12 transitions upstream.
  test("a 20-hop state chain requires every upstream anchor", () => {
    const transitions = Array.from({ length: 21 }, (_, i) => mint(i === 0 ? [] : [`s${i - 1}`], `s${i}`, leaf(`k${i}`)));
    expect(collectAnchorLeaves(stateAnchor(transitions, "s20"))).toHaveLength(21);
  });

  // admits: algorithmic: substituting a cyclic state into itself nests without end unless absorbed terms are dropped.
  test("cyclic states settle to an absorbed formula", () => {
    const [entry, retry, park] = [leaf("entry"), leaf("retry"), leaf("park")];
    expect(stateAnchor([mint([], "ready", entry), mint(["ready"], "ready", retry)], "ready")).toEqual({
      anyOf: [entry, retry],
    });
    const cycle = [mint([], "ready", entry), mint(["parked"], "ready", retry), mint(["ready"], "parked", park)];
    expect(stateAnchor(cycle, "ready")).toEqual({ anyOf: [{ allOf: [park, retry] }, entry] });
    expect(stateAnchor(cycle, "parked")).toEqual({ anyOf: [{ allOf: [entry, park] }, { allOf: [park, retry] }] });
  });

  // admits: algorithmic: a dense cycle has exponentially many proof paths, so the bound must hold and claim no more than each mint's own anchor.
  test("a dense cycle stays bounded", () => {
    const names = Array.from({ length: 12 }, (_, i) => `d${i}`);
    const dense = names.flatMap((to) => names.filter((n) => n !== to).map((from) => mint([from], to, leaf(`${from}-${to}`))));
    expect(collectAnchorLeaves(stateAnchor(dense, "d0"))).toHaveLength(11);
    expect(fastestMs(() => computeStateAnchors(dense, NODES))).toBeLessThan(200);
  });
});
