import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeBoundaryPolicy } from "../src/contracts/policy-schema";
import { applyDelta, parseGraphFile, parseGraphTarget } from "../src/core/graph/index";
import {
  checkForbiddenImports,
  checkGraph,
  parseBoundaryGraph,
  stripTsComments,
} from "../src/core/policy/index";
import { loadBoundaryPolicy, parsePolicyText } from "../src/io/policy-loader";

const PARITY_DIR = join(import.meta.dir, "fixtures/parity");

describe("declarative boundary policy engine", () => {
  // admits: algorithmic: verifies all 6 graph boundary rules (edge-key, vendor-edge, unknown-service, stale-allow, planned-present, isolated-call) plus segment-boundary ignoreResourcePrefixes
  test("enforces edge-key, vendor-edge, unknown-service, stale-allow, planned-present, isolated-call, and segment-boundary ignoreResourcePrefixes", () => {
    const policy = normalizeBoundaryPolicy({
      rootService: "acme",
      ignoreResourcePrefixes: ["aws"],
      services: {
        gateway: { context: "edge", vendors: [] },
        egress: { context: "data plane", vendors: ["stripe/service/stripe"], isolatedFrom: ["ctrl"] },
        ctrl: { context: "control plane", vendors: [] },
        retired: { context: "gone service", vendors: [] },
        upcoming: { context: "not built yet", vendors: [], planned: "roadmap-1" },
        landed: { context: "already built", vendors: [], planned: "roadmap-2" },
      },
      edgeKeys: {
        gateway: { ALLOWED_KEY: "edge routing", STALE_KEY: "old" },
      },
    });

    const graph = parseBoundaryGraph({
      nodes: [
        { id: "srn:service:acme", kind: "service" },
        { id: "srn:service:gateway", kind: "service" },
        { id: "srn:service:egress", kind: "service" },
        { id: "srn:service:ctrl", kind: "service" },
        { id: "srn:service:landed", kind: "service" },
        { id: "srn:service:mystery", kind: "service" },
        { id: "srn:config:gateway/ALLOWED_KEY", kind: "config_key" },
        { id: "srn:config:gateway/EXTRA_SECRET", kind: "config_key" },
        { id: "srn:config:ctrl/CTRL_TOKEN", kind: "config_key" },
        { id: "srn:config:egress/SAAS_KEY", kind: "config_key" },
      ],
      edges: [
        // Foreign key consumed by gateway -> edge-key
        { type: "consumes", from: "srn:service:gateway", to: "srn:config:ctrl/CTRL_TOKEN" },
        // Allowed vendor (aws/s3 ignored on segment boundary) vs awsome-saas (must flag vendor-edge!)
        { type: "calls", from: "srn:service:egress", to: "srn:resource:aws/s3/bucket" },
        { type: "consumes", from: "srn:config:egress/SAAS_KEY", to: "srn:resource:awsome-saas/service/api" },
        { type: "calls", from: "srn:service:egress", to: "srn:resource:stripe/service/stripe" },
        // Isolated call via reverse consumes edge (config -> reader) AND forward consumes (reader -> config)
        { type: "consumes", from: "srn:config:ctrl/CTRL_TOKEN", to: "srn:service:egress" },
        // Control plane pushing to data plane is ALLOWED (directed isolatedFrom)
        { type: "calls", from: "srn:service:ctrl", to: "srn:service:egress" },
      ],
    });

    const findings = checkGraph(graph, policy, { mode: "code" });
    const byRule = findings.map((f) => `${f.rule}:${f.subject}`);

    expect(byRule).toContain("edge-key:srn:config:gateway/EXTRA_SECRET");
    expect(byRule).toContain("edge-key:srn:service:gateway -> srn:config:ctrl/CTRL_TOKEN");
    expect(byRule).toContain("vendor-edge:srn:service:egress -> srn:resource:awsome-saas/service/api");
    expect(byRule).not.toContain("vendor-edge:srn:service:egress -> srn:resource:aws/s3/bucket");
    expect(byRule).toContain("isolated-call:srn:config:ctrl/CTRL_TOKEN -> srn:service:egress");
    expect(byRule).not.toContain("isolated-call:srn:service:ctrl -> srn:service:egress");
    expect(byRule).toContain("unknown-service:srn:service:mystery");
    expect(byRule).toContain("stale-allow:srn:service:retired");
    expect(byRule).toContain("stale-allow:srn:config:gateway/STALE_KEY");
    expect(byRule).toContain("planned-present:srn:service:landed");
    expect(byRule).not.toContain("stale-allow:srn:service:upcoming");
  });

  // admits: integration: verifies 21-service production-shaped parity fixture passes cleanly on baseline and catches isolated-call violation on target.delta.json
  test("matches 21-service parity fixture policy on clean graph, injected violations, and target delta", () => {
    const { policy } = loadBoundaryPolicy(PARITY_DIR, "policy.yaml");
    const baselineRaw = JSON.parse(readFileSync(join(PARITY_DIR, "graph.json"), "utf8"));
    const baseline = parseGraphFile(baselineRaw, "graph.json");

    expect(Object.keys(policy.services)).toHaveLength(21);
    expect(checkGraph(parseBoundaryGraph(baseline), policy, { mode: "code" })).toEqual([]);

    const delta = parseGraphTarget(JSON.parse(readFileSync(join(PARITY_DIR, "target.delta.json"), "utf8")));
    const target = applyDelta(baseline, delta);
    const deltaFindings = checkGraph(parseBoundaryGraph(target), policy, { mode: "target" });
    expect(deltaFindings.map((f) => f.rule)).toEqual(["isolated-call"]);
    expect(deltaFindings[0]!.subject).toBe("srn:service:acme-runner-egress -> srn:service:acme-runner-ctrl");
  });

  // admits: algorithmic: verifies token-aware comment/regex lexer (division vs regex), bare/backtick/re-export relative imports, and traversal normalization
  test("detects forbidden relative imports across static, dynamic, bare, and backtick forms while ignoring comments and strings", () => {
    const { policy } = loadBoundaryPolicy(PARITY_DIR, "policy.yaml");
    const cleanSource = `
      // import { secret } from "../../accounts/src/db";
      /* export * from "../../../packages/core/src/do"; */
      const doc = 'import { x } from "../../accounts/src/db"';
      import { button } from "./components/button";
    `;
    const dirtySource = `
      const ratio = total / count;
      import "../../accounts/src/init";
      export { leak } from "./../portal/../../accounts/src/secret";
      const mod = await import(\`../../../packages/core/src/do\`);
    `;

    expect(stripTsComments("const r = a / b; // drop\nimport '../x';")).toContain("import '../x'");
    expect(checkForbiddenImports([{ path: "apps/portal/src/clean.ts", text: cleanSource }], policy.forbiddenImports)).toEqual([]);

    const findings = checkForbiddenImports([{ path: "apps/portal/src/dirty.ts", text: dirtySource }], policy.forbiddenImports);
    expect(findings.map((f) => f.subject)).toEqual([
      "apps/portal/src/dirty.ts -> apps/accounts/src/init",
      "apps/portal/src/dirty.ts -> apps/accounts/src/secret",
      "apps/portal/src/dirty.ts -> packages/core/src/do",
    ]);
  });

  // admits: boundary-io: verifies static TS evaluator accepts const/spread/computed/template/as-const-satisfies and fails closed on calls, unresolved spreads, and mutable let
  test("loads static TypeScript boundary policies without code execution and fails closed on dynamic expressions", () => {
    const validTs = `
      const STRIPE = "billing/service/stripe";
      const CTRL = "ctrl-plane";
      const COMMON_KEYS = { OTEL_URL: "telemetry" } as const;
      const REASON = "shared secret";
      export const BOUNDARY_POLICY = {
        rootService: "acme",
        workers: {
          api: { context: "public api", vendors: [STRIPE] },
          [CTRL]: { context: "control", vendors: [] },
        },
        edgeKeys: {
          api: {
            KEY_A: \`\${REASON} on edge\`,
            ...COMMON_KEYS,
          },
        },
      } as const satisfies Record<string, unknown>;
    `;
    const parsed = parsePolicyText(validTs, "pragma.boundaries.ts");
    expect(Object.keys(parsed.services).sort()).toEqual(["api", "ctrl-plane"]);
    expect(parsed.edgeKeys.api).toEqual({ KEY_A: "shared secret on edge", OTEL_URL: "telemetry" });

    expect(() =>
      parsePolicyText(`export const BOUNDARY_POLICY = loadFromDisk();`, "bad.ts"),
    ).toThrow(/policy-invalid|unresolved|forbidden/i);

    expect(() =>
      parsePolicyText(
        `import { EXTRA } from "./vendors";\nexport const BOUNDARY_POLICY = { services: { api: { context: "c", vendors: [...EXTRA] } } };`,
        "bad-spread.ts",
      ),
    ).toThrow(/unresolved identifier "EXTRA"/);

    expect(() =>
      parsePolicyText(`export let BOUNDARY_POLICY = { services: {} };`, "mutable.ts"),
    ).toThrow(/must use `const`/);
  });
});
