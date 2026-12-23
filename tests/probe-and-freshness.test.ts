import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  applyAnchorObservations,
  GraphV1Schema,
  isValidProbeSpec,
  normalizeAnchorExpr,
  TrustAnchorExprSchema,
  V1AnchorObservationSchema,
  validateGraphV1,
  type GraphV1,
  type TrustAnchorExpr,
  type V1Observations,
} from "../src/contracts/index";
import { assembleV1Graph } from "../src/core/graph/index";
import { parseV1Sources, type SourceFileInput } from "../src/core/parse/index";
import { verifyV1 } from "../src/core/verify/index";

const ADDR = "0x1111111111111111111111111111111111111111";
const SHA = "0123456789abcdef".repeat(2) + "01234567";
const FRESH = { observed_at: "2026-06-01T00:00:00Z", ttl_seconds: 300, stale: false, deploy_sha: SHA } as const;
const GUARD = "srn:res:public-web/policy/ssrf-egress-guard";

const VALID_PROBES = [
  "deploy:cloudflare/accounts-org-session-row",
  "infra:cron-trigger-bound",
  "https://idp.example.com/.well-known/jwks.json",
  "http://127.0.0.1:8787/health",
  "http://localhost/health",
  "http://[::1]:3000/ready",
  `eth_call:base:${ADDR}:0x1626ba7e`,
  `eth_call:base:${ADDR}:0x1626ba7e:0xdeadbeef`,
];
const INVALID_PROBES = [
  "do:accounts-org:session-row-verify",
  "jwks-fetch",
  "http:jwks-fetch",
  "http://example.com/health",
  "https://",
  "deploy:no-resource",
  "infra:",
  "eth_call:sig",
  `eth_call:base:${ADDR}:0x12`,
  " infra:padded",
];

function ssrfGraph(probe: string | undefined): GraphV1 {
  const raw: unknown = JSON.parse(
    readFileSync(join(resolve(import.meta.dir, "fixtures"), "torture-tests", "03-ssrf-public-web.json"), "utf8"),
  );
  const g = GraphV1Schema.parse(raw);
  return {
    ...g,
    nodes: g.nodes.map((n) => (n.id === GUARD ? { ...n, probe } : n)),
    transitions: g.transitions.map((t) => ({ ...t, anchor: { srn: GUARD, ...(probe ? { probe } : {}) } })),
  };
}

describe("probe grammar", () => {
  // admits: unit: pins the closed grammar edge (all four prefixes accepted, bare and near-miss strings rejected)
  test.each(VALID_PROBES)("accepts %s", (p) => expect(isValidProbeSpec(p)).toBe(true));
  // admits: unit: pins that bare and near-miss probe strings (the issue example included) fail the closed grammar
  test.each(INVALID_PROBES)("rejects %s", (p) => expect(isValidProbeSpec(p)).toBe(false));
  // admits: unit: pins the non-string and 256-char bound edges of the grammar helper
  test("rejects non-strings and over-length probes", () => {
    expect(isValidProbeSpec(undefined)).toBe(false);
    expect(isValidProbeSpec(`infra:${"a".repeat(260)}`)).toBe(false);
  });

  // admits: integration: validateGraphV1 emits anchor-probe-invalid for each invalid probe and nothing for the four valid prefixes
  test("validateGraphV1 rejects invalid probes and accepts valid ones", () => {
    for (const p of INVALID_PROBES) {
      const findings = validateGraphV1(ssrfGraph(p));
      expect(findings.map((f) => f.slug), p).toContain("anchor-probe-invalid");
      const f = findings.find((x) => x.slug === "anchor-probe-invalid")!;
      expect(f.gate).toBe("G-Mint");
      expect(f.tier).toBe("error");
      for (const prefix of ["deploy:", "infra:", "https://", "eth_call:"]) expect(f.fix).toContain(prefix);
    }
    for (const p of VALID_PROBES) {
      expect(validateGraphV1(ssrfGraph(p)).map((f) => f.slug), p).not.toContain("anchor-probe-invalid");
    }
  });

  // admits: integration: the lint path (verifyMint via verifyV1) rejects the issue's example probe and accepts a valid one
  test("verifyV1 rejects do:accounts-org:session-row-verify and accepts deploy:", () => {
    const build = (probe: string): SourceFileInput[] => [
      {
        path: "apps/acme-vault/src/settle.ts",
        service: "acme-vault",
        lang: "ts",
        source: `
          export const DepositObj = defineObject({
            id: "srn:obj:acme-vault/Deposit",
            states: { pending: "entry", settled: { kind: "minted", owner: "acme-vault", terminal: true } },
          });
          export const settle = verifier(
            {
              name: "settle-onchain",
              from: "srn:obj:acme-vault/Deposit#pending",
              to: "srn:obj:acme-vault/Deposit#settled",
              anchor: { srn: "srn:res:evm-1329/contract/vault", probe: "${probe}" },
            },
            async () => ({}),
          );
        `,
      },
    ];
    const slugsOf = (probe: string) => {
      const ws = parseV1Sources(build(probe));
      return verifyV1(ws, assembleV1Graph(ws)).findings.map((f) => f.slug);
    };
    expect(slugsOf("do:accounts-org:session-row-verify")).toContain("anchor-probe-invalid");
    for (const p of ["deploy:cloudflare/vault", "infra:vault-bound", "https://rpc.example.com/vault", `eth_call:base:${ADDR}:0x1626ba7e`]) {
      expect(slugsOf(p), p).not.toContain("anchor-probe-invalid");
    }
  });
});

describe("observation freshness fields", () => {
  // admits: unit: pins schema acceptance, rejection of malformed values, and strict-field behaviour on the leaf
  test("leaf and observation accept and round-trip all four fields", () => {
    const leaf = { srn: GUARD, probe: "infra:ssrf-guard", ...FRESH };
    expect(TrustAnchorExprSchema.parse(leaf)).toEqual(leaf);
    const obs = { srn: GUARD, observed: true, ...FRESH };
    expect(V1AnchorObservationSchema.parse(obs)).toEqual(obs);
  });

  // admits: unit: pins that each malformed freshness value and unknown leaf field is rejected by the strict leaf schema
  test("rejects malformed freshness values and unknown leaf fields", () => {
    const base = { srn: GUARD };
    for (const bad of [
      { observed_at: "yesterday" },
      { observed_at: "2026-13-45T00:00:00Z" },
      { ttl_seconds: 0 },
      { ttl_seconds: 1.5 },
      { stale: "no" },
      { deploy_sha: "abc123" },
      { deploy_sha: SHA.toUpperCase() },
      { extra: true },
    ]) {
      expect(TrustAnchorExprSchema.safeParse({ ...base, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });

  // admits: integration: freshness survives GraphV1 node parse, leaf merge, and observation overlay (the sites that rebuild leaves field by field)
  test("round-trips across merge, overlay and assembly", () => {
    const node = GraphV1Schema.shape.nodes.element.parse({
      id: GUARD, kind: "res", name: "public-web/policy/ssrf-egress-guard", owner: "public-web",
      declarations: [], provenance: "derived", probe: "infra:ssrf-guard", ...FRESH,
    });
    expect(node).toMatchObject(FRESH);

    const merged = normalizeAnchorExpr({
      allOf: [{ srn: GUARD, probe: "infra:ssrf-guard" }, { srn: GUARD, ...FRESH }],
    });
    expect(merged).toEqual({ srn: GUARD, probe: "infra:ssrf-guard", ...FRESH });

    const obs = new Map([[GUARD, { srn: GUARD, observed: true, observed_at: "2026-07-01T00:00:00Z", ttl_seconds: 60 }]]);
    const overlaid = applyAnchorObservations({ srn: GUARD, probe: "infra:ssrf-guard", ...FRESH }, obs) as TrustAnchorExpr;
    expect(overlaid).toEqual({
      srn: GUARD, probe: "infra:ssrf-guard", observed: true,
      observed_at: "2026-07-01T00:00:00Z", ttl_seconds: 60, stale: false, deploy_sha: SHA,
    });

    const ws = parseV1Sources([
      {
        path: "apps/acme-vault/src/settle.ts", service: "acme-vault", lang: "ts",
        source: `
          export const DepositObj = defineObject({
            id: "srn:obj:acme-vault/Deposit",
            states: { pending: "entry", settled: { kind: "minted", owner: "acme-vault", terminal: true } },
          });
          export const settle = verifier(
            { name: "settle", from: "srn:obj:acme-vault/Deposit#pending", to: "srn:obj:acme-vault/Deposit#settled",
              anchor: { srn: "srn:res:evm-1329/contract/vault", probe: "infra:vault-bound" } },
            async () => ({}),
          );`,
      },
    ]);
    const observations: V1Observations = {
      anchors: [{ srn: "srn:res:evm-1329/contract/vault", observed: true, ...FRESH }],
      service_envs: {},
    };
    const g = assembleV1Graph(ws, { observations }).graph;
    expect(GraphV1Schema.parse(g).transitions[0]!.anchor).toMatchObject(FRESH);
    expect(g.nodes.find((n) => n.id === "srn:res:evm-1329/contract/vault")).toMatchObject(FRESH);
  });
});
