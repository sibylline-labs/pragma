import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ConfigUnreadable, readCloudflareConfig, serviceExposure } from "../src/core/graph/index";
import { lintEstate } from "../src/core/lint/checks";
import { parseCloudflareConfigText } from "../src/io/wrangler";
import { loadEstate } from "../src/io/workspace";

const scratchBase = join(resolve(import.meta.dir, ".."), "data/scratch");
mkdirSync(scratchBase, { recursive: true });
const tempRoots: string[] = [];
afterAll(() => {
  for (const d of tempRoots) rmSync(d, { recursive: true, force: true });
});

function makeTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(scratchBase, "cf-config-"));
  tempRoots.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), content, "utf8");
  }
  return dir;
}

const MIGRATED = `
import { bindings, defineConfig, triggers, type CloudflareConfig } from "cf/config";
import { tenants } from "./tenants";

/** Every scope's service bindings; \`suffix\` is the scope's Worker-name suffix. */
function serviceBindings(suffix: "" | "-staging" | "-prod") {
  const to = <const E extends string>(app: string, exportName: E) =>
    bindings.worker({ worker: \`shop-\${app}\${suffix}\`, exportName });
  return { AUTH: to("auth", "AuthEntrypoint"), BILLING: to("billing", "BillingEntrypoint") };
}

const shared = (env: "staging" | "prod"): CloudflareConfig => ({
  worker: {
    name: \`shop-api-\${env}\`,
    workersDev: false,
    ...(env === "prod" ? { domains: ["api.example.com"] } : {}),
    triggers: [triggers.queue({ name: \`jobs-\${env}\`, deadLetterQueue: \`jobs-dlq-\${env}\` })],
    env: {
      LOG_LEVEL: bindings.text(process.env.LOG_LEVEL ?? "info"),
      TENANTS: bindings.json(tenants),
      JOBS: bindings.queue({ name: \`jobs-\${env}\` }),
      ...serviceBindings(\`-\${env}\`),
      ROOM: bindings.durableObject({ worker: \`shop-api-\${env}\`, exportName: "Room" }),
    },
  },
});

export default defineConfig((ctx) => {
  switch (ctx.mode) {
    case "staging":
      return shared("staging");
    case "prod": {
      return shared("prod");
    }
    default:
      return { worker: { name: "shop-api", workersDev: false, env: { ...serviceBindings("") } } } satisfies CloudflareConfig;
  }
});
`;

describe("cloudflare.config.ts read without running it", () => {
  // admits: algorithmic: modes, closures, generic arrows, templates, ternary spreads and switch fall-through have no type or schema that holds them
  test("reads each mode's bindings, triggers and routes", () => {
    const modes = readCloudflareConfig(MIGRATED);
    expect(modes.map((m) => m.mode)).toEqual(["", "staging", "prod"]);
    const prod = modes.find((m) => m.mode === "prod")!.doc;
    expect(prod.workers_dev).toBe(false);
    expect(prod.routes).toEqual([{ custom_domain: true }]);
    expect(prod.services).toEqual([
      { binding: "AUTH", service: "shop-auth-prod" },
      { binding: "BILLING", service: "shop-billing-prod" },
    ]);
    expect(prod.queues).toEqual({
      producers: [{ binding: "JOBS", queue: "jobs-prod" }],
      consumers: [{ queue: "jobs-prod", dead_letter_queue: "jobs-dlq-prod" }],
    });
    expect(prod.durable_objects).toEqual({ bindings: [{ name: "ROOM", class_name: "Room" }] });

    const cfg = parseCloudflareConfigText("shop-api", "apps/api/cloudflare.config.ts", MIGRATED);
    expect(cfg.envKeys).toEqual(["prod", "staging"]);
    expect(serviceExposure(cfg)).toMatchObject({ exposure: "public", because: "apps/api/cloudflare.config.ts mode prod declares 1 route(s)" });
  });

  // admits: algorithmic: a mode inherits nothing from the default mode, unlike a wrangler env block; reading it as inherited hides a public Worker
  test("a mode that leaves workersDev unset deploys to its account subdomain", () => {
    const text = `import { defineConfig } from "cf/config";
export default defineConfig(({ mode }) => mode === "prod" ? { worker: { name: "w-prod" } } : { worker: { name: "w", workersDev: false } });`;
    const cfg = parseCloudflareConfigText("w", "cloudflare.config.ts", text);
    expect(serviceExposure(cfg)).toMatchObject({ exposure: "public", because: expect.stringContaining("mode prod has no route and no workers_dev") });
  });

  // admits: algorithmic: fail-closed: a needed field the reader cannot know refuses, and one it does not need never does
  test("refuses an unknown value only where the facts need it", () => {
    const wrap = (env: string, head = "") =>
      `import { bindings, defineConfig } from "cf/config";\n${head}\nexport default defineConfig({ worker: { name: "w", workersDev: false, env: { ${env} } } });`;
    expect(readCloudflareConfig(wrap(`LOG: bindings.text(process.env.LOG)`))).toHaveLength(1);
    const refusals: [string, RegExp][] = [
      [wrap(`AUTH: bindings.worker({ worker: process.env.AUTH })`), /worker\.env\.AUTH\.worker is not a static value in the default mode/],
      [wrap(`...extra`, `import { extra } from "./extra";`), /worker\.env is not a static value/],
      [wrap(`Q: makeQueue()`, `import { makeQueue } from "./q";`), /worker\.env\.Q is not a static value/],
      [`import { defineConfig } from "cf/config";\nimport base from "./base";\nexport default defineConfig({ worker: base });`, /worker is not a static value/],
      [`import { defineConfig } from "cf/config";\nexport default defineConfig((ctx) => { if (process.env.X) return {}; return {}; });`, /line 2: a branch depends on a value that is not static/],
      [`const c = { worker: { name: "w" } };\nc.worker.workersDev = true;\nexport default c;`, /line 2: an expression statement is outside the static subset/],
    ];
    for (const [text, why] of refusals) expect(() => readCloudflareConfig(text)).toThrow(why);
    expect(() => readCloudflareConfig("export default {")).toThrow(ConfigUnreadable);
  });
});

describe("cloudflare.config.ts in an estate", () => {
  const files = {
    "pragma.yaml": "service: shop\nkind: root\ndiscover:\n  paths: [apps]\n",
    "apps/api/pragma.yaml": "service: shop-api\ndiscover:\n  paths: [src]\n",
    "apps/api/cloudflare.config.ts": MIGRATED,
    "apps/api/wrangler.jsonc": '{ "name": "shop-api", "workers_dev": false }',
    "apps/api/src/index.ts": `import { defineEntrypoint } from "@sibylline-labs/pragma/static";
export const door = defineEntrypoint({ door: "api", auth: [{ kind: "bearer" }], principals: ["user"] });
`,
  };

  // admits: integration: the config file, lint's exposure derivation and the --wrangler-json override meet only in loadEstate
  test("derives the door's exposure from it, and --wrangler-json replaces it", () => {
    const dir = makeTempRepo(files);
    const estate = loadEstate(dir);
    expect(estate.wranglers.map((w) => w.file)).toEqual(["apps/api/cloudflare.config.ts"]);
    const lint = (e: typeof estate) => lintEstate({ ...e, wranglers: e.wranglers }).filter((f) => f.slug.startsWith("entry-"));
    expect(lint(estate)).toEqual([]);

    writeFileSync(join(dir, "evaluated.json"), JSON.stringify({ "shop-api": { workers_dev: false } }));
    const overridden = loadEstate(dir, { wranglerJson: "evaluated.json" });
    expect(lint(overridden)).toEqual([]);
    expect(overridden.wranglers[0]!.scopes[0]!.reach).toEqual({ routes: 0, workers_dev: false });

    writeFileSync(join(dir, "typo.json"), JSON.stringify({ "shop-apl": {} }));
    expect(() => loadEstate(dir, { wranglerJson: "typo.json" })).toThrow(/names no service of this estate: shop-apl/);
  });
});
