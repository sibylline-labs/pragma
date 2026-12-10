import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION, type GraphIngest } from "../src/contracts/graph-schema";
import { diffGraphs, gateDiff } from "../src/core/graph/index";
import {
  BOUNDARY_RULE_RISK,
  boundaryCheckToRiskScore,
  clampRiskList,
  clampRiskText,
  formatCheckLinearExtension,
  formatDiffLinearExtension,
  formatLinearExtension,
  formatRiskScoreExtension,
  graphDiffToRiskScore,
  LINEAR_RISK_MAX_AREA_NAME,
  LINEAR_RISK_MAX_AREAS,
  LINEAR_RISK_MAX_EXPLANATION,
  LINEAR_RISK_MAX_EXPLANATIONS,
  type LinearExtensionEnvelope,
} from "../src/index";
import { BOUNDARY_RULES } from "../src/contracts/errors";

const SAMPLE_SHA = "ab12".repeat(10);
const UPPER_SHA = "AB12".repeat(10);

function parseCommentPayload(block: string): LinearExtensionEnvelope {
  expect(block.startsWith("<!-- linear:extension ")).toBe(true);
  expect(block.endsWith(" -->")).toBe(true);
  const inner = block.slice("<!-- linear:extension ".length, -" -->".length);
  expect(inner.includes("-->")).toBe(false);
  expect(inner.includes("--!>")).toBe(false);
  expect(inner.includes("<!--")).toBe(false);
  return JSON.parse(inner) as LinearExtensionEnvelope;
}

function makeGraph(nodes: GraphIngest["nodes"], edges: GraphIngest["edges"]): GraphIngest {
  return {
    schema_version: SCHEMA_VERSION,
    source: "unit-test",
    generated_at: "2026-01-01T00:00:00.000Z",
    nodes,
    edges,
    observations: [],
    verdicts: [],
    bindings: [],
    proposals: [],
    probe_definitions: [],
  };
}

describe("linear:extension v1 encoder and Pragma riskScore mappers", () => {
  // admits: algorithmic: verifies canonical JSON serialization, optional field omission, lowercase SHA normalization, and wrapper syntax
  test("renders valid linear:extension v1 blocks with riskScore and optional onBehalfOf/visible fields", () => {
    const block = formatLinearExtension({
      version: 1,
      visible: true,
      plugins: [
        { plugin: "onBehalfOf", agent: "opencode", model: "  gemini-4  " },
        {
          plugin: "riskScore",
          sha: UPPER_SHA,
          level: 2,
          override: true,
          explanations: ["  1 new service edge  "],
          areas: [{ name: "  Pragma Boundaries  ", level: 1, explanation: "  All rules satisfied  " }],
        },
      ],
    });

    const parsed = parseCommentPayload(block);
    expect(parsed).toEqual({
      version: 1,
      visible: true,
      plugins: [
        { plugin: "onBehalfOf", agent: "opencode", model: "gemini-4" },
        {
          plugin: "riskScore",
          sha: SAMPLE_SHA,
          level: 2,
          override: true,
          explanations: ["1 new service edge"],
          areas: [{ name: "Pragma Boundaries", level: 1, explanation: "All rules satisfied" }],
        },
      ],
    });

    const minimal = parseCommentPayload(formatRiskScoreExtension({ level: 1 }));
    expect(minimal).toEqual({
      version: 1,
      plugins: [{ plugin: "riskScore", level: 1 }],
    });
    expect(Object.keys(minimal.plugins[0]!)).toEqual(["plugin", "level"]);
  });

  // admits: algorithmic: Linear silently drops the entire score on any unknown key or out-of-range runtime value; runtime validation catches untyped/JS callers
  test("rejects unknown fields, out-of-range levels, invalid SHAs, multiline names, and over-bound arrays in strict validator", () => {
    expect(() =>
      formatLinearExtension({
        version: 1,
        extraRoot: true,
        plugins: [{ plugin: "riskScore", level: 1 }],
      } as unknown as LinearExtensionEnvelope),
    ).toThrow(/unknown field "extraRoot"/);

    expect(() =>
      formatRiskScoreExtension({
        level: 1,
        unknownKey: "nope",
      } as unknown as Parameters<typeof formatRiskScoreExtension>[0]),
    ).toThrow(/unknown field "unknownKey"/);

    expect(() =>
      formatRiskScoreExtension({
        level: 1,
        areas: [{ name: "Area", level: 1, severity: "high" } as unknown as { name: string; level: 1 }],
      }),
    ).toThrow(/unknown field "severity"/);

    expect(() => formatRiskScoreExtension({ level: 0 as 1 })).toThrow(/integer from 1 to 4/);
    expect(() => formatRiskScoreExtension({ level: 5 as 4 })).toThrow(/integer from 1 to 4/);
    expect(() => formatRiskScoreExtension({ level: 1.5 as 1 })).toThrow(/integer from 1 to 4/);
    expect(() => formatRiskScoreExtension({ level: 1, sha: "not-a-sha" })).toThrow(/40-character hexadecimal/);
    expect(() => formatRiskScoreExtension({ level: 1, sha: "g".repeat(40) })).toThrow(/40-character hexadecimal/);
    expect(() =>
      formatRiskScoreExtension({
        level: 1,
        areas: [{ name: "line1\nline2", level: 1 }],
      }),
    ).toThrow(/single-line string/);
    expect(() =>
      formatRiskScoreExtension({
        level: 1,
        areas: [{ name: "   ", level: 1 }],
      }),
    ).toThrow(/1\.\.60/);
    expect(() =>
      formatRiskScoreExtension({
        level: 1,
        areas: [{ name: "x".repeat(61), level: 1 }],
      }),
    ).toThrow(/1\.\.60/);
    expect(() =>
      formatRiskScoreExtension({
        level: 1,
        explanations: ["y".repeat(201)],
      }),
    ).toThrow(/1\.\.200/);
    expect(() =>
      formatRiskScoreExtension({
        level: 1,
        explanations: Array.from({ length: 9 }, (_, i) => `item ${i}`),
      }),
    ).toThrow(/at most 8/);
    expect(() =>
      formatRiskScoreExtension({
        level: 1,
        areas: Array.from({ length: 9 }, (_, i) => ({ name: `area-${i}`, level: 1 as const })),
      }),
    ).toThrow(/at most 8/);
  });

  // admits: algorithmic: verifies HTML comment close sequences never appear inside the serialized payload while decoded strings stay intact
  test("escapes --> and --!> sequences inside JSON strings without breaking JSON.parse round-trip or decoded length bounds", () => {
    const tricky = "edge srn:service:alpha --> srn:service:beta and <!-- nested --!> marker";
    const block = formatRiskScoreExtension({
      level: 3,
      explanations: [tricky],
      areas: [{ name: "Flow a --> b", level: 3, explanation: tricky }],
    });

    // Only the final closing ` -->` delimiter may exist in the rendered HTML comment
    expect(block.indexOf("-->")).toBe(block.length - 3);
    expect(block.includes("--!>")).toBe(false);

    const parsed = parseCommentPayload(block);
    const plugin = parsed.plugins[0]!;
    if (plugin.plugin !== "riskScore") throw new Error("expected riskScore");
    expect(plugin.explanations).toEqual([tricky]);
    expect(plugin.areas?.[0]?.name).toBe("Flow a --> b");
    expect(plugin.areas?.[0]?.explanation).toBe(tricky);
  });

  // admits: algorithmic: verifies UTF-16 high-surrogate boundary backoff and <=8 / <=60 / <=200 clamping on large finding sets
  test("clamps overlong explanations, area names, surrogate pairs, and >8 finding lists within Linear v1 bounds", () => {
    // Place an emoji (2 UTF-16 code units: lead + trail surrogate) right across the cut point (57 - 1 = index 56)
    const astral = `${"a".repeat(56)}\u{1F680}${"b".repeat(20)}`;
    const clampedName = clampRiskText(`  multi\nline\t${astral}  `, LINEAR_RISK_MAX_AREA_NAME);
    expect(clampedName.length).toBeLessThanOrEqual(LINEAR_RISK_MAX_AREA_NAME);
    expect(clampedName.includes("\n")).toBe(false);
    // Ensure valid UTF-16 (no lone surrogates)
    expect(Buffer.from(clampedName, "utf8").toString("utf8")).toBe(clampedName);

    const many = Array.from({ length: 14 }, (_, i) => `finding-${i}-${"x".repeat(240)}`);
    const clampedList = clampRiskList(many, LINEAR_RISK_MAX_EXPLANATIONS, LINEAR_RISK_MAX_EXPLANATION, "more finding(s)");
    expect(clampedList).toHaveLength(LINEAR_RISK_MAX_EXPLANATIONS);
    for (const entry of clampedList) {
      expect(entry.length).toBeLessThanOrEqual(LINEAR_RISK_MAX_EXPLANATION);
    }
    expect(clampedList[LINEAR_RISK_MAX_EXPLANATIONS - 1]).toContain("(+6 more finding(s))");
  });

  // admits: algorithmic: verifies risk level escalation and deterministic area grouping across all BoundaryRule classes
  test("maps boundaryCheckToRiskScore across clean (level 1), hygiene drift (level 2), delta-unchecked (level 3), and boundary violations (level 4)", () => {
    expect(Object.keys(BOUNDARY_RULE_RISK).sort()).toEqual([...BOUNDARY_RULES].sort());

    const cleanBlock = formatCheckLinearExtension(
      [
        { source: "code", findings: [] },
        { source: "target.delta.json", findings: [] },
      ],
      { sha: SAMPLE_SHA },
    );
    const cleanPlugin = parseCommentPayload(cleanBlock).plugins[0]!;
    if (cleanPlugin.plugin !== "riskScore") throw new Error("expected riskScore");
    expect(cleanPlugin.level).toBe(1);
    expect(cleanPlugin.sha).toBe(SAMPLE_SHA);
    expect(cleanPlugin.areas?.map((a) => `${a.name}:${a.level}`)).toEqual([
      "Pragma Boundaries:1",
      "Target Delta:1",
    ]);

    const driftScore = boundaryCheckToRiskScore([
      {
        source: "code",
        findings: [
          { rule: "stale-allow", subject: "gateway -> stripe", message: "gateway no longer reaches stripe" },
          { rule: "planned-present", subject: "srn:service:analytics", message: "remove planned marker" },
        ],
      },
    ]);
    expect(driftScore.level).toBe(2);
    expect(driftScore.areas?.map((a) => `${a.name}:${a.level}`)).toEqual(["Pragma Boundaries:2"]);

    const uncheckedScore = boundaryCheckToRiskScore([
      {
        source: "origin/missing",
        findings: [{ rule: "delta-unchecked", subject: "origin/missing", message: "base ref cannot be resolved" }],
      },
    ]);
    expect(uncheckedScore.level).toBe(3);
    expect(uncheckedScore.areas?.[0]?.name).toBe("Target Delta");
    expect(uncheckedScore.areas?.[0]?.level).toBe(3);

    const manyViolations = Array.from({ length: 12 }, (_, i) => ({
      rule: (i % 2 === 0 ? "vendor-edge" : "forbidden-import") as "vendor-edge" | "forbidden-import",
      subject: `srn:service:svc-${i} --> srn:resource:vendor-${i}`,
      message: `unauthorized boundary crossing ${"z".repeat(220)}`,
    }));
    const violationBlock = formatCheckLinearExtension([{ source: "code", findings: manyViolations }]);
    const violationPlugin = parseCommentPayload(violationBlock).plugins[0]!;
    if (violationPlugin.plugin !== "riskScore") throw new Error("expected riskScore");
    expect(violationPlugin.level).toBe(4);
    expect((violationPlugin.explanations ?? []).length).toBeLessThanOrEqual(LINEAR_RISK_MAX_EXPLANATIONS);
    expect((violationPlugin.areas ?? []).length).toBeLessThanOrEqual(LINEAR_RISK_MAX_AREAS);
    expect(violationPlugin.areas?.map((a) => a.name)).toContain("Pragma Boundaries");
    expect(violationPlugin.areas?.map((a) => a.name)).toContain("Vendor Seams");
  });

  // admits: algorithmic: verifies architectural risk scoring across GraphDiffBody node kinds, edge targets, security flags, and GateReport outcomes
  test("maps graphDiffToRiskScore across identical graphs (level 1), internal changes & unmeasured legs (level 2), external entrypoints/vendor seams/secrets (level 3), and failed target gates (level 4)", () => {
    const base = makeGraph(
      [
        { id: "srn:service:gateway", kind: "service", name: "gateway", status: "active", declarations: [] },
        { id: "srn:service:billing", kind: "service", name: "billing", status: "active", declarations: [] },
      ],
      [],
    );

    // 1. Identical graphs -> level 1
    const sameDiff = diffGraphs(base, base);
    const sameScore = graphDiffToRiskScore(sameDiff, { sha: SAMPLE_SHA });
    expect(sameScore.level).toBe(1);
    expect(sameScore.sha).toBe(SAMPLE_SHA);
    expect(sameScore.areas).toEqual([
      { name: "Target Delta", level: 1, explanation: "No architecture node or edge changes detected." },
    ]);

    // 2. Internal service-to-service edge addition -> level 2
    const withInternalEdge = makeGraph(base.nodes, [
      {
        id: "calls:srn:service:gateway->srn:service:billing",
        type: "calls",
        from: "srn:service:gateway",
        to: "srn:service:billing",
        via: "https",
        declarations: [],
      },
    ]);
    const internalScore = graphDiffToRiskScore(diffGraphs(base, withInternalEdge), { contextGraph: withInternalEdge });
    expect(internalScore.level).toBe(2);
    expect(internalScore.areas?.map((a) => `${a.name}:${a.level}`)).toEqual(["Service & Event Topology:2"]);

    // 3. New external entrypoint + vendor seam + secret key -> level 3
    const highSurface = makeGraph(
      [
        ...base.nodes,
        {
          id: "srn:entrypoint:gateway/public-webhook",
          kind: "entrypoint",
          name: "public-webhook",
          status: "active",
          exposure: "webhook",
          auth: [{ kind: "webhook-hmac" }],
          principals: ["vendor"],
          declarations: [],
        },
        {
          id: "srn:resource:stripe/service/stripe",
          kind: "resource",
          name: "stripe",
          status: "active",
          declarations: [],
        },
        {
          id: "srn:config:billing/STRIPE_SECRET_KEY",
          kind: "config_key",
          name: "STRIPE_SECRET_KEY",
          key_type: "secret",
          status: "active",
          declarations: [],
        },
      ],
      [
        {
          id: "calls:srn:service:billing->srn:resource:stripe/service/stripe",
          type: "calls",
          from: "srn:service:billing",
          to: "srn:resource:stripe/service/stripe",
          via: "https",
          declarations: [],
        },
      ],
    );
    const surfaceBlock = formatDiffLinearExtension(diffGraphs(base, highSurface), { contextGraph: highSurface });
    const surfacePlugin = parseCommentPayload(surfaceBlock).plugins[0]!;
    if (surfacePlugin.plugin !== "riskScore") throw new Error("expected riskScore");
    expect(surfacePlugin.level).toBe(3);
    expect(surfacePlugin.areas?.map((a) => a.name)).toContain("External Entrypoints");
    expect(surfacePlugin.areas?.map((a) => a.name)).toContain("Vendor Seams");
    expect(surfacePlugin.areas?.map((a) => a.name)).toContain("Secrets & Governance");

    // 4. Target-vs-rendered gate failure -> level 4 (and passing gate with unmeasured leg -> level 2)
    const ownedDecl = [
      {
        repo: "acme/monorepo",
        path: "services/gateway/src/index.ts",
        commit_sha: SAMPLE_SHA,
        derived_at: "2026-01-01T00:00:00.000Z",
      },
    ];
    const targetGraph = makeGraph(
      [
        { id: "srn:service:gateway", kind: "service", name: "gateway", status: "active", declarations: ownedDecl },
        { id: "srn:service:billing", kind: "service", name: "billing", status: "active", declarations: ownedDecl },
      ],
      [
        {
          id: "calls:srn:service:gateway->srn:service:billing",
          type: "calls",
          from: "srn:service:gateway",
          to: "srn:service:billing",
          declarations: ownedDecl,
        },
      ],
    );
    const emptyRendered = makeGraph(targetGraph.nodes, []);
    const failedGate = gateDiff(targetGraph, [{ graph: emptyRendered, file: "rendered.json" }], { baseline: base });
    expect(failedGate.failed).toBe(true);
    const failedScore = graphDiffToRiskScore(failedGate.body, { contextGraph: targetGraph });
    expect(failedScore.level).toBe(4);
    expect(failedScore.areas?.[0]?.name).toBe("Target Delta");
    expect(failedScore.areas?.[0]?.level).toBe(4);

    const passingUnmeasured = gateDiff(
      targetGraph,
      [
        {
          graph: targetGraph,
          file: "rendered.json",
          unmeasured: [{ leg: "acts-foreign", reason: "registry-unread", match: { type: "provides" } }],
        },
      ],
      { baseline: targetGraph },
    );
    expect(passingUnmeasured.failed).toBe(false);
    const unmeasuredScore = graphDiffToRiskScore(passingUnmeasured.body, { contextGraph: targetGraph });
    expect(unmeasuredScore.level).toBe(2);
    expect(unmeasuredScore.areas?.[0]?.name).toBe("Target Delta");
    expect(unmeasuredScore.areas?.[0]?.level).toBe(2);
  });
});
