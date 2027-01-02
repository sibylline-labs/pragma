import { describe, expect, test } from "bun:test";
import { assembleV1Graph } from "../src/core/graph/index";
import { parseV1Sources } from "../src/core/parse/index";
import { verifyV1 } from "../src/core/verify/index";
import { parseV1InfraConfigText } from "../src/io/index";

const FLAGS = ["workers_dev", "preview_urls"] as const;

function findings(file: string, text: string, source = "") {
  const infra = new Map([["acme-api", parseV1InfraConfigText("acme-api", file, text)]]);
  const files = source ? [{ path: "apps/acme-api/src/index.ts", service: "acme-api", lang: "ts" as const, source }] : [];
  const ws = parseV1Sources(files, { infraByService: infra });
  return verifyV1(ws, assembleV1Graph(ws)).findings.filter((f) => f.slug === "ingress-backdoor-url");
}

type Flags = { routed: boolean; workers_dev?: boolean; preview_urls?: boolean };

const FORMATS: Record<string, (f: Flags) => string> = {
  "wrangler.json": (f) => JSON.stringify({ name: "acme-api", ...(f.routed ? { routes: ["api.acme.test/*"] } : {}), workers_dev: f.workers_dev, preview_urls: f.preview_urls }),
  "wrangler.jsonc": (f) => `// c\n${FORMATS["wrangler.json"]!(f)}`,
  "wrangler.toml": (f) =>
    [`name = "acme-api"`, ...(f.routed ? [`route = "api.acme.test/*"`] : []), ...FLAGS.flatMap((k) => (f[k] === undefined ? [] : [`${k} = ${f[k]}`]))].join("\n"),
  "cloudflare.config.ts": (f) =>
    `import { defineConfig } from "cf/config";\nexport default defineConfig({ worker: { name: "acme-api", ${f.routed ? `domains: ["api.acme.test"], ` : ""}${
      f.workers_dev === undefined ? "" : `workersDev: ${f.workers_dev}, `
    }${f.preview_urls === undefined ? "" : `previewUrls: ${f.preview_urls}`} } });`,
};

const CASES: [string, Flags, string[]][] = [
  ["routed, workers_dev true", { routed: true, workers_dev: true, preview_urls: false }, ["workers_dev is true"]],
  ["routed, preview_urls true", { routed: true, workers_dev: false, preview_urls: true }, ["preview_urls is true"]],
  ["routed, preview_urls omitted", { routed: true, workers_dev: false }, ["preview_urls is omitted"]],
  ["routed, workers_dev omitted", { routed: true, preview_urls: false }, ["workers_dev is omitted"]],
  ["binding-only, preview_urls omitted", { routed: false, workers_dev: false }, ["preview_urls is omitted"]],
  ["binding-only, preview_urls true", { routed: false, workers_dev: false, preview_urls: true }, ["preview_urls is true"]],
  ["routed and both false", { routed: true, workers_dev: false, preview_urls: false }, []],
  ["binding-only and both false", { routed: false, workers_dev: false, preview_urls: false }, []],
  ["the account subdomain is the front door", { routed: false, workers_dev: true }, []],
];

describe.each(Object.keys(FORMATS))("ingress-backdoor-url in %s", (name) => {
  // admits: algorithmic: each tri-state combination of routes, workers_dev and preview_urls has its own verdict
  test.each(CASES)("%s", (_label, flags, reasons) => {
    const path = `apps/acme-api/${name}`;
    const got = findings(path, FORMATS[name]!(flags));
    expect(got.length).toBe(reasons.length === 0 ? 0 : 1);
    for (const reason of reasons) {
      expect(got[0]!.message).toContain(reason);
      expect(got[0]!.message).toContain(path);
      expect(got[0]!.tier).toBe("error");
    }
  });
});

describe("ingress-backdoor-url scopes", () => {
  // admits: algorithmic: a wrangler env inherits the top-level keys it does not set, and the finding names that env
  test("env inheritance", () => {
    const got = findings(
      "apps/acme-api/wrangler.jsonc",
      `{ "workers_dev": false, "preview_urls": false, "env": {
        "clean": { "routes": ["a.acme.test/*"] },
        "open": { "routes": ["b.acme.test/*"], "preview_urls": true } } }`,
    );
    expect(got.map((f) => f.message)).toEqual([expect.stringContaining("wrangler.jsonc env.open")]);
  });

  // admits: algorithmic: `routes: []` in an env replaces the top-level routes, so it is not routed
  test("an env that empties routes", () => {
    const got = findings(
      "apps/acme-api/wrangler.jsonc",
      `{ "routes": ["a.acme.test/*"], "workers_dev": false, "preview_urls": false,
        "env": { "dev": { "routes": [], "workers_dev": true } } }`,
    );
    expect(got).toEqual([]);
  });

  // admits: algorithmic: a cloudflare.config.ts mode inherits nothing from the default mode
  test("standalone mode", () => {
    const got = findings(
      "apps/acme-api/cloudflare.config.ts",
      `import { defineConfig } from "cf/config";
export default defineConfig(({ mode }) => {
  if (mode === "staging") return { worker: { name: "w", domains: ["s.acme.test"] } };
  return { worker: { name: "w", domains: ["a.acme.test"], workersDev: false, previewUrls: false } };
});`,
    );
    expect(got.map((f) => f.message)).toEqual([expect.stringContaining("cloudflare.config.ts mode staging")]);
  });

  // admits: integration: a public door beside a binding door must not suppress the config check
  test("mixed-exposure Worker", () => {
    const got = findings(
      "apps/acme-api/wrangler.jsonc",
      `{ "routes": ["api.acme.test/*"], "workers_dev": true, "preview_urls": false }`,
      `import { defineDoor } from "@sibylline-labs/pragma";
export const pub = defineDoor({ door: "srn:door:acme-api/pub", exposure: "public", accepts: [], returns: [] });
export const rpc = defineDoor({ door: "srn:door:acme-api/rpc", exposure: "binding", accepts: [], returns: [] });`,
    );
    expect(got).toHaveLength(1);
  });
});
