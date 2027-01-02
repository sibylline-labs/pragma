/** Every Worker config the repository holds is read by `lint`, or reported as unreadable. */

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { verifyV1 } from "../src/core/index";
import { assembleV1Graph } from "../src/core/graph/assemble";
import { loadV1Workspace } from "../src/io/workspace";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "pragma-discovery-"));
  dirs.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function errors(files: Record<string, string>): string[] {
  const ws = loadV1Workspace(repo(files));
  return verifyV1(ws, assembleV1Graph(ws)).findings.filter((f) => f.tier === "error").map((f) => `${f.slug} ${f.file}`);
}

const routed = JSON.stringify({ name: "w", routes: ["a.example.com/*"] });
const closed = JSON.stringify({ name: "w", workers_dev: false, preview_urls: false });
const cf = (previews: string, head = "") =>
  `import { defineConfig } from "cf/config";\n${head}export default defineConfig(({ mode }) => ({ worker: { name: "a", domains: ["a.example.com"], workersDev: false, previewUrls: ${previews} } }));`;
const switched = (body: string) =>
  `import { defineConfig } from "cf/config";\nexport default defineConfig(({ mode }) => { ${body} });`;
const safe = `{ worker: { name: "a", domains: ["a.example.com"], workersDev: false, previewUrls: false } }`;

describe("configs lint must not skip", () => {
  // admits: integration: an unparsable config is dropped and lint passes
  test("a syntax error is reported", () => {
    expect(errors({ "apps/a/wrangler.jsonc": "{ routes: [" })).toEqual(["wrangler-invalid apps/a/wrangler.jsonc"]);
  });

  // admits: integration: a config that cannot be read without running it is dropped and lint passes
  test("a non-literal previewUrls is reported", () => {
    expect(errors({ "apps/a/cloudflare.config.ts": cf(`process.env.P === "1"`) })).toEqual(["wrangler-invalid apps/a/cloudflare.config.ts"]);
  });

  // admits: integration: a root Worker beside nested services is ignored
  test("a root config is read in a workspace layout", () => {
    expect(errors({ "wrangler.jsonc": routed, "apps/a/wrangler.jsonc": closed })).toEqual(["ingress-backdoor-url wrangler.jsonc"]);
  });

  // admits: integration: one same-named Worker overwrites another, whichever order the walk takes
  test.each([["a", "b"], ["b", "a"]])("a routed Worker in %s is checked beside a same-named one in %s", (open, other) => {
    const pkg = (scope: string) => JSON.stringify({ name: `@${scope}/api` });
    expect(errors({
      [`apps/${open}/package.json`]: pkg("x"), [`apps/${open}/wrangler.jsonc`]: routed,
      [`apps/${other}/package.json`]: pkg("y"), [`apps/${other}/wrangler.jsonc`]: closed,
    })).toEqual([`ingress-backdoor-url apps/${open}/wrangler.jsonc`]);
  });

  // admits: integration: door exposure checks read only one same-named Worker config depending on walk order
  test.each([["a", "b"], ["b", "a"]])("door exposure in %s checks its own config beside a same-named Worker in %s", (own, other) => {
    const pkg = (scope: string) => JSON.stringify({ name: `@${scope}/api` });
    const doorSrc = `import { defineDoor } from "./stub";\nexport const d = defineDoor({ door: "srn:door:api/get", exposure: "public" });\n`;
    expect(errors({
      [`apps/${own}/package.json`]: pkg("x"), [`apps/${own}/wrangler.jsonc`]: closed, [`apps/${own}/src/index.ts`]: doorSrc,
      [`apps/${other}/package.json`]: pkg("y"), [`apps/${other}/wrangler.jsonc`]: JSON.stringify({ name: "w", workers_dev: true }),
    })).toEqual([`via-config-mismatch apps/${own}/src/index.ts`]);
  });

  // admits: integration: client binding checks read only one same-named Worker config depending on walk order
  test.each([["a", "b"], ["b", "a"]])("client binding in %s checks its own config beside a same-named Worker in %s", (own, other) => {
    const pkg = (scope: string) => JSON.stringify({ name: `@${scope}/api` });
    const clientSrc = `import { defineClient } from "./stub";\nexport const c = defineClient({ to: "srn:door:billing/charge", via: "binding", binding: "BILLING" });\n`;
    const billingDoor = `import { defineDoor } from "./stub";\nexport const d = defineDoor({ door: "srn:door:billing/charge", exposure: "binding" });\n`;
    const withBinding = JSON.stringify({ name: "w", workers_dev: false, preview_urls: false, services: [{ binding: "BILLING", service: "billing" }] });
    expect(errors({
      [`apps/${own}/package.json`]: pkg("x"), [`apps/${own}/wrangler.jsonc`]: closed, [`apps/${own}/src/index.ts`]: clientSrc,
      [`apps/${other}/package.json`]: pkg("y"), [`apps/${other}/wrangler.jsonc`]: withBinding,
      "apps/billing/wrangler.jsonc": closed, "apps/billing/src/index.ts": billingDoor,
    })).toEqual([`via-config-mismatch apps/${own}/src/index.ts`]);
  });

  // admits: integration: queue door checks read only one same-named Worker config depending on walk order
  test.each([["a", "b"], ["b", "a"]])("queue door in %s checks its own config beside a same-named Worker in %s", (own, other) => {
    const pkg = (scope: string) => JSON.stringify({ name: `@${scope}/api` });
    const doorSrc = `import { defineDoor } from "./stub";\nexport const q = defineDoor({ door: "srn:door:api/job", from: "srn:res:cloudflare/queue/jobs", via: "queue:pull" });\n`;
    const withQueue = JSON.stringify({ name: "w", workers_dev: false, preview_urls: false, queues: { consumers: [{ queue: "jobs" }] } });
    expect(errors({
      [`apps/${own}/package.json`]: pkg("x"), [`apps/${own}/wrangler.jsonc`]: closed, [`apps/${own}/src/index.ts`]: doorSrc,
      [`apps/${other}/package.json`]: pkg("y"), [`apps/${other}/wrangler.jsonc`]: withQueue,
    })).toEqual([`via-config-mismatch apps/${own}/src/index.ts`]);
  });

  // admits: integration: a parent pragma.ts has no enclosing Worker config so fallback checks all configs for the service
  test("a shared parent pragma.ts door sees both child Worker configs", () => {
    const parentPragma = `import { defineDoor, defineService } from "@sibylline-labs/pragma";\nexport default defineService("api", {\n  doors: { job: defineDoor({ door: "job", exposure: "queue", from: "srn:res:cloudflare/queue/jobs", via: "queue:pull" }) },\n});\n`;
    const withQueue = JSON.stringify({ name: "w-q", workers_dev: false, preview_urls: false, queues: { consumers: [{ queue: "jobs" }] } });
    const base = {
      "apps/api/pragma.ts": parentPragma,
      "apps/api/http/pragma.ts": `import { defineService } from "@sibylline-labs/pragma";\nexport default defineService("api", {});\n`,
      "apps/api/http/wrangler.jsonc": closed,
      "apps/api/worker/pragma.ts": `import { defineService } from "@sibylline-labs/pragma";\nexport default defineService("api", {});\n`,
    };
    const ws = loadV1Workspace(repo({ ...base, "apps/api/worker/wrangler.jsonc": withQueue }));
    expect(ws.doors).toHaveLength(1);
    expect(verifyV1(ws, assembleV1Graph(ws)).findings.filter((f) => f.tier === "error")).toEqual([]);
    expect(errors({ ...base, "apps/api/worker/wrangler.jsonc": closed })).toEqual(["via-config-mismatch apps/api/pragma.ts"]);
  });
});

describe("test harness configs", () => {
  // admits: integration: an unreadable or routed fixture config fails a repository that deploys neither
  test("a config under a test path is not reported", () => {
    expect(errors({ "apps/a/wrangler.jsonc": closed, "apps/a/test/workerd/wrangler.jsonc": routed, "apps/b/test/wrangler.jsonc": "{" })).toEqual([]);
  });
});

describe("a mode the config does not name", () => {
  // admits: algorithmic: a mode expression with no literal is only evaluated for the default mode
  test.each([
    ["ternary", cf("mode ? true : false")],
    ["negation", cf("!!mode")],
    ["table with a fallback", cf("({ staging: false }[mode] ?? true) && mode !== undefined")],
  ])("%s is evaluated", (_n, source) => {
    expect(errors({ "apps/a/cloudflare.config.ts": source })).toEqual(["ingress-backdoor-url apps/a/cloudflare.config.ts"]);
  });

  // admits: algorithmic: a config that rejects unknown modes must not be newly refused
  test.each([
    ["throws", switched(`switch (mode) { case undefined: case "production": return ${safe}; default: throw new Error("mode"); }`)],
    ["throws in an if", switched(`if (mode && mode !== "production") { throw new Error("mode"); } return ${safe};`)],
    ["has no table entry", switched(`const envs = { production: ${safe} }; return envs[mode ?? "production"];`)],
    ["has no worker entry", switched(`const ws = { production: { name: "a", domains: ["a.example.com"], workersDev: false, previewUrls: false } }; return { worker: ws[mode ?? "production"] };`)],
  ])("a config that %s for it passes", (_n, source) => {
    expect(errors({ "apps/a/cloudflare.config.ts": source })).toEqual([]);
  });

  // admits: algorithmic: a value unknown only for an unnamed mode is reported, not assumed safe
  test("an unreadable flag in an unnamed mode is reported", () => {
    expect(errors({ "apps/a/cloudflare.config.ts": cf("mode ? process.env.P : false") })).toEqual(["wrangler-invalid apps/a/cloudflare.config.ts"]);
  });

  // admits: algorithmic: a recovered table miss must not swallow a later non-static value in the same mode
  test.each([
    [
      "recovered with ??",
      `import { defineConfig } from "cf/config";\nconst urls = { production: false };\nexport default defineConfig(({ mode }) => ({ worker: { name: "a", domains: ["a.example.com"], workersDev: mode ? process.env.W : false, previewUrls: urls[mode ?? "production"] ?? false } }));`,
    ],
    [
      "optional-chained with ??",
      `import { defineConfig } from "cf/config";\nconst envs = { production: { previewUrls: false } };\nexport default defineConfig(({ mode }) => ({ worker: { name: "a", domains: ["a.example.com"], workersDev: false, previewUrls: envs[mode ?? "production"]?.previewUrls ?? false, triggers: mode ? [process.env.T] : [] } }));`,
    ],
  ])("a table miss %s still reports another unreadable field as wrangler-invalid", (_n, source) => {
    expect(errors({ "apps/a/cloudflare.config.ts": source })).toEqual(["wrangler-invalid apps/a/cloudflare.config.ts"]);
  });

  // admits: algorithmic: templated binding names must not invent resources for a made-up mode
  test("templated binding names are skipped without inventing resources", () => {
    const source = switched(`return { worker: { name: "a", workersDev: false, previewUrls: false, triggers: mode ? [{ type: "queue", name: \`q-\${mode}\` }] : [], domains: mode ? ["a.example.com"] : [] } };`);
    const infra = [...loadV1Workspace(repo({ "apps/a/cloudflare.config.ts": source })).infraByService.values()][0]!;
    expect([...infra.queueConsumers]).toEqual([]);
    expect(infra.exposure.exposure).toBe("public");
  });

  // admits: algorithmic: static bindings declared only in unnamed modes must still be read
  test("static bindings in an unnamed mode are read", () => {
    const source = `import { bindings, defineConfig } from "cf/config";\nexport default defineConfig(({ mode }) => ({ worker: { name: "a", workersDev: false, previewUrls: false, env: mode ? { ADMIN: bindings.worker({ worker: "admin" }), DO: bindings.durableObject({ exportName: "SecretDO" }) } : {}, triggers: mode ? [{ type: "queue", name: "jobs" }] : [] } }));`;
    const infra = [...loadV1Workspace(repo({ "apps/a/cloudflare.config.ts": source })).infraByService.values()][0]!;
    expect(infra.serviceBindings.get("ADMIN")).toBe("admin");
    expect([...infra.queueConsumers]).toEqual(["srn:res:cloudflare/queue/jobs"]);
  });

  // admits: algorithmic: non-static bindings declared only in unnamed modes must fail closed
  test("a non-static binding in an unnamed mode reports wrangler-invalid", () => {
    const source = `import { bindings, defineConfig } from "cf/config";\nexport default defineConfig(({ mode }) => ({ worker: { name: "a", workersDev: false, previewUrls: false, env: mode ? { API: bindings.worker({ worker: process.env.API }) } : {} } }));`;
    expect(errors({ "apps/a/cloudflare.config.ts": source })).toEqual(["wrangler-invalid apps/a/cloudflare.config.ts"]);
  });
});

describe("ctx.isPreview in cloudflare.config.ts", () => {
  // admits: algorithmic: hardcoding isPreview to false hides preview-only backdoors
  test("reports a backdoor URL enabled only when isPreview is true", () => {
    const source = `import { defineConfig } from "cf/config";\nexport default defineConfig(({ isPreview }) => ({ worker: { name: "a", domains: ["a.example.com"], workersDev: false, previewUrls: isPreview ? true : false } }));`;
    expect(errors({ "apps/a/cloudflare.config.ts": source })).toEqual(["ingress-backdoor-url apps/a/cloudflare.config.ts"]);
  });

  // admits: algorithmic: preview-only non-static values must fail closed
  test("reports wrangler-invalid when a preview-only field is not static", () => {
    const source = `import { defineConfig } from "cf/config";\nexport default defineConfig(({ isPreview }) => ({ worker: { name: "a", domains: ["a.example.com"], workersDev: false, previewUrls: isPreview ? process.env.P : false } }));`;
    expect(errors({ "apps/a/cloudflare.config.ts": source })).toEqual(["wrangler-invalid apps/a/cloudflare.config.ts"]);
  });

  // admits: algorithmic: preview-only branch combined with a literal mode must be discovered
  test("evaluates isPreview true for a literal mode", () => {
    const source = `import { defineConfig } from "cf/config";\nexport default defineConfig(({ mode, isPreview }) => ({ worker: { name: "a", domains: ["a.example.com"], workersDev: false, previewUrls: isPreview && mode === "staging" ? true : false } }));`;
    expect(errors({ "apps/a/cloudflare.config.ts": source })).toEqual(["ingress-backdoor-url apps/a/cloudflare.config.ts"]);
  });

  // admits: algorithmic: a config that throws for previews must not fail lint
  test("skips preview when the config throws on isPreview", () => {
    const source = `import { defineConfig } from "cf/config";\nexport default defineConfig(({ isPreview }) => { if (isPreview) throw new Error("no preview"); return { worker: { name: "a", domains: ["a.example.com"], workersDev: false, previewUrls: false } }; });`;
    expect(errors({ "apps/a/cloudflare.config.ts": source })).toEqual([]);
  });

  // admits: algorithmic: preview-only bindings must be read
  test("reads bindings declared only when isPreview is true", () => {
    const source = `import { bindings, defineConfig } from "cf/config";\nexport default defineConfig(({ isPreview }) => ({ worker: { name: "a", workersDev: false, previewUrls: false, env: isPreview ? { HELPER: bindings.worker({ worker: "helper" }) } : {} } }));`;
    const infra = [...loadV1Workspace(repo({ "apps/a/cloudflare.config.ts": source })).infraByService.values()][0]!;
    expect(infra.serviceBindings.get("HELPER")).toBe("helper");
  });
});

describe("an estate with a pragma.ts", () => {
  // admits: integration: the kernel and the source pass each report the same unreadable config
  test("reports an unreadable config once", () => {
    const root = repo({ "apps/a/wrangler.jsonc": "{ routes: [", "apps/a/pragma.ts": `import { defineService } from "@sibylline-labs/pragma";\ndefineService({ name: "a" });\n` });
    const out = spawnSync("bun", [join(import.meta.dir, "../bin/pragma.ts"), "lint", root, "--format", "json"], { encoding: "utf8" });
    const found = (JSON.parse(out.stdout) as { findings: { slug: string }[] }).findings.filter((f) => f.slug === "wrangler-invalid");
    expect(found).toHaveLength(1);
  });
});
