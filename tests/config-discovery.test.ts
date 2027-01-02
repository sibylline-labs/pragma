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
  ])("a config that %s for it passes", (_n, source) => {
    expect(errors({ "apps/a/cloudflare.config.ts": source })).toEqual([]);
  });

  // admits: algorithmic: a value unknown only for an unnamed mode is reported, not assumed safe
  test("an unreadable flag in an unnamed mode is reported", () => {
    expect(errors({ "apps/a/cloudflare.config.ts": cf("mode ? process.env.P : false") })).toEqual(["wrangler-invalid apps/a/cloudflare.config.ts"]);
  });

  // admits: algorithmic: templated binding names must not invent resources for a made-up mode
  test("it adds reachability only, never bindings", () => {
    const source = switched(`return { worker: { name: "a", workersDev: false, previewUrls: false, triggers: mode ? [{ type: "queue", name: \`q-\${mode}\` }] : [], domains: mode ? ["a.example.com"] : [] } };`);
    const infra = [...loadV1Workspace(repo({ "apps/a/cloudflare.config.ts": source })).infraByService.values()][0]!;
    expect([...infra.queueConsumers]).toEqual([]);
    expect(infra.exposure.exposure).toBe("public");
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
