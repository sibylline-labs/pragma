import { describe, expect, test } from "bun:test";
import { verifyVirtualRepo } from "../src/core/browser";
import { ArchPropertyPack } from "../src/core/packs/arch";
import { FinancePropertyPack } from "../src/core/packs/finance";

const ROUTE_SLUG = "arch-ingress-forbidden";
const FLAG_SLUG = "arch-ingress-backdoor-open";
const CONFIG = "apps/w/wrangler.json";
const CLOSED = { workers_dev: false, preview_urls: false };
const ROUTED = { ...CLOSED, routes: ["api.acme.test/*"] };

function estate(ingress: string, config: Record<string, unknown> | string, service = "", overrides = "warn-and-log") {
  return {
    "pragma.ts": `
export const W = defineArchetype("W", { summary: "w", graph: { ingress: "${ingress}" }, overrides: { mode: "${overrides}" } });
export default defineEstate({ name: "acme" });
`,
    "apps/w/pragma.ts": `export default defineService("w", { archetype: W, ${service} });`,
    [CONFIG]: typeof config === "string" ? config : JSON.stringify({ name: "w", ...config }),
  };
}
const ingressErrors = (files: Record<string, string>) =>
  verifyVirtualRepo(files).errors.filter((f) => f.slug === ROUTE_SLUG || f.slug === FLAG_SLUG);
const found = (files: Record<string, string>) => ingressErrors(files);

describe("archetype ingress rule", () => {
  const cases: readonly (readonly [string, string, Record<string, unknown>, readonly string[], readonly string[]])[] = [
    ["binding-only, both closed", "binding-only", CLOSED, [], []],
    ["binding-only, nothing stated", "binding-only", {}, [FLAG_SLUG], ["workers_dev is omitted", "preview_urls is omitted"]],
    ["binding-only, preview_urls omitted", "binding-only", { workers_dev: false }, [FLAG_SLUG], ["preview_urls is omitted"]],
    ["binding-only, routed", "binding-only", ROUTED, [ROUTE_SLUG], ["1 route"]],
    ["binding-only, singular route", "binding-only", { ...CLOSED, route: "a.acme.test/*" }, [ROUTE_SLUG], ["1 route"]],
    ["binding-only, env adds a route", "binding-only", { ...CLOSED, env: { prod: { routes: ["a.acme.test/*"] } } }, [ROUTE_SLUG], ["env.prod", "1 route"]],
    ["binding-only, env reopens workers_dev", "binding-only", { ...CLOSED, env: { dev: { workers_dev: true } } }, [FLAG_SLUG], ["env.dev", "workers_dev is true"]],
    ["custom-domain-only, routed and closed", "custom-domain-only", ROUTED, [], []],
    ["custom-domain-only, only an env is routed", "custom-domain-only", { ...CLOSED, env: { prod: { routes: ["a.acme.test/*"] } } }, [], []],
    ["custom-domain-only, workers_dev true", "custom-domain-only", { ...ROUTED, workers_dev: true }, [FLAG_SLUG], ["workers_dev is true"]],
    ["custom-domain-only, preview_urls omitted", "custom-domain-only", { workers_dev: false, routes: ["a.acme.test/*"] }, [FLAG_SLUG], ["preview_urls is omitted"]],
    ["custom-domain-only, no route anywhere", "custom-domain-only", CLOSED, [ROUTE_SLUG], ["no route or custom domain"]],
    ["custom-domain-only, account subdomain", "custom-domain-only", { workers_dev: true }, [FLAG_SLUG, ROUTE_SLUG], ["workers_dev is true", "no route or custom domain"]],
  ];
  // admits: algorithmic: each rule has its own verdict and slug per route and flag combination, with env inheritance
  test.each(cases)("%s", (_name, ingress, config, slugs, reasons) => {
    const got = found(estate(ingress, config));
    const message = got.map((f) => f.message).join("\n");
    expect([...new Set<string>(got.map((f) => f.slug))].sort()).toEqual([...slugs].sort());
    for (const reason of reasons) expect(message).toContain(reason);
  });

  // admits: algorithmic: a door's declared exposure, or its absence, must not change the verdict
  test.each([
    ["no doors", ""],
    ["door omits exposure", 'doors: { rpc: defineDoor({ door: "srn:door:w/rpc" }) }'],
    ["door claims binding", 'doors: { rpc: defineDoor({ door: "srn:door:w/rpc", exposure: "binding" }) }'],
  ])("reads the Worker config, not doors: %s", (_name, service) => {
    expect(found(estate("binding-only", ROUTED, service))).toHaveLength(1);
  });

  // admits: algorithmic: a cloudflare.config.ts states domains and flags under its own keys
  test("reads cloudflare.config.ts", () => {
    const files = estate("binding-only", CLOSED) as Record<string, string>;
    delete files[CONFIG];
    files["apps/w/cloudflare.config.ts"] =
      `import { defineConfig } from "cf/config";\nexport default defineConfig({ worker: { name: "w", domains: ["a.acme.test"], workersDev: false, previewUrls: false } });`;
    expect(found(files)[0]!.message).toContain("apps/w/cloudflare.config.ts");
  });

  // admits: algorithmic: the archetype's override mode decides whether an allow comment downgrades the route-presence finding
  test.each([
    ["warn-and-log", 0, "warn"],
    ["deny", 1, "error"],
  ])("a route-presence allow comment under %s", (mode, errors, tier) => {
    const files = estate("binding-only", ROUTED, "", mode);
    files["apps/w/pragma.ts"] = `// @pragma-allow ${ROUTE_SLUG}: edge cutover\n${files["apps/w/pragma.ts"]}`;
    const res = verifyVirtualRepo(files);
    expect(res.errors.filter((f) => f.slug === ROUTE_SLUG)).toHaveLength(errors);
    expect(res.findings.find((f) => f.slug === ROUTE_SLUG)!.tier).toBe(tier as "warn" | "error");
  });

  // admits: algorithmic: an explicit waiver for arch-ingress-backdoor-open is refused even on a warn-and-log archetype
  test("refuses @pragma-allow arch-ingress-backdoor-open even under warn-and-log", () => {
    const files = estate("binding-only", { workers_dev: true, preview_urls: false }, "", "warn-and-log");
    files["apps/w/pragma.ts"] = `// @pragma-allow ${FLAG_SLUG}: temporary\n${files["apps/w/pragma.ts"]}`;
    const res = verifyVirtualRepo(files);
    expect(res.errors.filter((f) => f.slug === FLAG_SLUG)).toHaveLength(1);
    expect(res.errors.find((f) => f.slug === FLAG_SLUG)!.message).toContain("[@pragma-allow refused here]");
    expect(res.overrides).toEqual([
      expect.objectContaining({ slug: FLAG_SLUG, honoured: false, reason: "temporary" }),
    ]);
  });

  const waivedRegressionCases: readonly (readonly [string, "EdgeGateway" | "DomainWorker", string, readonly string[]])[] = [
    ["EdgeGateway unrouted, both flags false", "EdgeGateway", "workersDev: false, previewUrls: false", []],
    ["EdgeGateway unrouted, workersDev true", "EdgeGateway", "workersDev: true, previewUrls: false", ["workers_dev is true"]],
    ["EdgeGateway unrouted, previewUrls true", "EdgeGateway", "workersDev: false, previewUrls: true", ["preview_urls is true"]],
    ["EdgeGateway unrouted, workersDev omitted", "EdgeGateway", "previewUrls: false", ["workers_dev is omitted"]],
    ["EdgeGateway unrouted, previewUrls omitted", "EdgeGateway", "workersDev: false", ["preview_urls is omitted"]],
    ["EdgeGateway unrouted, workersDev open outside production", "EdgeGateway", 'workersDev: mode !== "production", previewUrls: false', ["workers_dev is true"]],
    ["DomainWorker routed, both flags false", "DomainWorker", 'domains: ["m.acme.test"], workersDev: false, previewUrls: false', []],
    ["DomainWorker routed, workersDev true", "DomainWorker", 'domains: ["m.acme.test"], workersDev: true, previewUrls: false', ["workers_dev is true"]],
    ["DomainWorker routed, previewUrls true", "DomainWorker", 'domains: ["m.acme.test"], workersDev: false, previewUrls: true', ["preview_urls is true"]],
    ["DomainWorker routed, workersDev omitted", "DomainWorker", 'domains: ["m.acme.test"], previewUrls: false', ["workers_dev is omitted"]],
    ["DomainWorker routed, previewUrls omitted", "DomainWorker", 'domains: ["m.acme.test"], workersDev: false', ["preview_urls is omitted"]],
    ["DomainWorker routed, workersDev open outside production", "DomainWorker", 'domains: ["m.acme.test"], workersDev: mode !== "production", previewUrls: false', ["workers_dev is true"]],
    ["DomainWorker routed, previewUrls open outside production", "DomainWorker", 'domains: ["m.acme.test"], workersDev: false, previewUrls: mode !== "production"', ["preview_urls is true"]],
    ["DomainWorker routed, previewUrls open in production", "DomainWorker", 'domains: ["m.acme.test"], workersDev: false, previewUrls: mode === "production"', ["preview_urls is true"]],
  ];
  // admits: algorithmic: a route-presence @pragma-allow arch-ingress-forbidden waiver must never mask open or omitted workers_dev/preview_urls flags in any scope
  test.each(waivedRegressionCases)("route waiver cannot mask backdoor flags: %s", (_name, archetype, workerFields, reasons) => {
    const serviceExtra = archetype === "DomainWorker" ? ", tenant: OrgTenant" : "";
    const files: Record<string, string> = {
      "pragma.ts": 'export default defineEstate({ name: "acme", packs: [ArchPropertyPack] });',
      "apps/w/pragma.ts": `// @pragma-allow ${ROUTE_SLUG}: route exception\nexport default defineService("w", { archetype: ${archetype}${serviceExtra} });`,
      "apps/w/cloudflare.config.ts": `import { defineConfig } from "cf/config";\nexport default defineConfig(({ mode }) => ({ worker: { name: "w", ${workerFields} } }));`,
    };
    const res = verifyVirtualRepo(files);
    const flagErrors = res.errors.filter((f) => f.slug === FLAG_SLUG);
    expect(res.errors.filter((f) => f.slug === ROUTE_SLUG)).toEqual([]);
    expect(res.overrides.every((o) => o.slug === ROUTE_SLUG && o.honoured)).toBe(true);
    expect(flagErrors.length > 0).toBe(reasons.length > 0);
    expect(res.errors.length > 0).toBe(reasons.length > 0);
    for (const reason of reasons) expect(flagErrors.map((f) => f.message).join("\n")).toContain(reason);
  });

  // admits: boundary-io: the static reader must refuse a value it cannot enforce
  test("an unknown ingress value is refused", () => {
    expect(verifyVirtualRepo(estate("public", CLOSED)).errors.map((f) => f.slug)).toContain("pragma-ts-unreadable");
  });

  // admits: algorithmic: the shipped packs are the declaration every consumer inherits
  test("every shipped archetype sets its ingress rule", () => {
    const rules = [...ArchPropertyPack.archetypes!, ...FinancePropertyPack.archetypes!].map((a) => [a.name, a.graph?.ingress]);
    expect(Object.fromEntries(rules)).toEqual({
      EdgeGateway: "custom-domain-only",
      Bff: "custom-domain-only",
      IngestWorker: "custom-domain-if-public",
      OrgPlane: "binding-only",
      DomainWorker: "binding-only",
      FinancialWorker: "binding-only",
      PciVaultWorker: "binding-only",
    });
  });

  const doorCases: readonly (readonly [string, string, Record<string, unknown>, readonly string[], readonly string[]])[] = [
    ["no doors, closed and unrouted", "", CLOSED, [], []],
    ["cron door, closed and unrouted", 'doors: { poll: defineDoor({ door: "srn:door:w/poll", exposure: "cron" }) }', CLOSED, [], []],
    ["queue door, closed and unrouted", 'doors: { drain: defineDoor({ door: "srn:door:w/drain", exposure: "queue" }) }', CLOSED, [], []],
    ["binding door, closed and unrouted", 'doors: { rpc: defineDoor({ door: "srn:door:w/rpc", exposure: "binding" }) }', CLOSED, [], []],
    ["omitted exposure, closed and unrouted", 'doors: { rpc: defineDoor({ door: "srn:door:w/rpc" }) }', CLOSED, [], []],
    ["cron door, route declared", 'doors: { poll: defineDoor({ door: "srn:door:w/poll", exposure: "cron" }) }', ROUTED, [ROUTE_SLUG], ["binding-only", "1 route"]],
    ["cron door, workers_dev omitted", 'doors: { poll: defineDoor({ door: "srn:door:w/poll", exposure: "cron" }) }', { preview_urls: false }, [FLAG_SLUG], ["workers_dev is omitted"]],
    ["webhook door, closed and routed", 'doors: { hook: defineDoor({ door: "srn:door:w/hook", exposure: "webhook" }) }', ROUTED, [], []],
    ["public door, closed and routed", 'doors: { api: defineDoor({ door: "srn:door:w/api", exposure: "public" }) }', ROUTED, [], []],
    ["webhook door, unrouted", 'doors: { hook: defineDoor({ door: "srn:door:w/hook", exposure: "webhook" }) }', CLOSED, [ROUTE_SLUG], ["custom-domain-only", "no route or custom domain"]],
    ["public door, preview_urls omitted", 'doors: { api: defineDoor({ door: "srn:door:w/api", exposure: "public" }) }', { workers_dev: false, routes: ["a.acme.test/*"] }, [FLAG_SLUG], ["preview_urls is omitted"]],
    ["cron and webhook doors, unrouted", 'doors: { poll: defineDoor({ door: "srn:door:w/poll", exposure: "cron" }), hook: defineDoor({ door: "srn:door:w/hook", exposure: "webhook" }) }', CLOSED, [ROUTE_SLUG], ["custom-domain-only", "no route or custom domain"]],
    ["cron and webhook doors, closed and routed", 'doors: { poll: defineDoor({ door: "srn:door:w/poll", exposure: "cron" }), hook: defineDoor({ door: "srn:door:w/hook", exposure: "webhook" }) }', ROUTED, [], []],
  ];
  // admits: algorithmic: custom-domain-if-public must enforce binding-only without public/webhook doors and custom-domain-only with them, failing closed on both sides
  test.each(doorCases)("custom-domain-if-public: %s", (_name, service, config, slugs, reasons) => {
    const got = found(estate("custom-domain-if-public", config, service));
    const message = got.map((f) => f.message).join("\n");
    expect([...new Set<string>(got.map((f) => f.slug))].sort()).toEqual([...slugs].sort());
    for (const reason of reasons) expect(message).toContain(reason);
  });
});
