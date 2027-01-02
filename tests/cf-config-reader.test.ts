import { describe, expect, test } from "bun:test";
import { ConfigUnreadable, readCloudflareConfig } from "../src/core/parse/cf-config";
import { parseCloudflareConfigText } from "../src/core/parse/wrangler-doc";
import { logicalWranglerName } from "../src/core/parse/wrangler-facts";

const HEAD = `import { bindings, defineConfig } from "cf/config";\n`;
const read = (src: string) => readCloudflareConfig(src);

describe("cloudflare.config.ts import attributes", () => {
  // admits: algorithmic: a `with { type }` clause after the module string must not become a refused top-level statement
  test.each([
    ["with", `import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };`],
    ["with, no semicolon", `import * as entrypoint from "./src/index.ts" with { type: "cf-worker" }`],
    ["assert", `import * as entrypoint from "./src/index.ts" assert { type: "cf-worker" };`],
    ["named import", `import { handler } from "./src/index.ts" with { type: "cf-worker" };`],
  ])("%s clause is accepted", (_n, imp) => {
    const doc = read(`${imp}\n${HEAD}export default defineConfig({ worker: { name: "w", workersDev: true } });`)[0]!.doc;
    expect(doc.workers_dev).toBe(true);
  });

  // admits: algorithmic: skipping the clause must stop at its closing brace, not swallow the config that follows
  test("the declaration after the clause is still read", () => {
    const src = `import * as e from "./a.ts" with { type: "cf-worker" }\nconst on = true;\n${HEAD}export default defineConfig({ worker: { name: "w", workersDev: on } });`;
    expect(read(src)[0]!.doc.workers_dev).toBe(true);
  });
});

describe("conditions whose first operand is not static", () => {
  const cfg = (guard: string) =>
    `${HEAD}const value = process.env["X"] ?? "";\n` +
    `export default defineConfig(({ mode }) => {\n  if (${guard}) { throw new Error("unset"); }\n  return { worker: { name: "w", workersDev: true } };\n});`;

  // admits: algorithmic: a static false operand decides `&&` whatever an opaque first operand reads
  test("opaque && false is false, so the guarded branch is skipped", () => {
    expect(read(cfg(`value === "" && mode !== undefined && mode !== "test"`))[0]!.doc.workers_dev).toBe(true);
  });

  // admits: algorithmic: a static true operand decides `||` whatever an opaque first operand reads
  test("opaque || true is true, so a ternary on it is decided", () => {
    const src = `${HEAD}const v = process.env.X;\nexport default defineConfig({ worker: { name: "w", workersDev: v || true ? true : false } });`;
    expect(read(src)[0]!.doc.workers_dev).toBe(true);
  });

  // admits: algorithmic: negation keeps the three-valued answer, not just the two-valued one
  test("!(opaque && false) is true", () => {
    const src = `${HEAD}const v = process.env.X;\nexport default defineConfig({ worker: { name: "w", workersDev: !(v && false) ? true : false } });`;
    expect(read(src)[0]!.doc.workers_dev).toBe(true);
  });

  // admits: algorithmic: a condition that is genuinely unknown must still refuse, never be guessed
  test.each([
    ["opaque alone", `value === ""`],
    ["opaque && true", `value === "" && true`],
    ["opaque || false", `value === "" || false`],
  ])("%s still refuses", (_n, guard) => {
    expect(() => read(cfg(guard))).toThrow(ConfigUnreadable);
  });
});

describe("synthetic modes stay out of envKeys", () => {
  // admits: boundary-io: putting synthetic preview mode names into envKeys would strip -preview from real resource names
  test("preview and unnamed modes never enter envKeys", () => {
    const src =
      `${HEAD}export default defineConfig(({ mode, isPreview }) => ({` +
      ` worker: { name: "a", workersDev: false, previewUrls: isPreview ? true : false,` +
      ` triggers: mode === "staging" ? [{ type: "queue", name: "jobs-preview" }] : [] } }));`;
    const parsed = parseCloudflareConfigText("a", "apps/a/cloudflare.config.ts", src);
    expect(parsed.envKeys).toEqual(["staging"]);
    expect(logicalWranglerName("jobs-preview", parsed.envKeys)).toBe("jobs-preview");
  });
});
