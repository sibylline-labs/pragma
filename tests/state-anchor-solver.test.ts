import { describe, expect, test } from "bun:test";
import { validateGraphV1, type GraphV1, type V1Transition } from "../src/contracts/index";
import { computeStateAnchors } from "../src/core/graph/index";

const PROBE = "eth_call:base:0x1111111111111111111111111111111111111111:0x1626ba7e";
const state = (i: number): string => `srn:obj:o/Job#s${i}@1`;

/** An externally anchored mint at the head, then estate-held anchors all the way down. */
const chain = (hops: number): V1Transition[] =>
  Array.from({ length: hops }, (_, k) => ({
    name: `t${k + 1}`, owner: "o", from: [state(k)], to: state(k + 1), declarations: [],
    anchor: k === 0 ? { srn: "srn:res:idp/root", probe: PROBE } : { srn: "srn:secret:o/KEY" },
  }));

describe("shared state-anchor solver", () => {
  // admits: integration: validateGraphV1 must still see the root anchor past any fixed number of hops
  test("the validator reports no self-forgeable state on a 20-hop externally rooted chain", () => {
    const states = Object.fromEntries(
      Array.from({ length: 21 }, (_, i) => [`s${i}`, i === 0 ? { kind: "entry" } : { kind: "minted", owner: "o", independent: true }]),
    );
    const graph = {
      nodes: [{ id: "srn:obj:o/Job", kind: "obj", name: "Job", owner: "o", states }],
      edges: [],
      transitions: chain(20),
    } as unknown as GraphV1;
    expect(validateGraphV1(graph).filter((f) => f.slug === "trust-self-forgeable")).toEqual([]);
  });

  // admits: algorithmic: a recursive dependency ordering overflows the stack on a deep chain listed tail first
  test("the solver settles a 100000-state chain listed in reverse", () => {
    const anchors = computeStateAnchors(chain(100000).reverse(), new Map());
    expect(anchors.get("srn:obj:o/Job#s100000")).toEqual({
      allOf: [{ srn: "srn:res:idp/root", probe: PROBE }, { srn: "srn:secret:o/KEY" }],
    });
  });
});
