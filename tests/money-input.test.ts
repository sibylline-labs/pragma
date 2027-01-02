import { describe, expect, test } from "bun:test";
import { verifyVirtualRepo } from "../src/core/browser";

const ROOT = `import { FinancialWorker, FinancePropertyPack } from "@sibylline-labs/pragma/finance";
export const T = defineTenant("T", { keyPattern: "org:<ulid>", jurisdiction: "us", wrapper: "usNamespace" });
export default defineEstate({ name: "e", packs: [FinancePropertyPack] });`;
const DOORS = `
  pay: defineDoor({ door: "srn:door:till/pay", money: true, accepts: ["srn:obj:m/mandate#verified"], mandateScope: { family: "spend", predicates: ["cap"] } }),
  show: defineDoor({ door: "srn:door:till/show", accepts: [] }),`;
const HEAD = `import { Schema } from "effect";\nimport { HeraSchema } from "@sibylline-labs/hera/schema";\nimport { Hera } from "@sibylline-labs/hera";\nimport { WorkerEntrypoint, DurableObject } from "cloudflare:workers";\n`;

function slugs(decls: string, input: string, opts: { method?: string; base?: string; files?: Record<string, string> } = {}) {
  const { method = "pay", base = "WorkerEntrypoint", files = {} } = opts;
  const res = verifyVirtualRepo({
    "pragma.ts": ROOT,
    "apps/till/pragma.ts": `export default defineService("till", { archetype: FinancialWorker, tenant: T, doors: {${DOORS}} });`,
    "apps/till/src/index.ts": `${HEAD}${decls}\nexport class Till extends ${base} { ${method}(input, meta) { return Hera.rpcMethod${input}(input, meta); } }`,
    ...files,
  });
  return res.findings.map((f) => `${f.tier} ${f.slug}`);
}
const OPEN = ["error finance-money-input-open"];
const named = `("pay", { service: "till", input: Pay, handler })`;

describe("a money door's input is closed", () => {
  // admits: algorithmic: an open struct drops a field such as a yield rate without an error, and it is usually reached through a const, an import or a wrapper
  test.each<[string, string, string, string[], Parameters<typeof slugs>[2]?]>([
    ["inline", "", `("pay", { input: Schema.Struct({ id: Schema.String }), handler })`, OPEN],
    ["a const", "const Pay = Schema.Struct({ id: Schema.String });", named, OPEN],
    ["the one-argument form", "const Pay = Schema.Struct({});", `({ name: "pay", input: Pay, handler })`, OPEN],
    ["a refined struct", "const Pay = Schema.Struct({}).check(ok);", named, OPEN],
    ["a wrapper arrow", "const wrap = <S extends Schema.Top>(request: S) => Schema.Struct({ request });\nconst Pay = wrap(Inner);", named, OPEN],
    ["a wrapper function", "function wrap(request) { return Schema.Struct({ request }); }\nconst Pay = wrap(Inner);", named, OPEN],
    ["a union member", "const Pay = Schema.Union([HeraSchema.closedStruct({}), Schema.Struct({})]);", named, OPEN],
    ["an import", `import { Pay } from "./contract";`, named, OPEN, { files: { "apps/till/src/contract.ts": "export const Pay = Schema.Struct({});" } }],
    ["a workspace package", `import { Pay } from "@acme/contracts";`, named, OPEN, { files: { "packages/contracts/src/pay.ts": "export const Pay = Schema.Struct({});" } }],
    ["a closed struct", "const Pay = HeraSchema.closedStruct({ id: Schema.String, inner: Schema.Struct({}) });", named, []],
    ["a closed wrapper", "const wrap = (request) => HeraSchema.closedStruct({ request });\nconst Pay = wrap(Schema.Struct({}));", named, []],
    ["a namespace library builder the repository also declares", `import * as S from "effect/Schema";\nconst Pay = S.Struct({});`, named, OPEN, { files: { "packages/x/src/x.ts": "export const Struct = 1;" } }],
    ["a schema it cannot follow", `import { Pay } from "elsewhere";`, named, []],
    ["a door that moves no money", "const Show = Schema.Struct({});", `("show", { input: Show, handler })`, [], { method: "show" }],
    ["the Durable Object behind the door", "const Pay = Schema.Struct({});", named, [], { base: "DurableObject" }],
  ])("%s", (_, decls, input, want, opts = {}) => {
    expect(slugs(decls, input, opts)).toEqual(want);
  });
});
