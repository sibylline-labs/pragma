import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { GraphIngest, SCHEMA_VERSION } from "../src/contracts/graph-schema";
import { diffGraphs, renderDiffHtml, renderGraphHtml } from "../src/core/graph/index";
import { GRAPH_LAB_RUNTIME } from "../src/core/graph/html-runtime";

function sampleGraph(over?: {
  extraNodes?: Record<string, unknown>[];
  extraEdges?: Record<string, unknown>[];
  source?: string;
}) {
  return GraphIngest.parse({
    schema_version: SCHEMA_VERSION,
    source: over?.source ?? "acme-estate",
    generated_at: "2026-12-19T00:00:00.000Z",
    nodes: [
      { id: "srn:service:gateway", kind: "service", name: "gateway", authority: "git", provenance: "authored" },
      { id: "srn:service:billing", kind: "service", name: "billing", authority: "git", provenance: "authored" },
      { id: "srn:resource:db-main", kind: "resource", name: "db-main", authority: "git", provenance: "authored" },
      {
        id: "srn:event:acme/invoice.paid@1",
        kind: "event",
        name: "invoice.paid@1",
        envelope: "estate-envelope@1",
        authority: "git",
        provenance: "authored",
      },
      {
        id: "srn:entrypoint:gateway/webhooks-stripe",
        kind: "entrypoint",
        name: "webhooks-stripe",
        exposure: "webhook",
        auth: [{ kind: "webhook-hmac" }],
        principals: ["vendor"],
        impact_floor: "U1",
        authority: "git",
        provenance: "authored",
      },
      ...(over?.extraNodes ?? []),
    ],
    edges: [
      {
        id: "calls:srn:service:gateway->srn:service:billing",
        type: "calls",
        from: "srn:service:gateway",
        to: "srn:service:billing",
        provenance: "authored",
      },
      {
        id: "shares_resource:srn:service:billing->srn:resource:db-main",
        type: "shares_resource",
        from: "srn:service:billing",
        to: "srn:resource:db-main",
        provenance: "authored",
      },
      {
        id: "emits:srn:service:billing->srn:event:acme/invoice.paid@1",
        type: "emits",
        from: "srn:service:billing",
        to: "srn:event:acme/invoice.paid@1",
        provenance: "authored",
      },
      {
        id: "provides:srn:service:gateway->srn:entrypoint:gateway/webhooks-stripe",
        type: "provides",
        from: "srn:service:gateway",
        to: "srn:entrypoint:gateway/webhooks-stripe",
        provenance: "authored",
      },
      ...(over?.extraEdges ?? []),
    ],
  });
}

function extractEmbeddedPayload(html: string): Record<string, unknown> {
  const match = html.match(/<script id="pragma-data" type="application\/json">([\s\S]*?)<\/script>/);
  expect(match).not.toBeNull();
  return JSON.parse(match![1]!) as Record<string, unknown>;
}

describe("graph lab HTML renderer", () => {
  // admits: runtime-contract: embedded browser script is a template string opaque to tsc; compiling it with Function catches any syntax error before shipping.
  test("embedded graph lab runtime compiles as valid JavaScript", () => {
    expect(() => new Function(GRAPH_LAB_RUNTIME)).not.toThrow();
  });

  // admits: boundary-io: single-file HTML contract (zero CDN links, safe JSON script escaping, Dash palette tokens, layouts) is not checked by types or schemas.
  test("renderGraphHtml emits self-contained HTML with Dash tokens and safely escaped payload", () => {
    const graph = sampleGraph({
      extraNodes: [
        {
          id: "srn:service:xss-check",
          kind: "service",
          name: "</script><img onerror=1>",
          authority: "git",
          provenance: "authored",
        },
      ],
    });
    const html = renderGraphHtml(graph, "Custom <Title>");

    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("<title>Custom &lt;Title&gt;</title>");
    expect(html).not.toMatch(/<(script|link)[^>]+https?:\/\//i);
    expect(html).toContain("--gl-service:");
    expect(html).toContain("--gl-entrypoint:");
    expect(html).toContain('data-layout="bands"');
    expect(html).toContain('data-layout="radial"');
    expect(html).toContain('data-layout="web"');
    expect(html).not.toContain("</script><img onerror=1>");

    const payload = extractEmbeddedPayload(html);
    expect(payload.diff).toBeNull();
    const embeddedNodes = (payload.graph as { nodes: Array<{ id: string; name: string }> }).nodes;
    expect(embeddedNodes.find((n) => n.id === "srn:service:xss-check")?.name).toBe("</script><img onerror=1>");
  });

  // admits: integration: renderDiffHtml must union left/right graphs and carry diff marks + field changes into the explorer payload so removed nodes stay visible.
  test("renderDiffHtml embeds union graph with added, removed, and changed marks", () => {
    const left = sampleGraph({
      extraNodes: [
        { id: "srn:service:legacy", kind: "service", name: "legacy", authority: "git", provenance: "authored" },
      ],
      extraEdges: [
        {
          id: "calls:srn:service:gateway->srn:service:legacy",
          type: "calls",
          from: "srn:service:gateway",
          to: "srn:service:legacy",
          provenance: "authored",
        },
      ],
    });
    const right = sampleGraph({
      extraNodes: [
        { id: "srn:service:ledger", kind: "service", name: "ledger", authority: "git", provenance: "authored" },
      ],
      extraEdges: [
        {
          id: "calls:srn:service:billing->srn:service:ledger",
          type: "calls",
          from: "srn:service:billing",
          to: "srn:service:ledger",
          provenance: "authored",
        },
      ],
    });
    const body = diffGraphs(left, right);
    const html = renderDiffHtml(body, left, right);

    expect(html).toContain('id="gl-diff-only"');
    expect(html).toContain("+2");
    expect(html).toContain("-2");

    const payload = extractEmbeddedPayload(html);
    const diff = payload.diff as {
      status: string;
      summary: { added: number; removed: number; changed: number };
      nodes: Record<string, string>;
      edges: Record<string, string>;
    };
    expect(diff.status).toBe("differs");
    expect(diff.summary).toEqual({ added: 2, removed: 2, changed: 0 });
    expect(diff.nodes["srn:service:ledger"]).toBe("added");
    expect(diff.nodes["srn:service:legacy"]).toBe("removed");
    expect(diff.edges["calls:srn:service:billing->srn:service:ledger"]).toBe("added");
    expect(diff.edges["calls:srn:service:gateway->srn:service:legacy"]).toBe("removed");

    const nodeIds = new Set((payload.graph as { nodes: Array<{ id: string }> }).nodes.map((n) => n.id));
    expect(nodeIds.has("srn:service:legacy")).toBe(true);
    expect(nodeIds.has("srn:service:ledger")).toBe(true);
  });

  // admits: boundary-io: verifies the `pragma diff --format html --out` CLI wiring writes the HTML file cleanly without polluting stdout.
  test("pragma diff --format html --out writes a self-contained diff HTML file", () => {
    const dir = mkdtempSync(join(tmpdir(), "pragma-diff-html-"));
    try {
      const leftPath = join(dir, "left.json");
      const rightPath = join(dir, "right.json");
      const outPath = join(dir, "diff.html");
      writeFileSync(leftPath, JSON.stringify(sampleGraph()));
      writeFileSync(
        rightPath,
        JSON.stringify(
          sampleGraph({
            extraNodes: [
              { id: "srn:service:notify", kind: "service", name: "notify", authority: "git", provenance: "authored" },
            ],
          }),
        ),
      );

      const bin = resolve(import.meta.dir, "../bin/pragma.ts");
      const r = Bun.spawnSync([
        "bun",
        "--no-env-file",
        "--config=/dev/null",
        bin,
        "diff",
        leftPath,
        rightPath,
        "--format",
        "html",
        "--out",
        outPath,
      ]);
      expect(r.exitCode).toBe(0);
      expect(r.stdout.toString()).toBe("");
      expect(r.stderr.toString()).toContain("wrote html diff to");

      const html = readFileSync(outPath, "utf8");
      expect(html.startsWith("<!doctype html>")).toBe(true);
      expect(html).toContain("srn:service:notify");
      const payload = extractEmbeddedPayload(html);
      expect((payload.diff as { nodes: Record<string, string> }).nodes["srn:service:notify"]).toBe("added");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
