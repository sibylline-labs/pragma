import { describe, expect, test } from "bun:test";
import type { TrustAnchorExpr, V1CallEdge, V1Node } from "../src/contracts/index";
import { propagateCallAnchors } from "../src/core/graph/index";

const ANCHOR: TrustAnchorExpr = { srn: "srn:res:cloudflare/queue/tis-events" } as TrustAnchorExpr;

function edge(from: string, to: string, via: string, anchors: TrustAnchorExpr | null): V1CallEdge {
  return {
    id: `calls:${from}->${to}`,
    type: "calls",
    from,
    to,
    via,
    in: [],
    out: [],
    trust_anchors: anchors,
    declarations: [],
    provenance: {},
  } as unknown as V1CallEdge;
}

function run(edges: V1CallEdge[]): Map<string, V1CallEdge> {
  const map = new Map(edges.map((e) => [e.id, e]));
  propagateCallAnchors(map, new Map<string, V1Node>(), new Map());
  return map;
}

describe("propagateCallAnchors owner scoping", () => {
  // admits: a queue:push to a shared cloudflare queue must not anchor an unrelated cron->door edge (res owner is the platform, not a service); no cheaper rung sees the merged anchors.
  test("a push to a res queue does not leak into a cron res edge", () => {
    const cron = edge("srn:res:cloudflare/cron/darwin-poll", "srn:door:darwin/poll", "cron", null);
    const push = edge("srn:svc:other", "srn:res:cloudflare/queue/tis-events", "queue:push", ANCHOR);
    const out = run([cron, push]);
    expect(out.get(cron.id)?.trust_anchors).toBeNull();
  });

  // admits: pins that service-to-service inheritance through an anchored door still works after the res guard.
  test("a door edge still inherits when every incoming door edge is anchored", () => {
    const inner = edge("srn:door:a/rpc", "srn:door:b/work", "sync", null);
    const inbound = edge("srn:svc:z", "srn:door:a/rpc", "sync", ANCHOR);
    const out = run([inner, inbound]);
    expect(out.get(inner.id)?.trust_anchors).toEqual(ANCHOR);
  });

  // admits: pins queue consumer edges still derive from every producer.
  test("a queue consumer edge takes the producers' anchors", () => {
    const consume = edge("srn:res:cloudflare/queue/tis-events", "srn:door:a/consume", "queue:pull", null);
    const push = edge("srn:svc:other", "srn:res:cloudflare/queue/tis-events", "queue:push", ANCHOR);
    const out = run([consume, push]);
    expect(out.get(consume.id)?.trust_anchors).toEqual(ANCHOR);
  });
});
