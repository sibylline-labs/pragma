/** A nine-service repository, held in memory, that passes every `pragma.ts` gate. */

const tenantDurable = (cls: string, extra = "") =>
  `durableObjects: [defineDurableObject({ binding: "${cls}", className: "${cls}", jurisdiction: "us"${extra} })]`;

export const ACME_ESTATE: Readonly<Record<string, string>> = {
  "pragma.ts": `
import { defineArchetype, defineEstate, defineObject, defineTenant, defineZoneArchetype } from "@sibylline-labs/pragma";

export const OrgTenant = defineTenant("OrgTenant", { keyPattern: "org:<ulid>", jurisdiction: "us", wrapper: "usNamespace" });

export const EdgeGateway = defineArchetype("EdgeGateway", {
  summary: "Public router with no state and no vendors.",
  graph: { vendors: "none", owns: "none", keys: { allowCategories: ["auth", "routing", "signing"] }, custody: { forbidTags: ["pci"] } },
  ast: { forbidImports: ["@acme/core/do"] },
});
export const OrgPlane = defineArchetype("OrgPlane", {
  summary: "Accounts and billing.",
  graph: {
    owns: { allowDomains: ["org", "billing"], tenant: "required", durableObjects: "owned-only" },
    vendors: { allow: ["idp/service/login", "payments/service/billing"] },
    keys: { allowCategories: ["auth", "signing"], forbidPrefixes: ["ALERTS_"] },
  },
});
export const DomainWorker = defineArchetype("DomainWorker", {
  summary: "One domain and its tenant-scoped storage.",
  graph: { owns: { maxDomains: 1, tenant: "required" }, calls: { forbidArchetypes: ["EdgeGateway"] }, custody: { forbidTags: ["pci"] } },
  ast: { requireWrapper: [{ memberCall: "get", via: "usNamespace", message: "Storage lookups must pin a jurisdiction" }] },
  overrides: { mode: "warn-and-log" },
});
export const IngestWorker = defineArchetype("IngestWorker", {
  summary: "Receives one external source and queues it.",
  graph: { vendors: { max: 1 }, mustTerminateOn: "queue" },
});
export const InferenceWorker = defineArchetype("InferenceWorker", {
  summary: "Calls model providers only.",
  graph: { vendors: { allow: ["models/service/chat"] } },
});
export const LedgerWorker = defineArchetype("LedgerWorker", {
  summary: "Moves money.",
  graph: { owns: { maxDomains: 1, tenant: "required" }, custody: { forbidTags: ["pci"] }, moneyDoor: { requireMandate: true, forbidOpen: true } },
  ast: {
    mustPrecede: [{ before: "writeReconcileKey", target: "executePayment", message: "Persist a reconcile key before paying" }],
    forbidSinkTags: [{ fields: ["pan", "refreshToken", "sessionCookie"], sinks: ["Prompt", "TraceSpan"], message: "Custody data may not reach prompts or traces" }],
  },
  dst: ["value-conservation"],
  overrides: { mode: "deny" },
});
export const VaultWorker = defineArchetype("VaultWorker", {
  summary: "Holds card data.",
  graph: { custody: { allowTags: ["pci", "secret"] } },
  dst: ["custody-taint-and-injection-containment"],
  overrides: { mode: "deny" },
});
export const LiquidAdapter = defineZoneArchetype("LiquidAdapter", {
  summary: "Generated scripts that may only emit raw states.",
  kind: "liquid",
  mayEmit: ["srn:obj:orders/offer#raw", "srn:obj:orders/step#proposed"],
  forbidMinting: true,
  forbidClients: true,
  forbidImports: ["verifier", "defineClient", "@acme/core/do"],
});

export const OrgAccount = defineObject({ id: "srn:obj:org/account", domain: "org", states: { raw: "entry", verified: "minted" } });
export const CheckRun = defineObject({ id: "srn:obj:checks/run", domain: "checks", states: { raw: "entry", stored: "minted" } });
export const Player = defineObject({ id: "srn:obj:players/profile", domain: "players", states: { raw: "entry", active: "minted" } });
export const ScoreCard = defineObject({ id: "srn:obj:scoring/card", domain: "scoring", states: { raw: "entry", ratified: "minted" } });
export const Alert = defineObject({ id: "srn:obj:alerts/alert", domain: "alerts", states: { raw: "entry", queued: "minted" } });
export const Order = defineObject({ id: "srn:obj:orders/order", domain: "orders", states: { raw: "entry", settled: "minted" } });
export const Card = defineObject({ id: "srn:obj:cards/card", domain: "cards", states: { raw: "entry", vaulted: "minted" }, custody: ["pci"] });

export default defineEstate({ name: "acme", tenants: [OrgTenant] });
`,
  "apps/gateway/pragma.ts": `
export default defineService("acme-gateway", {
  archetype: EdgeGateway,
  keys: [defineKey({ name: "SESSION_SIGNING_KEY", category: "signing" })],
  doors: { api: defineDoor({ door: "srn:door:acme-gateway/api", exposure: "public", accepts: ["srn:obj:acme/bearer#presented"] }) },
  clients: {
    checks: defineClient({ to: "srn:door:acme-checks/rpc", via: "binding", entrypoint: "ChecksEntrypoint" }),
    players: defineClient({ to: "srn:door:acme-players/public", via: "binding", entrypoint: "PlayersPublic" }),
  },
});
`,
  "apps/gateway/cloudflare.config.ts": `
import { bindings, defineConfig } from "cf/config";
export default defineConfig({
  worker: { name: "acme-gateway", env: { PLAYERS: bindings.worker({ worker: "acme-players", exportName: "PlayersPublic" }) } },
});
`,
  "apps/accounts/pragma.ts": `
export default defineService("acme-accounts", {
  archetype: OrgPlane,
  tenant: OrgTenant,
  owns: { objects: [OrgAccount], ${tenantDurable("AccountsOrg")} },
  keys: [defineKey({ name: "IDP_CLIENT_SECRET", category: "auth" })],
  vendors: ["idp/service/login"],
  doors: { rpc: defineDoor({ door: "srn:door:acme-accounts/rpc", accepts: ["srn:obj:acme/bearer#presented"] }) },
});
`,
  "apps/checks/pragma.ts": `
export default defineService("acme-checks", {
  archetype: DomainWorker,
  tenant: OrgTenant,
  owns: { objects: [CheckRun], ${tenantDurable("ChecksTenant")} },
  doors: {
    rpc: defineDoor({
      door: "srn:door:acme-checks/rpc",
      entrypoint: "ChecksEntrypoint",
      accepts: ["srn:obj:acme/org#ctx"],
      allowedCallers: ["acme-gateway"],
    }),
  },
});
`,
  "apps/checks/src/store.ts": `
import { usNamespace } from "@acme/core/do";
export const tenant = (env: Env, orgId: string) => usNamespace(env.ChecksTenant).get(orgId);
`,
  "apps/players/pragma.ts": `
export default defineService("acme-players", {
  archetype: DomainWorker,
  tenant: OrgTenant,
  owns: { objects: [Player], ${tenantDurable("PlayersTenant")} },
  doors: {
    public: defineDoor({ door: "srn:door:acme-players/public", entrypoint: "PlayersPublic", accepts: ["srn:obj:acme/org#ctx"], allowedCallers: ["acme-gateway"] }),
    inbox: defineDoor({ door: "srn:door:acme-players/inbox", entrypoint: "PlayersInbox", accepts: ["srn:obj:acme/org#ctx"], allowedCallers: ["acme-scoring"] }),
  },
});
`,
  "apps/scoring/pragma.ts": `
export default defineService("acme-scoring", {
  archetype: DomainWorker,
  tenant: OrgTenant,
  owns: { objects: [ScoreCard], ${tenantDurable("ScoringTenant")} },
  doors: { rpc: defineDoor({ door: "srn:door:acme-scoring/rpc", accepts: ["srn:obj:acme/org#ctx"] }) },
  clients: { inbox: defineClient({ to: "srn:door:acme-players/inbox", via: "binding", entrypoint: "PlayersInbox" }) },
});
`,
  "apps/scoring/wrangler.jsonc": `{
  // the same binding facts, from a wrangler config
  "name": "acme-scoring",
  "services": [{ "binding": "INBOX", "service": "acme-players", "entrypoint": "PlayersInbox" }],
  "durable_objects": { "bindings": [{ "name": "ScoringTenant", "class_name": "ScoringTenant" }] },
}`,
  // Source for the vendors, queue clients and keys the services declare, so `pragma lint` finds a counterpart for each.
  // Door clients stay declaration-only: a door declared in pragma.ts is not a door node the graph gates can resolve from source.
  "apps/accounts/src/links.ts": `
/** @pragma:key srn:secret:acme-accounts/IDP_CLIENT_SECRET */
export const idp = defineClient({ to: "srn:res:idp/service/login", via: "https" });
`,
  "apps/gateway/src/links.ts": `
/** @pragma:key srn:secret:acme-gateway/SESSION_SIGNING_KEY */
`,
  "apps/ingest-alerts/src/links.ts": `
/** @pragma:key srn:secret:acme-ingest-alerts/ALERTS_WEBHOOK_KEY */
export const hook = defineClient({ to: "srn:res:alerts/service/webhook", via: "https" });
export const events = defineClient({ to: "srn:res:cloudflare/queue/events", via: "queue:push" });
`,
  "apps/agents/src/links.ts": `export const model = defineClient({ to: "srn:res:models/service/chat", via: "https" });\n`,
  "apps/orders/src/rail.ts": `export const rail = defineClient({ to: "srn:res:payments/service/checkout", via: "https" });\n`,
  "apps/ingest-alerts/pragma.ts": `
export default defineService("acme-ingest-alerts", {
  archetype: IngestWorker,
  owns: { objects: [Alert] },
  keys: [defineKey({ name: "ALERTS_WEBHOOK_KEY", category: "vendor" })],
  vendors: ["alerts/service/webhook"],
  doors: { webhook: defineDoor({ door: "srn:door:acme-ingest-alerts/webhook", exposure: "webhook", accepts: ["srn:obj:alerts/alert#raw"] }) },
  clients: { events: defineClient({ to: "srn:res:cloudflare/queue/events", via: "queue:push" }) },
});
`,
  "apps/agents/pragma.ts": `
export default defineService("acme-agents", {
  archetype: InferenceWorker,
  doors: { decide: defineDoor({ door: "srn:door:acme-agents/decide", accepts: ["srn:obj:acme/org#ctx"] }) },
  clients: { model: defineClient({ to: "srn:res:models/service/chat", via: "https" }) },
});
`,
  "apps/orders/pragma.ts": `
export default defineService("acme-orders", {
  archetype: LedgerWorker,
  tenant: OrgTenant,
  owns: { objects: [Order], ${tenantDurable("OrdersTenant")} },
  doors: {
    checkout: defineDoor({
      door: "srn:door:acme-orders/checkout",
      accepts: ["srn:obj:auth/mandate#verified"],
      guards: ["kyc:verified"],
      money: true,
      mandateScope: { family: "payments:spend", predicates: ["max", "currency", "merchant"], directRootOnly: true },
      anchor: { srn: "srn:res:chain/base/escrow", probe: "infra:escrow-live", ttlSeconds: 300, onStale: "freeze" },
    }),
  },
  clients: {
    rail: defineClient({ to: "srn:res:payments/service/checkout", via: "https", paymentRail: true, maxRetries: 0, amountFrom: "srn:obj:orders/hold#reserved" }),
  },
});
`,
  "apps/orders/src/execute.ts": `
export async function checkout(env: Env, orgId: string) {
  const hold = await reserve(env, orgId);
  await writeReconcileKey(hold.key);
  return executePayment({ amountMinor: hold.amountMinor });
}
`,
  "apps/orders/src/links.ts": `
export const OrderLinks = defineHalHydrator({
  name: "OrderLinks",
  candidates: [{ rel: "checkout", door: "srn:door:acme-orders/checkout", requiredGuards: ["kyc:verified", "mandate:payments:spend"] }],
});
`,
  "apps/orders/src/adapters/pragma.ts": `
export default defineZone({ name: "order-adapters", archetype: LiquidAdapter, mayEmit: ["srn:obj:orders/offer#raw"] });
`,
  "apps/orders/src/adapters/shop.ts": `
export const parseCart = (html: string) => emitState("srn:obj:orders/offer#raw", { length: html.length });
`,
  "apps/cards/pragma.ts": `
export default defineService("acme-cards", {
  archetype: VaultWorker,
  tenant: OrgTenant,
  owns: { objects: [Card], ${tenantDurable("CardsVault", ", pci: true")} },
  doors: { list: defineDoor({ door: "srn:door:acme-cards/list", accepts: ["srn:obj:acme/org#ctx"] }) },
});
`,
};

type Changes = Readonly<Record<string, string | readonly (readonly [string, string])[]>>;

/** `base` with files replaced, or edited by `[from, to]` pairs that must each apply. */
export function applyChanges(base: Readonly<Record<string, string>>, changes: Changes): Record<string, string> {
  const files: Record<string, string> = { ...base };
  for (const [path, change] of Object.entries(changes)) {
    if (typeof change === "string") {
      files[path] = change;
      continue;
    }
    for (const [from, to] of change) {
      if (!files[path]?.includes(from)) throw new Error(`${path} does not contain: ${from}`);
      files[path] = files[path]!.replace(from, () => to);
    }
  }
  return files;
}

export const acmeWith = (changes: Changes): Record<string, string> => applyChanges(ACME_ESTATE, changes);
