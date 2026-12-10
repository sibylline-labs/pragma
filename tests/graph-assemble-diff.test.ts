import { describe, expect, test } from "bun:test";
import { GraphIngest, SCHEMA_VERSION } from "../src/contracts/graph-schema";
import type { LoadedManifest } from "../src/contracts/manifest-schema";
import {
  assembleGraph,
  checkBaselineSha,
  diffGraphs,
  gateDiff,
  parseGraphTarget,
  renderDiffMermaid,
  renderGraphHtml,
  renderGraphMermaid,
  sha256Hex,
  applyDelta,
} from "../src/core/graph/index";
import type { LiftedPragmas } from "../src/core/pragma/index";

const EMPTY_LIFTED: LiftedPragmas = {
  seams: [],
  seam_errors: [],
  keys: [],
  key_errors: [],
  key_sites: [],
  uses: [],
  uses_errors: [],
  emits: [],
  emits_errors: [],
  queues: [],
  queue_errors: [],
  acts: [],
  acts_errors: [],
  consumes: [],
  consumes_errors: [],
  entries: [],
  entry_errors: [],
};

describe("graph assembly, target delta engine, and renderers", () => {
  // admits: algorithmic: pins multi-pass graph assembly, pragma-wins key overlay, secret default-deny asymmetry, and most-specific path attribution
  test("assembles deterministic GraphIngest with pragma-wins key overlay, secret default-deny asymmetry, and most-specific path attribution", () => {
    const manifests: LoadedManifest[] = [
      {
        file: "pragma.yaml",
        dir: "",
        isRoot: true,
        manifest: {
          service: "acme",
          kind: "root",
          discover: { paths: ["packages/shared"] },
          keys: {
            LOG_LEVEL: { type: "plain", owner: "platform" },
            ROOT_SECRET: { type: "secret", owner: "platform" },
          },
        },
      },
      {
        file: "services/api/pragma.yaml",
        dir: "services/api",
        isRoot: false,
        manifest: {
          service: "api",
          discover: { paths: ["src"], reads: ["packages/shared"] },
          envs: { staging: { target: "cloudflare-worker" }, "eu-west-1": { target: "gke" } },
        },
      },
      {
        file: "services/billing/pragma.yaml",
        dir: "services/billing",
        isRoot: false,
        manifest: {
          service: "billing",
          discover: { paths: ["src"] },
          exclude_keys: ["LOG_LEVEL"],
        },
      },
    ];

    const lifted: LiftedPragmas = {
      ...EMPTY_LIFTED,
      keys: [
        {
          file: "packages/shared/config.ts",
          line: 4,
          marker_line: 2,
          key: "SHARED_REGION",
          symbol: "SharedEnv.SHARED_REGION",
          class: "SharedEnv",
          type: "plain",
          owner: "platform",
          srn: null,
          category: null,
          trust_boundary: null,
          created_at: null,
        },
        {
          file: "services/billing/src/env.ts",
          line: 6,
          marker_line: 3,
          key: "STRIPE_KEY",
          symbol: "BillingEnv.STRIPE_KEY",
          class: "BillingEnv",
          type: "secret",
          owner: "billing",
          srn: "srn:resource:stripe/service/stripe",
          category: "saas",
          trust_boundary: "api_key",
          created_at: null,
        },
      ],
      seams: [
        {
          file: "services/api/src/checkout.ts",
          line: 10,
          marker_line: 11,
          symbol: "charge",
          class: null,
          calls: "srn:service:billing",
          via: "https",
          gated_by: ["srn:flag:api/new_checkout"],
          contract: "srn:contract:billing/charge",
        },
      ],
    };

    const g1 = assembleGraph({ manifests, lifted, generatedAt: "2026-01-01T00:00:00.000Z" });
    const g2 = assembleGraph({ manifests: [...manifests].reverse(), lifted, generatedAt: "2026-01-01T00:00:00.000Z" });
    // A push is refused by the ingest server unless every node, referenced ones included, states both.
    expect(g1.nodes.filter((n) => n.authority === undefined || n.provenance === undefined)).toEqual([]);
    expect(JSON.stringify(g1)).toBe(JSON.stringify(g2));

    const edgeIds = new Set(g1.edges.map((e) => e.id));
    // Plain root key inherited by api, excluded by billing
    expect(edgeIds.has("consumes:srn:service:api->srn:config:acme/LOG_LEVEL")).toBe(true);
    expect(edgeIds.has("consumes:srn:service:billing->srn:config:acme/LOG_LEVEL")).toBe(false);
    // Root secret default-deny: neither leaf consumes ROOT_SECRET
    expect(edgeIds.has("consumes:srn:service:api->srn:config:acme/ROOT_SECRET")).toBe(false);
    expect(edgeIds.has("consumes:srn:service:billing->srn:config:acme/ROOT_SECRET")).toBe(false);
    // Leaf secret grants itself and links to vendor resource
    expect(edgeIds.has("consumes:srn:service:billing->srn:config:billing/STRIPE_KEY")).toBe(true);
    expect(edgeIds.has("consumes:srn:config:billing/STRIPE_KEY->srn:resource:stripe/service/stripe")).toBe(true);
    // Read-scope plain key flows to api via discover.reads
    expect(edgeIds.has("consumes:srn:service:api->srn:config:acme/SHARED_REGION")).toBe(true);
    // Open EnvSlug values preserved in env_mappings
    expect(g1.env_mappings?.map((m) => `${m.service}:${m.env}`)).toEqual(["api:staging", "api:eu-west-1"]);
  });

  // admits: algorithmic: verifies pragma.graph-target and eris.graph-target delta apply, sha drift, conflict, orphan-edge, immutable-field, and dangling-endpoint refusals
  test("applies pragma.graph-target and eris.graph-target deltas and enforces strict refusals", () => {
    const baseline = GraphIngest.parse({
      schema_version: SCHEMA_VERSION,
      source: "pragma-test",
      generated_at: "2026-01-01T00:00:00.000Z",
      nodes: [
        { id: "srn:service:api", kind: "service", name: "api", declarations: [] },
        { id: "srn:service:billing", kind: "service", name: "billing", declarations: [] },
      ],
      edges: [
        { id: "calls:srn:service:api->srn:service:billing", type: "calls", from: "srn:service:api", to: "srn:service:billing", via: "https" },
      ],
    });
    const baselineBytes = JSON.stringify(baseline);
    const sha = sha256Hex(baselineBytes);

    for (const kind of ["pragma.graph-target", "eris.graph-target"] as const) {
      const delta = parseGraphTarget({
        kind,
        version: 1,
        baseline: { file: "baseline.json", sha256: sha },
        nodes: { add: [{ id: "srn:service:ledger", kind: "service", name: "ledger" }] },
        edges: {
          add: [
            {
              id: "calls:srn:service:billing->srn:service:ledger",
              type: "calls",
              from: "srn:service:billing",
              to: "srn:service:ledger",
              via: "grpc",
              gated_by: [],
            },
          ],
        },
        why: { "srn:service:ledger": "new ledger service" },
      });
      checkBaselineSha(baselineBytes, delta.baseline.sha256, "baseline.json");
      const target = applyDelta(baseline, delta);
      expect(target.nodes.map((n) => n.id)).toContain("srn:service:ledger");
      const d = diffGraphs(baseline, target);
      expect(d.status).toBe("differs");
      expect(d.nodes.added).toHaveLength(1);
      expect(d.edges.added[0]!.gated_by).toEqual([]);
    }

    // Refusals: sha drift, immutable kind mutation, retire status, orphan edge, dangling endpoint
    expect(() => checkBaselineSha(baselineBytes, "0".repeat(64), "baseline.json")).toThrow(/baseline\.sha256/);
    expect(() =>
      parseGraphTarget({
        kind: "pragma.graph-target",
        version: 1,
        baseline: { file: "b.json" },
        nodes: { change: [{ id: "srn:service:api", set: { kind: "resource" } }] },
      }),
    ).toThrow(/immutable/);
    expect(() =>
      parseGraphTarget({
        kind: "pragma.graph-target",
        version: 1,
        baseline: { file: "b.json" },
        nodes: { change: [{ id: "srn:service:api", set: { status: "retired" } }] },
      }),
    ).toThrow(/status/);
    expect(() =>
      applyDelta(
        baseline,
        parseGraphTarget({
          kind: "pragma.graph-target",
          version: 1,
          baseline: { file: "b.json" },
          nodes: { remove: ["srn:service:billing"] },
        }),
      ),
    ).toThrow(/orphan/);
    expect(() =>
      applyDelta(
        baseline,
        parseGraphTarget({
          kind: "pragma.graph-target",
          version: 1,
          baseline: { file: "b.json" },
          edges: {
            add: [{ id: "calls:srn:service:api->srn:service:ghost", type: "calls", from: "srn:service:api", to: "srn:service:ghost" }],
          },
        }),
      ),
    ).toThrow(/not a node in target/);
  });

  // admits: algorithmic: pins 3-way (B, T, M) set-partition delta-invariance so unmeasured legs excuse unchanged background but never suppress intended additions
  test("preserves absent vs empty-array semantics and gate delta-invariance over unmeasured legs", () => {
    const baseline = GraphIngest.parse({
      schema_version: SCHEMA_VERSION,
      source: "test",
      generated_at: "2026-01-01T00:00:00.000Z",
      nodes: [
        { id: "srn:service:api", kind: "service", name: "api", declarations: [{ repo: "r", path: "pragma.yaml", commit_sha: "a", derived_at: "2026-01-01T00:00:00.000Z" }] },
        { id: "srn:service:bg", kind: "service", name: "bg" },
        { id: "srn:service:newsvc", kind: "service", name: "newsvc" },
      ],
      edges: [
        { id: "calls:srn:service:api->srn:service:bg", type: "calls", from: "srn:service:api", to: "srn:service:bg", via: "cdc" },
      ],
    });
    const target = applyDelta(
      baseline,
      parseGraphTarget({
        kind: "pragma.graph-target",
        version: 1,
        baseline: { file: "b.json" },
        edges: {
          add: [{ id: "calls:srn:service:api->srn:service:newsvc", type: "calls", from: "srn:service:api", to: "srn:service:newsvc", via: "cdc" }],
        },
      }),
    );
    const rendered = GraphIngest.parse({
      ...baseline,
      edges: [],
    });
    const leg = [{ leg: "cdc", reason: "offline", match: { via: "cdc" } }];
    // Background edge is excused as unmeasured, but the intended addition fails as unmeasured_intended
    const res = gateDiff(target, [{ graph: rendered, unmeasured: leg }], { baseline });
    expect(res.failed).toBe(true);
    expect(res.body.gate?.unmeasured[0]?.edges).toEqual(["calls:srn:service:api->srn:service:bg"]);
    expect(res.body.gate?.unmeasured_intended).toEqual(["calls:srn:service:api->srn:service:newsvc"]);

    // Absent vs [] stays distinct in diffGraphs
    const withAbsent = GraphIngest.parse({
      ...baseline,
      edges: [{ id: "calls:srn:service:api->srn:service:bg", type: "calls", from: "srn:service:api", to: "srn:service:bg" }],
    });
    const withEmpty = GraphIngest.parse({
      ...baseline,
      edges: [{ id: "calls:srn:service:api->srn:service:bg", type: "calls", from: "srn:service:api", to: "srn:service:bg", gated_by: [] }],
    });
    const absVsEmpty = diffGraphs(withAbsent, withEmpty);
    expect(absVsEmpty.status).toBe("differs");
    expect(absVsEmpty.edges.changed[0]?.fields[0]).toEqual({ field: "gated_by", state: "stated", right: [] });
  });

  // admits: algorithmic: verifies Mermaid flowchart, PR diff Mermaid +/-/~ classes, and offline HTML completeness with zero external URLs
  test("renders valid Mermaid flowchart, PR diff Mermaid, and self-contained interactive HTML with zero external URLs", () => {
    const g1 = GraphIngest.parse({
      schema_version: SCHEMA_VERSION,
      source: "acme",
      generated_at: "2026-01-01T00:00:00.000Z",
      nodes: [
        { id: "srn:service:api", kind: "service", name: "api" },
        { id: "srn:resource:stripe/service/stripe", kind: "resource", name: "stripe" },
      ],
      edges: [
        { id: "calls:srn:service:api->srn:resource:stripe/service/stripe", type: "calls", from: "srn:service:api", to: "srn:resource:stripe/service/stripe", via: "https" },
      ],
    });
    const g2 = GraphIngest.parse({
      ...g1,
      nodes: [...g1.nodes, { id: "srn:service:worker", kind: "service", name: "worker" }],
      edges: [
        ...g1.edges,
        { id: "calls:srn:service:api->srn:service:worker", type: "calls", from: "srn:service:api", to: "srn:service:worker", via: "queue" },
      ],
    });

    const m = renderGraphMermaid(g2);
    expect(m).toContain("flowchart LR");
    expect(m).toContain("-->|\"calls (https)\"|");
    expect(m).toContain("-->|\"calls (queue)\"|");

    const diff = diffGraphs(g1, g2);
    const dm = renderDiffMermaid(diff, g2);
    expect(dm).toContain(":::added");
    expect(dm).toContain("+ worker");
    expect(dm).toContain("stroke:#22c55e");

    const html = renderGraphHtml(g2);
    expect(html).toContain("<!doctype html>");
    expect(html).toContain('id="pragma-data"');
    // Self-contained: no external CDN script/stylesheet/font links (SVG xmlns is an XML namespace URI, not a fetch)
    expect(html).not.toMatch(/<(?:script|link|img)[^>]+(?:src|href)="https?:\/\//i);
    expect(html).not.toContain("</script><script>alert");
  });
});
