/** A small Olympus-shaped repository that adopts the shipped architecture pack and passes every gate. */

import { applyChanges } from "./acme-estate";

const tenantDurable = (cls: string) =>
  `durableObjects: [defineDurableObject({ binding: "${cls}", className: "${cls}", jurisdiction: "us" })]`;

const object = (symbol: string, id: string, domain: string) =>
  `export const ${symbol} = defineObject({ id: "${id}", domain: "${domain}", states: { raw: "entry", stored: "minted" } });`;

export const ARCH_ESTATE: Readonly<Record<string, string>> = {
  "pragma.ts": `
export const InferenceWorker = defineArchetype("InferenceWorker", {
  summary: "Calls model providers only.",
  graph: { vendors: { allow: ["anthropic/service/anthropic"] } },
});
${object("OrgAccount", "srn:obj:org/account", "org")}
${object("CheckRun", "srn:obj:checks/run", "checks")}
${object("GolferProfile", "srn:obj:golfer/profile", "golfer")}
${object("LogfireAlert", "srn:obj:logfire/alert", "logfire")}
export default defineEstate({ name: "olympus", packs: [ArchPropertyPack] });
`,
  "apps/gateway/pragma.ts": `
export default defineService("olympus-gateway", {
  archetype: EdgeGateway,
  keys: [defineKey({ name: "SESSION_SIGNING_KEY", category: "signing" })],
  doors: { api: defineDoor({ door: "srn:door:olympus-gateway/api", exposure: "public", accepts: ["srn:obj:olympus/bearer#presented"] }) },
  clients: {
    checks: defineClient({ to: "srn:door:olympus-checks/rpc", via: "binding", entrypoint: "ChecksEntrypoint" }),
    golfer: defineClient({ to: "srn:door:olympus-golfer/public", via: "binding", entrypoint: "GolferPublicEntrypoint" }),
  },
});
`,
  "apps/gateway/cloudflare.config.ts": `
import { bindings, defineConfig } from "cf/config";
export default defineConfig({
  worker: {
    name: "olympus-gateway",
    domains: ["api.olympus.test"],
    workersDev: false,
    previewUrls: false,
    env: {
      CHECKS: bindings.worker({ worker: "olympus-checks", exportName: "ChecksEntrypoint" }),
      GOLFER_PUBLIC: bindings.worker({ worker: "olympus-golfer", exportName: "GolferPublicEntrypoint" }),
    },
  },
});
`,
  "apps/accounts/pragma.ts": `
export default defineService("olympus-accounts", {
  archetype: OrgPlane,
  tenant: OrgTenant,
  owns: { objects: [OrgAccount], ${tenantDurable("AccountsOrg")} },
  keys: [defineKey({ name: "SESSION_SIGNING_KEY", category: "signing" })],
  vendors: ["github/service/github"],
  doors: { rpc: defineDoor({ door: "srn:door:olympus-accounts/rpc", accepts: ["srn:obj:olympus/bearer#presented"] }) },
});
`,
  "apps/checks/pragma.ts": `
export default defineService("olympus-checks", {
  archetype: DomainWorker,
  tenant: OrgTenant,
  owns: { objects: [CheckRun], ${tenantDurable("ChecksTenant")} },
  doors: {
    rpc: defineDoor({ door: "srn:door:olympus-checks/rpc", entrypoint: "ChecksEntrypoint", accepts: ["srn:obj:olympus/org#ctx"], allowedCallers: ["olympus-gateway"] }),
  },
});
`,
  "apps/checks/src/store.ts": `
import { usNamespace } from "@olympus/core/do";
export const tenant = (env: Env, orgId: string) => usNamespace(env.ChecksTenant).get(orgId);
`,
  "apps/golfer/pragma.ts": `
export default defineService("olympus-golfer", {
  archetype: DomainWorker,
  tenant: OrgTenant,
  owns: { objects: [GolferProfile], ${tenantDurable("GolferTenant")} },
  doors: {
    public: defineDoor({ door: "srn:door:olympus-golfer/public", entrypoint: "GolferPublicEntrypoint", accepts: ["srn:obj:olympus/org#ctx"], allowedCallers: ["olympus-gateway"] }),
    inbox: defineDoor({ door: "srn:door:olympus-golfer/inbox", entrypoint: "GolferInboxEntrypoint", accepts: ["srn:obj:olympus/org#ctx"], allowedCallers: ["olympus-scoring"] }),
  },
});
`,
  "apps/scoring/pragma.ts": `
export default defineService("olympus-scoring", {
  archetype: DomainWorker,
  tenant: OrgTenant,
  owns: { ${tenantDurable("ScoringTenant")} },
  doors: { rpc: defineDoor({ door: "srn:door:olympus-scoring/rpc", accepts: ["srn:obj:olympus/org#ctx"] }) },
  clients: { inbox: defineClient({ to: "srn:door:olympus-golfer/inbox", via: "binding", entrypoint: "GolferInboxEntrypoint" }) },
});
`,
  "apps/scoring/cloudflare.config.ts": `
import { bindings, defineConfig } from "cf/config";
export default defineConfig({
  worker: { name: "olympus-scoring", workersDev: false, previewUrls: false, env: { GOLFER_INBOX: bindings.worker({ worker: "olympus-golfer", exportName: "GolferInboxEntrypoint" }), ScoringTenant: bindings.durableObject({ worker: "olympus-scoring", exportName: "ScoringTenant" }) } },
});
`,
  "apps/ingest-logfire/pragma.ts": `
export default defineService("olympus-ingest-logfire", {
  archetype: IngestWorker,
  owns: { objects: [LogfireAlert] },
  keys: [defineKey({ name: "LOGFIRE_WEBHOOK_KEY", category: "vendor" })],
  vendors: ["logfire/service/logfire"],
  doors: { webhook: defineDoor({ door: "srn:door:olympus-ingest-logfire/webhook", exposure: "webhook", accepts: ["srn:obj:logfire/alert#raw"] }) },
  clients: { events: defineClient({ to: "srn:res:cloudflare/queue/events", via: "queue:push" }) },
});
`,
  "apps/agents/pragma.ts": `
export default defineService("olympus-agents", {
  archetype: InferenceWorker,
  doors: { decide: defineDoor({ door: "srn:door:olympus-agents/decide", accepts: ["srn:obj:olympus/org#ctx"] }) },
  clients: { model: defineClient({ to: "srn:res:anthropic/service/anthropic", via: "https" }) },
});
`,
};

export const archWith = (changes: Parameters<typeof applyChanges>[1]): Record<string, string> =>
  applyChanges(ARCH_ESTATE, changes);
