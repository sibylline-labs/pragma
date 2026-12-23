import { describe, expect, test } from "bun:test";
import {
  anchorKey,
  baseObjectSrn,
  combineAllOf,
  combineAnyOf,
  configSrn,
  cronResSrn,
  doorSrn,
  wireSrn,
  flagSrn,
  formatAnchorFormula,
  GraphV1Schema,
  isCronResSrn,
  isPublicWebResSrn,
  isQueueResSrn,
  isSelfForgeable,
  isTrustAnchorWeakened,
  isValidSrn,
  objectStateOf,
  objSrn,
  OPAQUE_HTTP_RAW_SRN,
  parseSrn,
  queueResSrn,
  requiredAnchorLeaves,
  resSrn,
  SCHEMA_VERSION_V1,
  secretSrn,
  srnKind,
  srnOwner,
  srnVersionOf,
  stripSrnVersion,
  svcSrn,
  TrustAnchorExprSchema,
  V1_KNOWN_VIAS,
  V1_SRN_MAX_LENGTH,
  V1NodeSchema,
  type GraphV1,
  type TrustAnchorExpr,
} from "../src/contracts/index";

describe("v1 flat SRN grammar", () => {
  // admits: algorithmic: validates all 8 flat SRN schemes, ownership, state, version, queue/cron/public-web helpers
  test("parses all 8 flat SRN schemes and derives ownership", () => {
    expect(parseSrn(svcSrn("acme-gateway"))).toEqual({
      raw: "srn:svc:acme-gateway",
      kind: "svc",
      owner: "acme-gateway",
      service: "acme-gateway",
    });

    expect(parseSrn(doorSrn("acme-gateway", "bff-public"))).toEqual({
      raw: "srn:door:acme-gateway/bff-public",
      kind: "door",
      owner: "acme-gateway",
      service: "acme-gateway",
      door: "bff-public",
    });

    const queue = parseSrn(queueResSrn("events"));
    expect(queue).toEqual({
      raw: "srn:res:cloudflare/queue/events",
      kind: "res",
      owner: "cloudflare",
      provider: "cloudflare",
      resourceType: "queue",
      resourceId: "events",
    });
    expect(isQueueResSrn(queue!.raw)).toBe(true);
    expect(isCronResSrn(queue!.raw)).toBe(false);

    const cron = parseSrn(cronResSrn("billing-meter"));
    expect(cron).toEqual({
      raw: "srn:res:cloudflare/cron/billing-meter",
      kind: "res",
      owner: "cloudflare",
      provider: "cloudflare",
      resourceType: "cron",
      resourceId: "billing-meter",
    });
    expect(isCronResSrn(cron!.raw)).toBe(true);
    expect(isCronResSrn("srn:res:cloudflare/alarm/heartbeat")).toBe(true);

    const pubWeb = parseSrn("srn:res:public-web/http/link-preview");
    expect(pubWeb).toEqual({
      raw: "srn:res:public-web/http/link-preview",
      kind: "res",
      owner: "public-web",
      provider: "public-web",
      resourceType: "http",
      resourceId: "link-preview",
    });
    expect(isPublicWebResSrn(pubWeb!.raw)).toBe(true);

    expect(parseSrn(OPAQUE_HTTP_RAW_SRN)).toEqual({
      raw: "srn:obj:http/raw@1",
      kind: "obj",
      owner: "http",
      name: "raw",
      version: "1",
    });

    const obj = parseSrn(objSrn("acme-accounts", "Session", "verified", "2"));
    expect(obj).toEqual({
      raw: "srn:obj:acme-accounts/Session#verified@2",
      kind: "obj",
      owner: "acme-accounts",
      name: "Session",
      state: "verified",
      version: "2",
    });
    expect(baseObjectSrn(obj!.raw)).toBe("srn:obj:acme-accounts/Session");
    expect(stripSrnVersion(obj!.raw)).toBe("srn:obj:acme-accounts/Session#verified");
    expect(objectStateOf(obj!.raw)).toBe("verified");
    expect(srnVersionOf(obj!.raw)).toBe("2");

    const wire = parseSrn(wireSrn("acme-gateway", "ApiResult", "1"));
    expect(wire).toEqual({
      raw: "srn:wire:acme-gateway/ApiResult@1",
      kind: "wire",
      owner: "acme-gateway",
      name: "ApiResult",
      version: "1",
    });
    expect(stripSrnVersion(wire!.raw)).toBe("srn:wire:acme-gateway/ApiResult");

    expect(parseSrn(secretSrn("acme-vault", "SIGNING_KEY"))?.owner).toBe("acme-vault");
    expect(parseSrn(flagSrn("acme-gateway", "NEW_CHECKOUT"))?.kind).toBe("flag");
    expect(parseSrn(configSrn("acme-vault", "CHAIN_ID"))?.kind).toBe("config");
    expect(srnKind("srn:config:acme-vault/CHAIN_ID")).toBe("config");
    expect(srnOwner("srn:secret:acme-accounts/HMAC_KEY")).toBe("acme-accounts");
    expect(parseSrn(resSrn("oauth-idp", "endpoint", "token"))?.kind).toBe("res");
  });

  // admits: algorithmic: verifies flat SRN parser rejects nested generics, parenthesized envelopes, env segments, legacy schemes, malformed versions, and oversize strings
  test("rejects invalid URIs, nested generic URIs, env segments, legacy schemes, and oversized SRNs", () => {
    const oversized = `srn:svc:${"a".repeat(V1_SRN_MAX_LENGTH)}`;
    const invalid = [
      "",
      oversized,
      "srn:obj:acme/Envelope<Session>",
      "srn:obj:acme/dashResponse(session#cookie@1)",
      "srn:wire:acme/Result[Order]",
      "srn:env:acme/ApiResult@1",
      "srn:svc:prod/acme-gateway",
      "srn:svc:dev:acme-gateway",
      "srn:service:acme-gateway",
      "srn:resource:cloudflare/queue/events",
      "srn:entrypoint:acme-gateway/bff",
      "srn:event:acme-events/order.paid@1",
      "srn:contract:acme/object/Session",
      "srn:pint_scope:acme/read",
      "srn:sri_resource:acme/vault",
      "srn:chain_address:evm/0x1",
      "srn:obj:acme/Session@0",
      "srn:obj:acme/Session@1#verified",
      "srn:res:onlyone",
      "srn:door:acme/a/b",
      "srn:secret:acme/KEY WITH SPACE",
      "not-an-srn",
    ];
    for (const s of invalid) {
      expect(isValidSrn(s)).toBe(false);
      expect(parseSrn(s)).toBeNull();
    }
  });
});

describe("v1 graph schema and boolean trust-anchor algebra", () => {
  // admits: algorithmic: verifies 1.0.0-alpha1 round-trip, closed via vocabulary, node id/kind match, refusal-on-env rule, and rejection of legacy versions, unknown edge types, and custody flags
  test("round-trips GraphV1 and enforces closed vocabularies and strict invariants", () => {
    const sample: GraphV1 = {
      schema_version: SCHEMA_VERSION_V1,
      source: "acme-estate",
      generated_at: "2026-06-01T00:00:00.000Z",
      nodes: [
        {
          id: "srn:svc:acme-gateway",
          kind: "svc",
          name: "acme-gateway",
          owner: "acme-gateway",
          declarations: [],
          provenance: "derived",
        },
        {
          id: "srn:door:acme-gateway/bff",
          kind: "door",
          name: "acme-gateway/bff",
          owner: "acme-gateway",
          exposure: "public",
          via: "https",
          accepts: ["srn:obj:acme-accounts/Session#raw@1"],
          guards: [],
          declarations: [{ path: "apps/acme-gateway/src/door.ts", line: 5, symbol: "bffDoor" }],
          provenance: "authored",
        },
        {
          id: "srn:wire:acme-gateway/ApiResult@1",
          kind: "wire",
          name: "ApiResult@1",
          owner: "acme-gateway",
          refusals: [
            { code: "unauthorized", retryable: false },
            { code: "rate_limited", retryable: true },
          ],
          declarations: [],
          provenance: "authored",
        },
        {
          id: "srn:secret:acme-accounts/SESSION_KEY",
          kind: "secret",
          name: "acme-accounts/SESSION_KEY",
          owner: "acme-accounts",
          declarations: [],
          provenance: "authored",
        },
      ],
      edges: [
        {
          id: "calls:srn:svc:acme-gateway->srn:door:acme-gateway/bff",
          type: "calls",
          from: "srn:svc:acme-gateway",
          to: "srn:door:acme-gateway/bff",
          via: "https",
          in: ["srn:obj:acme-accounts/Session#raw@1"],
          out: [],
          envelope: "srn:wire:acme-gateway/ApiResult@1",
          guards: [],
          trust_anchors: { srn: "srn:secret:acme-accounts/SESSION_KEY" },
          declarations: [],
          provenance: "derived",
        },
        {
          id: "reads:srn:svc:acme-gateway->srn:secret:acme-accounts/SESSION_KEY",
          type: "reads",
          from: "srn:svc:acme-gateway",
          to: "srn:secret:acme-accounts/SESSION_KEY",
          declarations: [],
          provenance: "authored",
        },
      ],
      transitions: [],
    };

    const parsed = GraphV1Schema.parse(JSON.parse(JSON.stringify(sample)));
    expect(parsed.schema_version).toBe("1.0.0-alpha1");
    expect(V1_KNOWN_VIAS).toEqual(["binding", "https", "queue:push", "queue:pull", "ws", "cron"]);

    // Rejects legacy schema version
    expect(() => GraphV1Schema.parse({ ...sample, schema_version: "0.8.0" })).toThrow();

    // Rejects third edge type
    expect(() =>
      GraphV1Schema.parse({
        ...sample,
        edges: [{ id: "emits:a->b", type: "emits", from: "srn:svc:a", to: "srn:svc:b" }],
      }),
    ).toThrow();

    // Rejects unknown via transport outside closed vocabulary
    expect(() =>
      GraphV1Schema.parse({
        ...sample,
        edges: [{ ...sample.edges[0], via: "grpc-custom" }],
      }),
    ).toThrow();

    // Rejects node whose kind disagrees with id scheme
    expect(() =>
      V1NodeSchema.parse({
        id: "srn:svc:acme-gateway",
        kind: "door",
        name: "acme-gateway",
        owner: "acme-gateway",
        declarations: [],
        provenance: "authored",
      }),
    ).toThrow();

    // Rejects refusals attached to a non-env node
    expect(() =>
      V1NodeSchema.parse({
        id: "srn:svc:acme-gateway",
        kind: "svc",
        name: "acme-gateway",
        owner: "acme-gateway",
        refusals: [{ code: "bad" }],
        declarations: [],
        provenance: "authored",
      }),
    ).toThrow();

    // Rejects whitespace-only open.because
    expect(() =>
      V1NodeSchema.parse({
        id: "srn:door:acme-gateway/open",
        kind: "door",
        name: "acme-gateway/open",
        owner: "acme-gateway",
        open: { because: "   " },
        declarations: [],
        provenance: "authored",
      }),
    ).toThrow();

    // Rejects invented custody metadata flag on TrustAnchorLeaf
    expect(() =>
      TrustAnchorExprSchema.parse({ srn: "srn:res:idp/user-eoa", custody: "external" }),
    ).toThrow();

    // Rejects invalid env slug on TrustAnchorLeaf
    expect(() =>
      TrustAnchorExprSchema.parse({ srn: "srn:res:idp/user-eoa", env: "PROD BAD" }),
    ).toThrow();
  });

  // admits: algorithmic: proves exact monotone Boolean SAT self-forgeability and anchor weakening algebra over allOf/anyOf
  test("evaluates self_forgeable purely from URI + reads edges and detects anchor weakening", () => {
    const reads = new Set<string>(["srn:secret:acme-vault/AGENT_KEY"]);
    const agentKey: TrustAnchorExpr = { srn: "srn:secret:acme-vault/AGENT_KEY" };
    const userEoa: TrustAnchorExpr = { srn: "srn:res:idp/user-eoa", probe: "eth_call:base:0x1111111111111111111111111111111111111111:0x1626ba7e" };

    const threshold1of2 = combineAnyOf([agentKey, userEoa])!;
    expect(isSelfForgeable(threshold1of2, reads)).toBe(true);

    const threshold2of2 = combineAllOf([agentKey, userEoa])!;
    expect(isSelfForgeable(threshold2of2, reads)).toBe(false);
    expect(isSelfForgeable(userEoa, reads)).toBe(false);

    expect([...requiredAnchorLeaves(threshold2of2)].sort()).toEqual([
      "srn:res:idp/user-eoa",
      "srn:secret:acme-vault/AGENT_KEY",
    ]);
    expect([...requiredAnchorLeaves(threshold1of2)]).toEqual([]);
    expect(isTrustAnchorWeakened(threshold2of2, threshold1of2, reads, reads).weakened).toBe(true);
    expect(isTrustAnchorWeakened(threshold1of2, threshold2of2, reads, reads).weakened).toBe(false);
    expect(anchorKey(combineAllOf([agentKey, userEoa])!)).toBe(anchorKey(combineAllOf([userEoa, agentKey])!));
    expect(formatAnchorFormula(threshold2of2)).toContain("allOf(");
  });
});
