import { describe, expect, test } from "bun:test";
import { verifyVirtualRepo, type V2FindingSlug } from "../src/core/browser";
import { archWith, ARCH_ESTATE } from "./support/arch-estate";

type Changes = Parameters<typeof archWith>[0];
/** `service:slug` of every error, sorted. */
const errors = (changes: Changes) =>
  [...new Set(verifyVirtualRepo(archWith(changes)).errors.map((f) => `${f.service}:${f.slug}`))].sort();

const GATEWAY_CONFIG = (extra: string) => `
import { bindings, defineConfig } from "cf/config";
export default defineConfig({ worker: { name: "olympus-gateway", domains: ["api.olympus.test"], workersDev: false, previewUrls: false, env: {
  GOLFER_PUBLIC: bindings.worker({ worker: "olympus-golfer", exportName: "GolferPublicEntrypoint" }),
  ${extra}
} } });`;

describe("shipped architecture pack", () => {
  // admits: integration: the control for every case below; the pack must resolve with no host-supplied packs
  test("an estate that lists ArchPropertyPack resolves it and is clean", () => {
    expect(verifyVirtualRepo(ARCH_ESTATE).findings).toEqual([]);
  });

  // admits: algorithmic: a pack applies only to an estate that names it, so an unlisted one must not leak in
  test("an estate that does not list the pack leaves its archetypes unresolved", () => {
    const slugs = errors({ "pragma.ts": [["packs: [ArchPropertyPack]", ""]] });
    expect(slugs).toContain("estate:pragma-ts-unresolved");
    expect(slugs).not.toContain("olympus-checks:arch-tenant-required");
  });

  const cases: readonly (readonly [string, Changes, readonly `${string}:${V2FindingSlug}`[]])[] = [
    ["key-free object placed in the gateway", { "apps/gateway/pragma.ts": [["keys: [", "owns: { objects: [CheckRun] }, keys: ["]] }, ["olympus-gateway:arch-ownership-conflict", "olympus-gateway:arch-ownership-violation"]],
    ["vendor and key from another context in the org plane", { "apps/accounts/pragma.ts": [['category: "signing"', 'category: "vendor"'], ['"github/service/github"', '"logfire/service/logfire"']] }, ["olympus-accounts:arch-key-forbidden", "olympus-accounts:arch-vendor-forbidden"]],
    ["Logfire key and object dropped into the org plane", { "apps/accounts/pragma.ts": [["[OrgAccount]", "[OrgAccount, LogfireAlert]"], ["SESSION_SIGNING_KEY", "LOGFIRE_WEBHOOK_KEY"]] }, ["olympus-accounts:arch-ownership-violation", "olympus-ingest-logfire:arch-ownership-conflict", "olympus-accounts:arch-key-forbidden"]],
    ["vendor folded into the inference service", { "apps/agents/pragma.ts": [["srn:res:anthropic/service/anthropic", "srn:res:linear/service/linear"]] }, ["olympus-agents:arch-vendor-forbidden"]],
    ["ingest worker calling a service synchronously", { "apps/ingest-logfire/pragma.ts": [['to: "srn:res:cloudflare/queue/events", via: "queue:push"', 'to: "srn:door:olympus-accounts/rpc", via: "binding"']] }, ["olympus-ingest-logfire:arch-ingest-must-queue"]],
    ["foreign Durable Object bound", { "apps/scoring/cloudflare.config.ts": `import { bindings, defineConfig } from "cf/config";\nexport default defineConfig({ worker: { name: "olympus-scoring", workersDev: false, previewUrls: false, env: { GOLFER_INBOX: bindings.worker({ worker: "olympus-golfer", exportName: "GolferInboxEntrypoint" }), X: bindings.durableObject({ worker: "olympus-checks", exportName: "ChecksTenant" }), ScoringTenant: bindings.durableObject({ worker: "olympus-scoring", exportName: "ScoringTenant" }) } } });` }, ["olympus-scoring:arch-do-ownership-violation"]],
    ["raw Durable Object lookup", { "apps/checks/src/store.ts": "export const t = (env: Env, id: string) => env.ChecksTenant.get(id);" }, ["olympus-checks:arch-wrapper-required"]],
    ["raw Durable Object lookup inside a template", { "apps/checks/src/store.ts": "export const t = (env: Env, id: string) => `stub ${env.ChecksTenant.get(id)}`;" }, ["olympus-checks:arch-wrapper-required"]],
    ["restricted entrypoint bound by a caller off its allowlist", { "apps/gateway/cloudflare.config.ts": GATEWAY_CONFIG('INBOX: bindings.worker({ worker: "olympus-golfer", exportName: "GolferInboxEntrypoint" }),') }, ["olympus-gateway:arch-entrypoint-caller-denied"]],
    ["allowlisted caller that no longer exists", { "apps/golfer/pragma.ts": [['allowedCallers: ["olympus-scoring"]', 'allowedCallers: ["olympus-scoring", "olympus-deleted"]']] }, ["olympus-golfer:arch-entrypoint-stale-caller"]],
    ["default entrypoint no door declares", { "apps/gateway/cloudflare.config.ts": GATEWAY_CONFIG('ANY: bindings.worker({ worker: "olympus-golfer" }),') }, ["olympus-gateway:arch-entrypoint-undeclared"]],
  ];
  // admits: algorithmic: each row pins a bounded-context or entrypoint-ACL failure across cascading pack archetypes and a real cloudflare.config.ts
  test.each(cases)("%s", (_name, changes, expected) => {
    expect(errors(changes)).toEqual([...expected].sort());
  });

  // admits: algorithmic: the override downgrade is policy of the pack's archetype, so the pack must carry warn-and-log
  test("// @pragma-allow downgrades a standard archetype finding and records it", () => {
    const store = "export const t = (env: Env, id: string) =>\n  // @pragma-allow arch-wrapper-required: migration probe\n  env.ChecksTenant.get(id);";
    const res = verifyVirtualRepo(archWith({ "apps/checks/src/store.ts": store }));
    expect(res.errors).toEqual([]);
    expect(res.warnings.map((f) => f.slug)).toEqual(["arch-wrapper-required"]);
    expect(res.overrides).toEqual([expect.objectContaining({ slug: "arch-wrapper-required", service: "olympus-checks", honoured: true })]);
  });
});
