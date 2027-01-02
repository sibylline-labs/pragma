import { describe, expect, test } from "bun:test";
import { defineArchetype, definePropertyPack, verifyVirtualRepo, type V2FindingSlug, type VerifyRepoOptions } from "../src/core/browser";
import { ACME_ESTATE, acmeWith } from "./support/acme-estate";

type Changes = Parameters<typeof acmeWith>[0];
const verify = (changes: Changes, opts: VerifyRepoOptions = {}) => verifyVirtualRepo(acmeWith(changes), opts);
/** `service:slug` of every error. */
const errors = (changes: Changes, opts?: VerifyRepoOptions) =>
  [...new Set(verify(changes, opts).errors.map((f) => `${f.service}:${f.slug}`))].sort();

const CHECKS = "apps/checks/pragma.ts";
const GATEWAY = "apps/gateway/pragma.ts";
const ORDERS = "apps/orders/pragma.ts";
const STORE = "apps/checks/src/store.ts";
const EXECUTE = "apps/orders/src/execute.ts";
const SHOP = "apps/orders/src/adapters/shop.ts";
const RPC = 'door: "srn:door:acme-checks/rpc",';

describe("pragma.ts kernel: one broken declaration, one finding", () => {
  const cases: readonly (readonly [string, Changes, readonly `${string}:${V2FindingSlug}`[]])[] = [
    ["vendor outside the archetype's allow list", { "apps/agents/pragma.ts": [["models/service/chat", "crm/service/crm"]] }, ["acme-agents:arch-vendor-forbidden"]],
    ["vendor on an archetype that allows none", { [GATEWAY]: [["clients: {", 'vendors: ["crm/service/crm"], clients: {']] }, ["acme-gateway:arch-vendor-forbidden"]],
    ["too many vendors", { "apps/ingest-alerts/pragma.ts": [['["alerts/service/webhook"]', '["alerts/service/webhook", "crm/service/crm"]']] }, ["acme-ingest-alerts:arch-vendor-limit-exceeded"]],
    ["key with a forbidden prefix", { "apps/accounts/pragma.ts": [["IDP_CLIENT_SECRET", "ALERTS_WEBHOOK_KEY"]] }, ["acme-accounts:arch-key-forbidden"]],
    ["object on an archetype that owns none", { [GATEWAY]: [["keys: [", "owns: { objects: [Player] }, keys: ["]] }, ["acme-gateway:arch-ownership-violation", "acme-players:arch-ownership-conflict"]],
    ["two domains in a one-domain service", { [CHECKS]: [["[CheckRun]", "[CheckRun, Alert]"]] }, ["acme-checks:arch-ownership-violation", "acme-ingest-alerts:arch-ownership-conflict"]],
    ["missing tenant", { [CHECKS]: [["tenant: OrgTenant,", ""]] }, ["acme-checks:arch-tenant-required"]],
    ["ingest without a queue", { "apps/ingest-alerts/pragma.ts": [['to: "srn:res:cloudflare/queue/events", via: "queue:push"', 'to: "srn:door:acme-accounts/rpc", via: "binding"']] }, ["acme-ingest-alerts:arch-ingest-must-queue"]],
    ["call to a forbidden archetype", { "apps/scoring/pragma.ts": [["clients: {", 'clients: { gw: defineClient({ to: "srn:door:acme-gateway/api" }),']] }, ["acme-scoring:arch-call-denied"]],
    ["call across an isolation line", { "apps/scoring/pragma.ts": [["clients: {", 'isolatedFrom: ["acme-players"], clients: {']] }, ["acme-scoring:arch-isolated-call"]],
    ["pci object outside a vault", { [CHECKS]: [["[CheckRun]", "[Card]"]] }, ["acme-checks:arch-ownership-conflict", "acme-checks:custody-scope-violation"]],
    ["money door declared open", { [ORDERS]: [["money: true,", 'money: true, open: { because: "demo" },']] }, ["acme-orders:finance-money-door-open"]],
    ["money door without a mandate", { [ORDERS]: [["auth/mandate#verified", "auth/session#verified"]] }, ["acme-orders:finance-mandate-required"]],
    ["retried payment", { [ORDERS]: [["maxRetries: 0", "maxRetries: 2"]] }, ["acme-orders:finance-retry-forbidden"]],
    ["payment amount from an unreserved state", { [ORDERS]: [["#reserved", "#raw"]] }, ["acme-orders:finance-amount-contract-missing"]],
    ["malformed anchor probe", { [ORDERS]: [["infra:escrow-live", "ping"]] }, ["acme-orders:anchor-probe-invalid"]],
    ["link to an undeclared door", { "apps/orders/src/links.ts": [["acme-orders/checkout", "acme-orders/ghost"]] }, ["OrderLinks:finance-hal-door-missing"]],
    ["link missing a guard", { "apps/orders/src/links.ts": [['"kyc:verified", ', ""]] }, ["OrderLinks:finance-hal-guard-missing"]],
    ["foreign object minted", { "apps/scoring/src/mint.ts": 'export const m = verifier({\n  to: "srn:obj:checks/run#stored",\n});' }, ["acme-scoring:arch-ownership-violation"]],
    ["forbidden import over several lines", { "apps/gateway/src/a.ts": 'import {\n  tenant,\n} from "@acme/core/do";' }, ["acme-gateway:arch-import-forbidden"]],
    ["payment before its reconcile key", { [EXECUTE]: [["await writeReconcileKey(hold.key);", "if (hold.key) { await writeReconcileKey(hold.key); }"]] }, ["acme-orders:arch-order-violated"]],
    ["custody field in a multi-line sink call", { [EXECUTE]: "export const f = (pan: string) => TraceSpan.info({\n  pan,\n});" }, ["acme-orders:custody-sink-violation"]],
    ["zone minting, calling out and emitting past its limit", { [SHOP]: 'const a = verifier({ to: "srn:obj:orders/order#settled" });\nconst b = defineClient({ to: "srn:res:x/service/y" });\nemitState("srn:obj:orders/step#proposed");\nemitState(name);' }, ["acme-orders:zone-client-forbidden", "acme-orders:zone-emit-disallowed", "acme-orders:zone-mint-forbidden"]],
    ["zone mint inside a template", { [SHOP]: 'export const s = `${verifier({ to: "srn:obj:orders/offer#raw" })}`;' }, ["acme-orders:zone-mint-forbidden"]],
    ["zone client inside a nested template", { [SHOP]: 'export const s = `a ${`b ${defineClient({ to: "srn:res:x/service/y" })}`}`;' }, ["acme-orders:zone-client-forbidden"]],
    ["zone emit inside a template", { [SHOP]: 'export const s = `${emitState("srn:obj:orders/step#proposed")}`;' }, ["acme-orders:zone-emit-disallowed"]],
    ["zone emit of a substituted template, which is no string literal", { [SHOP]: 'emitState(`${"srn:obj:orders/offer#raw"}`);' }, ["acme-orders:zone-emit-disallowed"]],
    ["foreign object minted inside a template", { "apps/scoring/src/mint.ts": 'export const m = `${verifier({ to: "srn:obj:checks/run#stored" })}`;' }, ["acme-scoring:arch-ownership-violation"]],
    ["zone importing a banned symbol under an alias", { [SHOP]: 'import { verifier as v } from "@sibylline-labs/pragma";' }, ["acme-orders:zone-import-forbidden"]],
    ["zone file that cannot be read", { [SHOP]: "const a = `open;" }, ["acme-orders:source-unreadable"]],
    ["YAML manifest", { "apps/checks/eris.yaml": "service: acme-checks" }, ["estate:yaml-manifest-deprecated"]],
  ];
  // admits: algorithmic: each row pins one gate branch across cascading files; types check a single descriptor, never the relations between services
  test.each(cases)("%s", (_name, changes, expected) => {
    expect(errors(changes)).toEqual([...expected].sort());
  });

  // admits: algorithmic: the control for every row above; without it a kernel that always reports would pass them
  test("the unmodified estate is clean", () => {
    expect(verify({}).findings).toEqual([]);
  });
});

describe("pragma.ts kernel: what cannot be read is refused", () => {
  const unreadable: readonly (readonly [string, Changes])[] = [
    ["spread in a client", { [GATEWAY]: [['via: "binding", entrypoint: "ChecksEntrypoint"', "...shared"]] }],
    ["non-literal boolean", { "apps/agents/pragma.ts": [['via: "https"', 'via: "https", serviceIdentity: isProd']] }],
    ["misspelled field", { [CHECKS]: [["allowedCallers", "allowedCaller"]] }],
    ["archetype rule the reader does not know", { "pragma.ts": [["forbidMinting: true", "forbidMint: true"]] }],
    ["door built by a helper", { "apps/accounts/pragma.ts": [["defineDoor(", "makeDoor("]] }],
    ["unparsable sunset", { [CHECKS]: [[RPC, `${RPC} deprecated: { sunsetBefore: "next spring" },`]] }],
    ["unclosed bracket", { [CHECKS]: "export default defineService('acme-checks', {" }],
  ];
  // admits: boundary-io: a rule hidden behind syntax the reader skips must fail, or the gate passes on code it never saw
  test.each(unreadable)("%s", (_name, changes) => {
    expect(errors(changes)).toContain("estate:pragma-ts-unreadable");
  });

  // admits: algorithmic: cascade lookup across files, which no per-file type check covers once symbols are read by name
  test("unknown, ambiguous and shadowed declarations are reported", () => {
    expect(errors({ [CHECKS]: [["archetype: DomainWorker", "archetype: Mystery"]] })).toContain("estate:pragma-ts-unresolved");

    const dup = 'export const Widget = defineObject({ id: "srn:obj:NAME/widget", domain: "NAME", states: { raw: "entry" } });';
    const twoWidgets = { "libs/a/pragma.ts": dup.replaceAll("NAME", "a"), "libs/b/pragma.ts": dup.replaceAll("NAME", "b") };
    expect(errors({ ...twoWidgets, [CHECKS]: [["[CheckRun]", "[Widget]"]] })).toEqual(["estate:pragma-ts-unresolved"]);
    // A nearer declaration settles it.
    expect(errors({ ...twoWidgets, [CHECKS]: [["[CheckRun]", "[Widget]"], ["\nexport default", `\n${dup.replaceAll("NAME", "c")}\nexport default`]] })).toEqual([]);

    // A laxer archetype of the same name next to the service must not replace the shared one unnoticed.
    const lax = 'export const LedgerWorker = defineArchetype("LedgerWorker", { summary: "lax" });';
    expect(errors({ [ORDERS]: [["\nexport default", `\n${lax}\nexport default`]] })).toEqual(["estate:pragma-ts-duplicate"]);
  });

  // admits: integration: a pack reaches the kernel only as host-supplied data, so its rules must apply and its absence must fail
  test("property packs resolve only when supplied", () => {
    const Sealed = defineArchetype("Sealed", { summary: "No vendors.", graph: { vendors: "none" } });
    const changes: Changes = {
      "pragma.ts": [['name: "acme",', 'name: "acme", packs: [SealedPack],']],
      "apps/agents/pragma.ts": [["InferenceWorker", "Sealed"]],
    };
    expect(errors(changes)).toEqual(["estate:pragma-ts-unresolved"]);
    const packs = { SealedPack: definePropertyPack({ name: "sealed", archetypes: [Sealed] }) };
    expect(errors(changes, { packs })).toEqual(["acme-agents:arch-vendor-forbidden"]);
  });

  // admits: algorithmic: all enclosing zones and the owning service apply to a file; a nested pragma.ts cannot opt out
  test("a nested zone cannot loosen the zone around it", () => {
    const nested = `
export const Loose = defineZoneArchetype("Loose", { summary: "anything", kind: "isolated", overrides: { mode: "warn-and-log" } });
export default defineZone({ name: "loose", archetype: Loose });`;
    expect(errors({
      "apps/orders/src/adapters/x/pragma.ts": nested,
      "apps/orders/src/adapters/x/a.js": 'const c = defineClient({ to: "srn:res:x/service/y" });',
    })).toEqual(["acme-orders:zone-client-forbidden", "order-adapters:zone-declaration-forbidden"]);
  });
});

describe("archetype source rules", () => {
  // admits: algorithmic: token matching over casts, index access and nesting, where a miss is a silent bypass
  test("a required wrapper is seen through casts and index access", () => {
    const slugs = (expr: string) => errors({ [STORE]: `export const f = (env: Env, id: string) => ${expr};` });
    for (const raw of ["env.ChecksTenant.get(id)", "env.ChecksTenant!.get(id)", 'env["ChecksTenant"].get(id)', "(env.ChecksTenant as any).get(id)", "((env.ChecksTenant as unknown) as Ns<A, B>).get(id)", "wrap(env.ChecksTenant.get(id))"]) {
      expect(slugs(raw), raw).toEqual(["acme-checks:arch-wrapper-required"]);
    }
    for (const wrapped of ["usNamespace(env.ChecksTenant).get(id)", "usNamespace(env.ChecksTenant as any).get(id)", "env.Other.get(id)", "env.ChecksTenant.idFromName(id)"]) {
      expect(slugs(wrapped), wrapped).toEqual([]);
    }
  });
});

describe("Worker bindings and entrypoint callers", () => {
  const config = (binding: string) =>
    `import { bindings, defineConfig } from "cf/config";\nexport default defineConfig({ worker: { name: "w", env: { B: ${binding} } } });`;
  const cases: readonly (readonly [string, Changes, readonly string[]])[] = [
    ["restricted entrypoint", { "apps/gateway/cloudflare.config.ts": config('bindings.worker({ worker: "acme-players", exportName: "PlayersInbox" })') }, ["acme-gateway:arch-entrypoint-caller-denied"]],
    ["restricted entrypoint from wrangler", { "apps/scoring/wrangler.jsonc": [["PlayersInbox", "PlayersPublic"]] }, ["acme-scoring:arch-entrypoint-caller-denied"]],
    ["entrypoint no door declares", { "apps/gateway/cloudflare.config.ts": config('bindings.worker({ worker: "acme-players" })') }, ["acme-gateway:arch-entrypoint-undeclared"]],
    ["Worker with no pragma.ts", { "apps/rogue/cloudflare.config.ts": config('bindings.worker({ worker: "acme-players", exportName: "PlayersInbox" })') }, ["rogue:arch-entrypoint-caller-denied"]],
    ["declared client", { "apps/agents/pragma.ts": [["clients: {", 'clients: { c: defineClient({ to: "srn:door:acme-checks/rpc" }),']] }, ["acme-agents:arch-entrypoint-caller-denied"]],
    ["foreign Durable Object", { "apps/scoring/cloudflare.config.ts": config('bindings.durableObject({ worker: "acme-checks", exportName: "ChecksTenant" }), ScoringTenant: bindings.durableObject({ worker: "w", exportName: "ScoringTenant" })') }, ["acme-scoring:arch-do-ownership-violation"]],
    ["caller that no longer exists", { [CHECKS]: [['["acme-gateway"]', '["acme-gateway", "acme-legacy"]']] }, ["acme-checks:arch-entrypoint-stale-caller"]],
    ["config that needs running", { "apps/gateway/cloudflare.config.ts": "export default makeConfig();" }, ["acme-gateway:wrangler-invalid"]],
  ];
  // admits: boundary-io: the entrypoint must survive both real config formats for the caller list to mean anything
  test.each(cases)("%s", (_name, changes, expected) => {
    expect(errors(changes)).toEqual([...expected]);
  });
});

describe("@pragma-allow", () => {
  const raw = "export const t = (env: Env, id: string) => env.ChecksTenant.get(id);";
  const allow = "// @pragma-allow arch-wrapper-required: migration probe";
  const at = (source: string) => verify({ [STORE]: source });

  // admits: algorithmic: the line window decides whether a comment silences code its author never looked at
  test("binds to the same line or the line above, and nothing further", () => {
    for (const source of [`${raw} ${allow}`, `${allow}\n${raw}`]) {
      const res = at(source);
      expect(res.errors).toEqual([]);
      expect(res.warnings.map((f) => f.slug)).toEqual(["arch-wrapper-required"]);
      expect(res.overrides).toEqual([
        expect.objectContaining({ slug: "arch-wrapper-required", service: "acme-checks", honoured: true, reason: "migration probe" }),
      ]);
    }
    for (const source of [`${allow}\n\n${raw}`, `${raw}\n${allow}`, `${allow.replace("arch-wrapper-required", "arch-import-forbidden")}\n${raw}`, `${allow.replace(" migration probe", "")}\n${raw}`]) {
      const res = at(source);
      expect(res.errors.map((f) => f.slug)).toEqual(["arch-wrapper-required"]);
      expect(res.overrides).toEqual([]);
    }
  });

  // admits: algorithmic: a deny archetype must keep the error and still leave a record of the attempt
  test("is refused, and recorded, where the archetype denies overrides", () => {
    const res = verify({ [EXECUTE]: "// @pragma-allow arch-order-violated: hotfix\nexport const pay = () => executePayment({});" });
    expect(res.errors.map((f) => f.slug)).toEqual(["arch-order-violated"]);
    expect(res.overrides).toEqual([expect.objectContaining({ slug: "arch-order-violated", honoured: false, line: 1 })]);
  });

  // admits: algorithmic: 3+ contiguous stacked allows on defineService must honour each slug while blank/comment gaps break the stack and duplicate slugs stay unused
  test("honours contiguous stacked allows above defineService and breaks on gaps", () => {
    const stack = (gap = "", extra = "") => ({
      "pragma.ts": `
export const Tight = defineArchetype("Tight", {
  summary: "t",
  graph: { vendors: { max: 1 }, mustTerminateOn: "queue", ingress: "binding-only" },
  overrides: { mode: "warn-and-log" },
});
export default defineEstate({ name: "acme" });
`,
      "apps/w/pragma.ts": [
        extra,
        "// @pragma-allow arch-ingress-forbidden: pending migration",
        gap,
        "// @pragma-allow arch-ingest-must-queue: held in memory",
        'export default defineService("w", { // @pragma-allow arch-vendor-limit-exceeded: two feeds',
        "  archetype: Tight,",
        '  vendors: ["a/service/a", "b/service/b"],',
        "});",
      ].filter((l) => l !== "").join("\n"),
      "apps/w/wrangler.json": JSON.stringify({ name: "w", workers_dev: false, preview_urls: false, routes: ["w.acme.test/*"] }),
    });
    const clean = verifyVirtualRepo(stack());
    expect(clean.errors).toEqual([]);
    expect(clean.warnings.map((f) => f.slug).sort()).toEqual([
      "arch-ingest-must-queue", "arch-ingress-forbidden", "arch-vendor-limit-exceeded",
    ]);
    expect(clean.overrides.map((o) => o.slug).sort()).toEqual([
      "arch-ingest-must-queue", "arch-ingress-forbidden", "arch-vendor-limit-exceeded",
    ]);
    const blank = verifyVirtualRepo(stack(" "));
    expect(blank.errors.map((f) => f.slug)).toEqual(["arch-ingress-forbidden"]);
    const note = verifyVirtualRepo(stack("// plain comment"));
    expect(note.errors.map((f) => f.slug)).toEqual(["arch-ingress-forbidden"]);
    const dup = verifyVirtualRepo(stack("", "// @pragma-allow arch-ingest-must-queue: duplicate"));
    expect(dup.errors).toEqual([]);
    expect(dup.overrides.filter((o) => o.slug === "arch-ingest-must-queue")).toHaveLength(1);
    expect(dup.overrides.find((o) => o.slug === "arch-ingest-must-queue")!.line).toBe(3);
  });
});

describe("base to head and observations", () => {
  // admits: algorithmic: scope narrowing across two revisions has no single file a type or lint could judge
  test("a mandate scope may tighten but not widen", () => {
    const base = { base: ACME_ESTATE };
    const slugs = (changes: Changes) => verify(changes, base).errors.map((f) => f.message.replace(/^door '[^']+' dropped /, ""));
    expect(slugs({ [ORDERS]: [['"merchant"], directRootOnly: true', '"merchant", "country"], directRootOnly: true']] })).toEqual([]);
    expect(slugs({ [ORDERS]: [['"merchant"], directRootOnly: true', "]"]] })).toEqual([
      "directRootOnly from its mandate scope", "predicate 'merchant' from its mandate scope",
    ]);
  });

  // admits: algorithmic: TTL arithmetic at its boundary, plus the unobserved case
  test("a freezing anchor blocks once stale or unobserved", () => {
    const seenAt = Date.parse("2026-12-28T18:00:00Z");
    const anchor = { srn: "srn:res:chain/base/escrow", observed: true, observed_at: "2026-12-28T18:00:00Z" };
    const run = (anchors: object[], ageSeconds: number) =>
      verify({}, { observations: { anchors, service_envs: {} } as never, nowMs: seenAt + ageSeconds * 1000 }).errors.map((f) => f.slug);
    expect(run([anchor], 300)).toEqual([]);
    expect(run([anchor], 301)).toEqual(["finance-anchor-frozen"]);
    expect(run([], 0)).toEqual(["finance-anchor-frozen"]);
  });
});
