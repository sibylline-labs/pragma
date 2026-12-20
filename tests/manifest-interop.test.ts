import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { GraphIngest } from "../src/contracts/graph-schema";
import { applyDelta, assembleGraph, diffGraphs, parseGraphFile, parseGraphTarget } from "../src/core/graph/index";
import { lintEstate } from "../src/core/lint/checks";
import { loadManifests } from "../src/io/manifest";
import { loadEstate } from "../src/io/workspace";

const scratchBase = join(resolve(import.meta.dir, ".."), "data/scratch");
mkdirSync(scratchBase, { recursive: true });
const tempRoots: string[] = [];
afterAll(() => {
  for (const d of tempRoots) rmSync(d, { recursive: true, force: true });
});

function makeTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(scratchBase, "interop-"));
  tempRoots.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), content, "utf8");
  }
  return dir;
}

const ROOT = `service: shop
kind: root
discover:
  paths: [apps]
keys:
  SIGNING_KEY:
    type: secret
    consumed_by: [web, srn:service:worker]
ungoverned:
  - LEGACY_TOKEN
  - { key: VENDOR_URL, reason: set by the vendor's installer, not by us }
`;
const KEY_SITE = `export interface WebEnv {
  /**
   * @pragma:key
   *   type: plain
   *   owner: web
   *   required: true
   */
  LOG_LEVEL: string;
  VENDOR_URL: string;
  LEGACY_TOKEN: string;
}
`;

describe("one manifest set read by both tools", () => {
  // admits: integration: ast-grep scans a file once per covering path, which only a real scan over overlapping roots shows
  test("overlapping root and leaf discover.paths scan each file once, and both ungoverned forms exempt", () => {
    const dir = makeTempRepo({
      "pragma.yaml": ROOT,
      "apps/web/pragma.yaml": "service: web\ndiscover:\n  paths: [src]\n",
      "apps/web/src/env.ts": KEY_SITE,
      "apps/worker/pragma.yaml": "service: worker\n",
    });
    const estate = loadEstate(dir);
    expect(estate.lifted.keys).toHaveLength(1);
    expect(lintEstate(estate)).toEqual([]);

    const graph = assembleGraph({ manifests: estate.manifests, lifted: estate.lifted, wranglers: estate.wranglers });
    const grants = graph.edges.filter((e) => e.to === "srn:config:shop/SIGNING_KEY").map((e) => e.from);
    expect(grants.sort()).toEqual(["srn:service:web", "srn:service:worker"]);
  });

  // admits: boundary-io: the manifest walk decides which files form the estate; a nested estate's root must not join it
  test("a nested kind: root manifest is an estate of its own", () => {
    const dir = makeTempRepo({
      "pragma.yaml": "service: tool\nkind: root\n",
      "examples/shop/pragma.yaml": ROOT,
      "examples/shop/apps/web/pragma.yaml": "service: web\n",
      "packages/cli/pragma.yaml": "service: cli\n",
    });
    expect(loadManifests(dir).map((m) => m.file)).toEqual(["packages/cli/pragma.yaml", "pragma.yaml"]);
    expect(loadManifests(join(dir, "examples/shop")).map((m) => m.file)).toEqual(["apps/web/pragma.yaml", "pragma.yaml"]);
  });
});

describe("GraphIngest 0.8.0 documents from other producers", () => {
  const doc = {
    schema_version: "0.8.0",
    source: "other-producer",
    generated_at: "2026-01-01T00:00:00.000Z",
    nodes: [
      { id: "srn:service:a", kind: "service", name: "a", authority: "git", provenance: "authored" },
      { id: "srn:service:b", kind: "service", name: "b" },
      { id: "srn:config:a/K", kind: "config_key", name: "K", category: "saas", trust_boundary: "api_key", derived_from: "a.yaml" },
    ],
    edges: [
      {
        id: "calls:a->b",
        type: "calls",
        from: "srn:service:a",
        to: "srn:service:b",
        env: "prod",
        acts: [{ act: "approve", from: ["draft", "pending"], to: "approved", admits: ["owner"], enforces: ["srn:contract:a/invariant/order/paid"] }],
      },
    ],
  };

  // admits: integration: zod strips unknown keys silently, so only a parse → delta apply → diff round trip shows the fields survive
  test("parse, apply a delta and diff without dropping fields", () => {
    const base = parseGraphFile(doc, "base.json");
    expect(base.nodes[2]).toMatchObject({ category: "saas", trust_boundary: "api_key", derived_from: "a.yaml" });
    expect(base.edges[0]!.env).toBe("prod");
    expect(base.edges[0]!.acts![0]).toMatchObject({ from: ["draft", "pending"], admits: ["owner"] });

    const delta = parseGraphTarget({
      kind: "pragma.graph-target",
      version: 1,
      baseline: { file: "base.json" },
      edges: { change: [{ id: "calls:a->b", set: { acts: [{ act: "approve", from: "draft" }] } }] },
    });
    const target = applyDelta(base, delta);
    expect(GraphIngest.safeParse(target).success).toBe(true);

    const single = { ...base, edges: [{ ...base.edges[0]!, acts: [{ act: "approve", from: "draft" }] }] };
    const listed = { ...base, edges: [{ ...base.edges[0]!, acts: [{ act: "approve", from: ["draft"] }] }] };
    expect(diffGraphs(single, listed).status).toBe("same");
  });
});
