/**
 * Standard architecture property pack (`@sibylline-labs/pragma/arch`): bounded-context
 * archetypes for an edge gateway, org plane, domain Workers, ingest Workers and BFFs, the
 * tenant that scopes Durable Objects, and a containment zone for untrusted code. Plain data:
 * the kernel enforces every predicate, so the pack adds no code path of its own.
 */

import { defineArchetype, definePropertyPack, defineTenant, defineZoneArchetype } from "../../contracts/v2/define";

const DO_LOOKUP = {
  memberCall: "get",
  via: "usNamespace",
  message: "Durable Object lookups must go through usNamespace(...) to pin US jurisdiction",
} as const;

const SECURITY_RULES = [
  "@sibylline-labs/pragma/rules/sec-empty-secret-compare.yml",
  "@sibylline-labs/pragma/rules/sec-raw-sql-interpolation.yml",
] as const;

const CORS_RULES = [
  "@sibylline-labs/pragma/rules/sec-no-wildcard-cors.yml",
  "@sibylline-labs/pragma/rules/sec-no-unvalidated-origin-reflect.yml",
] as const;

export const OrgTenant = defineTenant("OrgTenant", {
  keyPattern: "org:<ulid>",
  jurisdiction: "us",
  wrapper: "usNamespace",
});

export const EdgeGateway = defineArchetype("EdgeGateway", {
  summary: "Public edge router: authenticates, routes and hands off; owns no domain object and reaches no vendor.",
  graph: {
    ingress: "custom-domain-only",
    vendors: "none",
    owns: "none",
    keys: { allowCategories: ["auth", "routing", "signing"] },
    custody: { forbidTags: ["pci"] },
  },
  ast: { forbidImports: ["@olympus/core/do"], astGrepRules: CORS_RULES },
  overrides: { mode: "warn-and-log" },
});

export const OrgPlane = defineArchetype("OrgPlane", {
  summary: "Product-agnostic org plane (orgs, members, credentials, sessions, billing): holds no product-specific key, object or vendor.",
  graph: {
    ingress: "binding-only",
    owns: { allowDomains: ["org", "accounts", "identity", "billing"], tenant: "required", durableObjects: "owned-only" },
    vendors: { allow: ["linear/service/linear", "stripe/service/stripe", "github/service/github"] },
    keys: { allowCategories: ["auth", "signing"], forbidPrefixes: ["LOGFIRE_", "CROSSMINT_", "AGENTCARD_"] },
    custody: { forbidTags: ["pci"] },
  },
  ast: { requireWrapper: [DO_LOOKUP], astGrepRules: SECURITY_RULES },
  overrides: { mode: "warn-and-log" },
});

export const DomainWorker = defineArchetype("DomainWorker", {
  summary: "Bounded-context domain Worker: owns at most one domain and its tenant-scoped Durable Object.",
  graph: {
    ingress: "binding-only",
    owns: { maxDomains: 1, tenant: "required", durableObjects: "owned-only" },
    calls: { forbidArchetypes: ["Bff"] },
    custody: { forbidTags: ["pci"] },
  },
  ast: { requireWrapper: [DO_LOOKUP], astGrepRules: SECURITY_RULES },
  overrides: { mode: "warn-and-log" },
});

export const IngestWorker = defineArchetype("IngestWorker", {
  summary: "Dedicated webhook ingest Worker: receives one external source, verifies it and terminates on a queue.",
  graph: {
    ingress: "custom-domain-only",
    vendors: { max: 1 },
    mustTerminateOn: "queue",
    owns: { maxDomains: 1, tenant: "optional", durableObjects: "owned-only" },
    custody: { forbidTags: ["pci"] },
  },
  overrides: { mode: "warn-and-log" },
});

export const Bff = defineArchetype("Bff", {
  summary: "Browser-facing portal: talks only to an EdgeGateway and never binds internal Workers or Durable Objects.",
  graph: {
    ingress: "custom-domain-only",
    vendors: "none",
    owns: "none",
    calls: { allowArchetypes: ["EdgeGateway"] },
    custody: { forbidTags: ["pci", "secret"] },
  },
  ast: { forbidImports: ["@olympus/core/do"] },
  overrides: { mode: "warn-and-log" },
});

export const LiquidZone = defineZoneArchetype("LiquidZone", {
  summary: "Containment boundary for agent-synthesized or untrusted code: no minting, no clients, no protected imports.",
  kind: "liquid",
  forbidMinting: true,
  forbidClients: true,
  forbidImports: [
    "verifier", "defineTransition", "defineClient", "bffClient", "rpcBoundary", "queueClient", "rpcClient", "httpRpcClient", "HeraV1",
    "@sibylline-labs/hera/v1", "@olympus/core/do",
  ],
  overrides: { mode: "deny" },
});

export const ArchPropertyPack = definePropertyPack({
  name: "@sibylline-labs/pragma/arch",
  archetypes: [EdgeGateway, OrgPlane, DomainWorker, IngestWorker, Bff],
  zoneArchetypes: [LiquidZone],
  tenants: [OrgTenant],
});
