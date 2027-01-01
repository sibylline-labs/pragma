import { describe, expect, test } from "bun:test";
import { parseV2Workspace, verifyV2 } from "../src/core/index";

const ROOT = `export const Open = defineArchetype("Open", { summary: "No limits.", graph: {} });`;
const owns = (...classes: string[]) =>
  `owns: { durableObjects: [${classes.map((c) => `defineDurableObject({ binding: "${c}", className: "${c}", jurisdiction: "us" })`).join(", ")}] }`;
const svc = (body = "") => `export default defineService("a", { archetype: Open, ${body} });`;
const cf = (worker: string) => `
import { bindings, defineConfig, defineWorker, exports } from "cf/config";
export default defineConfig({ worker: defineWorker({ name: "a", ${worker} }) });`;

function lint(body: string, configFile: string, config: string): string[] {
  const ws = parseV2Workspace({ "pragma.ts": ROOT, "apps/a/pragma.ts": svc(body), [`apps/a/${configFile}`]: config });
  return verifyV2(ws).findings.map((f) => `${f.slug}|${f.symbol}`).sort();
}

const BOUND = cf(`
  env: {
    BOOK: bindings.durableObject({ worker: "a", exportName: "Book" }),
    OTHER: bindings.durableObject({ worker: "b", exportName: "Foreign" }),
  },
  exports: { Book: exports.durableObject({ storage: "sqlite" }) },`);

describe("owned Durable Object reconciliation", () => {
  // admits: algorithmic: a Worker bound and exported its own class, pragma.ts omitted owns, and lint said nothing
  test("a bound own class that owns omits is reported, a foreign binding is not, and declaring it clears the finding", () => {
    expect(lint("", "cloudflare.config.ts", BOUND).filter((x) => x.startsWith("arch-declaration"))).toEqual(["arch-declaration-missing|Book"]);
    expect(lint(owns("Book"), "cloudflare.config.ts", BOUND).filter((x) => x.startsWith("arch-declaration"))).toEqual([]);
  });

  // admits: algorithmic: a class reached through ctx.exports has no binding, so a bindings-only comparison would call it stale
  test("an exported class with no binding is owned; a class neither bound nor exported is stale; a tombstone is not owned", () => {
    const config = cf(`exports: {
      Index: exports.durableObject({ storage: "sqlite" }),
      Old: { type: "durable-object", state: "deleted" },
    },`);
    expect(lint("", "cloudflare.config.ts", config)).toEqual(["arch-declaration-missing|Index"]);
    expect(lint(owns("Index", "Gone"), "cloudflare.config.ts", config)).toEqual(["arch-declaration-stale|Gone"]);
  });

  // admits: boundary-io: exports built at run time cannot be read, and must neither refuse the config nor call a declaration stale
  test("unreadable exports raise no finding of their own", () => {
    const config = cf(`exports: Object.fromEntries(NAMES.map((n) => [n, exports.durableObject({ storage: "sqlite" })])),`);
    expect(lint(owns("Index"), "cloudflare.config.ts", config)).toEqual([]);
  });

  // admits: boundary-io: wrangler states ownership in bindings, exports and migrations, per environment
  test("wrangler bindings, exports and migrations are read", () => {
    const config = JSON.stringify({
      name: "a",
      migrations: [{ tag: "v1", new_sqlite_classes: ["Migrated"] }],
      env: { prod: { durable_objects: { bindings: [{ name: "B", class_name: "Bound" }, { name: "S", class_name: "Self", script_name: "a-prod" }] }, exports: { Exported: { type: "durable-object" } } } },
    });
    expect(lint("", "wrangler.json", config)).toEqual(["arch-declaration-missing|Bound", "arch-declaration-missing|Exported", "arch-declaration-missing|Self"]);
    expect(lint(owns("Bound", "Self", "Exported", "Migrated"), "wrangler.json", config)).toEqual([]);
  });

  // admits: algorithmic: a planned service, or one with no Worker config, has nothing to compare with
  test("planned services and services without a config are skipped", () => {
    const declarations = (out: string[]) => out.filter((x) => x.startsWith("arch-declaration"));
    expect(declarations(lint(`planned: "later", ${owns("Gone")}`, "cloudflare.config.ts", BOUND))).toEqual([]);
    expect(lint(owns("Gone"), "notes.md", "")).toEqual([]);
  });
});
