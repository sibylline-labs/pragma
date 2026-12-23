import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  GraphV1Schema,
  OPAQUE_HTTP_RAW_SRN,
  validateGraphV1,
  type GraphV1,
  type V1Observations,
} from "../src/contracts/index";

const FIXTURES_DIR = resolve(import.meta.dir, "fixtures");
const TORTURE_DIR = join(FIXTURES_DIR, "torture-tests");

function loadGraphFixture(filePath: string): GraphV1 {
  const raw: unknown = JSON.parse(readFileSync(filePath, "utf8"));
  return GraphV1Schema.parse(raw);
}

describe("v1 golden estate and 7 edge-case torture fixtures", () => {
  // admits: integration: validates golden estate and all 7 committed edge-case fixtures parse strictly and pass validateGraphV1 with zero findings
  test.each([
    ["golden-estate", join(FIXTURES_DIR, "golden-estate.json")],
    ["01-websocket-split", join(TORTURE_DIR, "01-websocket-split.json")],
    ["02-oauth-multi-leg", join(TORTURE_DIR, "02-oauth-multi-leg.json")],
    ["03-ssrf-public-web", join(TORTURE_DIR, "03-ssrf-public-web.json")],
    ["04-cron-do-alarms", join(TORTURE_DIR, "04-cron-do-alarms.json")],
    ["05-opaque-proxy", join(TORTURE_DIR, "05-opaque-proxy.json")],
    ["06-refusal-envelope", join(TORTURE_DIR, "06-refusal-envelope.json")],
    ["07-python-fastapi", join(TORTURE_DIR, "07-python-fastapi.json")],
  ])("parses and validates %s with zero findings", (_name, fixturePath) => {
    const graph = loadGraphFixture(fixturePath);
    expect(graph.schema_version).toBe("1.0.0-alpha1");
    expect(validateGraphV1(graph)).toEqual([]);
  });

  // admits: integration: proves all 7 edge-case structural resolutions hold on their committed fixtures (WS split, OAuth allOf, SSRF public-web, cron/alarm, opaque http/raw, envelope refusals, Python FastAPI AST alignment)
  test("verifies structural resolution invariants across all 7 fixtures", () => {
    const ws = loadGraphFixture(join(TORTURE_DIR, "01-websocket-split.json"));
    const wsVias = ws.edges.filter((e) => e.type === "calls").map((e) => e.via).sort();
    expect(wsVias).toEqual(["https", "ws"]);

    const oauth = loadGraphFixture(join(TORTURE_DIR, "02-oauth-multi-leg.json"));
    const cbTr = oauth.transitions.find((t) => t.name === "verify-oauth-callback");
    expect(cbTr?.anchor && "allOf" in cbTr.anchor ? cbTr.anchor.allOf.length : 0).toBe(3);

    const ssrf = loadGraphFixture(join(TORTURE_DIR, "03-ssrf-public-web.json"));
    expect(ssrf.edges.some((e) => e.type === "calls" && e.to === "srn:res:public-web/http/link-preview")).toBe(true);

    const cron = loadGraphFixture(join(TORTURE_DIR, "04-cron-do-alarms.json"));
    expect(cron.edges.filter((e) => e.type === "calls" && e.via === "cron").length).toBe(2);

    const proxy = loadGraphFixture(join(TORTURE_DIR, "05-opaque-proxy.json"));
    const forwardEdge = proxy.edges.find((e) => e.type === "calls" && e.from === "srn:door:acme-proxy/ingress");
    expect(forwardEdge?.type === "calls" && forwardEdge.in).toEqual([OPAQUE_HTTP_RAW_SRN]);

    const refusal = loadGraphFixture(join(TORTURE_DIR, "06-refusal-envelope.json"));
    const wireNode = refusal.nodes.find((n) => n.id === "srn:wire:acme-gateway/ApiResult@1");
    expect(wireNode?.refusals?.some((r) => r.code === "rate_limited" && r.retryable === true)).toBe(true);
    const submitEdge = refusal.edges.find((e) => e.type === "calls");
    expect(submitEdge?.type === "calls" && submitEdge.out).toEqual(["srn:obj:acme-orders/OrderReceipt#issued@1"]);

    const pySource = readFileSync(join(TORTURE_DIR, "07-python-fastapi.py"), "utf8");
    const pyGraph = loadGraphFixture(join(TORTURE_DIR, "07-python-fastapi.json"));
    expect(pySource).toContain("NewType(");
    expect(pySource).toContain("Annotated[VerifiedSession, Depends(require_session)]");
    expect(pySource).toContain("class BillingClient(Protocol):");
    expect(pySource).toContain("@door(");
    expect(pySource).toContain("@client(");
    expect(pyGraph.nodes.some((n) => n.id === "srn:door:acme-billing/create-invoice")).toBe(true);
  });
});

describe("v1 fail-closed contract validator regressions", () => {
  // admits: integration: proves unprobed external srn:res anchors fail closed with anchor-unprobed
  test("fails closed on unprobed external srn:res trust anchors", () => {
    const ssrf = loadGraphFixture(join(TORTURE_DIR, "03-ssrf-public-web.json"));
    const unprobed: GraphV1 = {
      ...ssrf,
      nodes: ssrf.nodes.map((n) =>
        n.id === "srn:res:public-web/policy/ssrf-egress-guard" ? { ...n, probe: undefined } : n,
      ),
      transitions: ssrf.transitions.map((t) => ({
        ...t,
        anchor: { srn: "srn:res:public-web/policy/ssrf-egress-guard" },
      })),
    };
    const slugs = validateGraphV1(unprobed).map((f) => f.slug);
    expect(slugs).toContain("anchor-unprobed");
  });

  // admits: integration: proves 1-of-2 anyOf with an estate-held secret fails closed on independent states while allOf passes
  test("fails closed on self-forgeable anyOf for independent states and passes allOf", () => {
    const buildVault = (anchor: GraphV1["transitions"][number]["anchor"]): GraphV1 =>
      GraphV1Schema.parse({
        schema_version: "1.0.0-alpha1",
        source: "acme-vault",
        generated_at: "2026-06-01T00:00:00.000Z",
        nodes: [
          { id: "srn:svc:acme-vault", kind: "svc", name: "acme-vault", owner: "acme-vault", provenance: "derived" },
          {
            id: "srn:obj:acme-vault/UserApproval",
            kind: "obj",
            name: "UserApproval",
            owner: "acme-vault",
            states: {
              pending: { kind: "entry" },
              approved: { kind: "minted", owner: "acme-vault", independent: true },
            },
            provenance: "authored",
          },
          {
            id: "srn:door:acme-vault/execute",
            kind: "door",
            name: "acme-vault/execute",
            owner: "acme-vault",
            exposure: "binding",
            via: "binding",
            accepts: ["srn:obj:acme-vault/UserApproval#approved@1"],
            provenance: "authored",
          },
          { id: "srn:secret:acme-vault/AGENT_KEY", kind: "secret", name: "acme-vault/AGENT_KEY", owner: "acme-vault", provenance: "authored" },
          { id: "srn:res:idp/user-eoa", kind: "res", name: "idp/user-eoa", owner: "idp", probe: "eth_call:base:0x1111111111111111111111111111111111111111:0x1626ba7e", provenance: "derived" },
        ],
        edges: [
          {
            id: "reads:srn:svc:acme-vault->srn:secret:acme-vault/AGENT_KEY",
            type: "reads",
            from: "srn:svc:acme-vault",
            to: "srn:secret:acme-vault/AGENT_KEY",
            provenance: "authored",
          },
        ],
        transitions: [
          {
            name: "verify-user-approval",
            owner: "acme-vault",
            from: ["srn:obj:acme-vault/UserApproval#pending@1"],
            to: "srn:obj:acme-vault/UserApproval#approved@1",
            anchor,
          },
        ],
      });

    const forgeable = buildVault({
      anyOf: [
        { srn: "srn:secret:acme-vault/AGENT_KEY" },
        { srn: "srn:res:idp/user-eoa", probe: "eth_call:base:0x1111111111111111111111111111111111111111:0x1626ba7e" },
      ],
    });
    expect(validateGraphV1(forgeable).map((f) => f.slug)).toContain("trust-self-forgeable");

    const independent = buildVault({
      allOf: [{ srn: "srn:res:idp/user-eoa", probe: "eth_call:base:0x1111111111111111111111111111111111111111:0x1626ba7e" }],
    });
    expect(validateGraphV1(independent)).toEqual([]);
  });

  // admits: integration: proves dev-on-prod anchor observations and unobserved external anchors fail closed via V1Observations
  test("fails closed on dev-on-prod observations and unobserved external anchors", () => {
    const oauth = loadGraphFixture(join(TORTURE_DIR, "02-oauth-multi-leg.json"));

    const devOnProdObs: V1Observations = {
      anchors: [{ srn: "srn:res:oauth-idp/endpoint/token", observed: true, env: "dev" }],
      service_envs: { "acme-auth": "prod", "acme-api": "prod" },
    };
    const envFindings = validateGraphV1(oauth, devOnProdObs);
    expect(envFindings.map((f) => f.slug)).toContain("env-anchor-mismatch");

    const unobs: V1Observations = {
      anchors: [{ srn: "srn:res:oauth-idp/endpoint/token", observed: false, env: "prod" }],
      service_envs: { "acme-auth": "prod" },
    };
    expect(validateGraphV1(oauth, unobs).map((f) => f.slug)).toContain("trust-anchor-unobserved");
  });

  // admits: integration: proves unanchored SSRF public-web calls, unverified opaque proxies, orphaned minted states, and missing derived_from reads fail closed
  test("fails closed on unguarded SSRF, unverified opaque proxy, orphaned mint, and missing derived_from read", () => {
    // 1. Unguarded SSRF call from public door to srn:res:public-web/...
    const ssrf = loadGraphFixture(join(TORTURE_DIR, "03-ssrf-public-web.json"));
    const unguardedSsrf: GraphV1 = {
      ...ssrf,
      edges: ssrf.edges.map((e) =>
        e.type === "calls" ? { ...e, in: ["srn:obj:acme-fetcher/TargetUrl#raw@1"], trust_anchors: null } : e,
      ),
    };
    expect(validateGraphV1(unguardedSsrf).map((f) => f.slug)).toContain("trust-unanchored-path");

    // 2. Opaque proxy forwarding srn:obj:http/raw@1 when downstream door stops verifying
    const proxy = loadGraphFixture(join(TORTURE_DIR, "05-opaque-proxy.json"));
    const unverifiedProxy: GraphV1 = {
      ...proxy,
      nodes: proxy.nodes.map((n) =>
        n.id === "srn:door:acme-upstream/verify-and-handle" ? { ...n, mints: undefined } : n,
      ),
      transitions: [],
    };
    expect(validateGraphV1(unverifiedProxy).map((f) => f.slug)).toContain("trust-unanchored-path");

    // 3. Missing derived_from read edge on Python FastAPI fixture
    const py = loadGraphFixture(join(TORTURE_DIR, "07-python-fastapi.json"));
    const missingRead: GraphV1 = {
      ...py,
      edges: py.edges.filter((e) => e.id !== "reads:srn:svc:acme-billing->srn:config:acme-billing/TAX_REGION"),
    };
    expect(validateGraphV1(missingRead).map((f) => f.slug)).toContain("derived-param-missing");

    // 4. Orphaned non-terminal minted state
    const orphan: GraphV1 = {
      ...py,
      nodes: py.nodes.map((n) =>
        n.id === "srn:obj:acme-billing/Invoice"
          ? { ...n, states: { issued: { kind: "minted", owner: "acme-billing" } } }
          : n,
      ),
    };
    expect(validateGraphV1(orphan).map((f) => f.slug)).toContain("obj-state-orphaned");
  });
});
