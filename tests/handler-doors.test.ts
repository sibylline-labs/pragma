import { describe, expect, test } from "bun:test";
import { verifyVirtualRepo } from "../src/core/browser";

const ROOT = `
export const Declared = defineArchetype("Declared", { summary: "Every method has a door.", graph: { handlerMethods: "declared" }, overrides: { mode: "deny" } });
export const Plain = defineArchetype("Plain", { summary: "No method rule.", overrides: { mode: "deny" } });
`;
const PAY = `pay: defineDoor({ door: "srn:door:till/pay", accepts: [] }),`;
const CF = `import { WorkerEntrypoint, DurableObject, RpcTarget } from "cloudflare:workers";\n`;

interface Case { readonly doors?: string; readonly archetype?: string; readonly owns?: string; readonly files?: Record<string, string> }

function lint(source: string, { doors = PAY, archetype = "Declared", owns = "", files = {} }: Case = {}) {
  const res = verifyVirtualRepo({
    "pragma.ts": ROOT,
    "apps/till/pragma.ts": `export default defineService("till", { archetype: ${archetype}, ${owns} doors: { ${doors} } });`,
    "apps/till/src/index.ts": source,
    ...files,
  });
  return res.findings.map((f) => `${f.tier} ${f.slug} ${f.symbol}`);
}
const undeclared = (...symbols: string[]) => symbols.map((s) => `error arch-method-undeclared ${s}`);

describe("a public method of a handler class needs a door", () => {
  // admits: algorithmic: a method added to a finance entrypoint left the finding set unchanged, whatever shape the class was written in
  test.each<[string, string, string[], Case?]>([
    ["a direct base", `${CF}export class Till extends WorkerEntrypoint<Env> { pay() {} refund() {} }`, ["Till.refund"]],
    ["an aliased import", `import { WorkerEntrypoint as W } from "cloudflare:workers";\nexport class Till extends W { refund() {} }`, ["Till.refund"]],
    ["a namespace import", `import * as cf from "cloudflare:workers";\nexport class Till extends cf.WorkerEntrypoint { refund() {} }`, ["Till.refund"]],
    ["an export list", `${CF}class Till extends WorkerEntrypoint { refund() {} }\nexport { Till as Shop };`, ["Till.refund"]],
    ["an anonymous default export", `${CF}export default class extends WorkerEntrypoint { refund() {} }`, ["default.refund"]],
    ["a default export by name", `${CF}class Till extends WorkerEntrypoint { refund() {} }\nexport default Till;`, ["Till.refund"]],
    ["a class expression", `${CF}export const Till = class extends WorkerEntrypoint { refund() {} };`, ["Till.refund"]],
    ["a configured Durable Object", `import { TenantDurableObject } from "@sibylline-labs/hera";\nexport class Book extends TenantDurableObject.configure<Env>({ service: "till", migrations: [] }) { refund() {} }`, ["Book.refund"]],
    ["a configured base held in a const", `import { KeyedDurableObject } from "@sibylline-labs/hera";\nconst Base = KeyedDurableObject.configure<Env>()({ service: "till" });\nexport class Book extends Base { refund() {} }`, ["Book.refund"]],
    ["another library's configured base", `import { Registry } from "lib";\nexport class Book extends Registry.configure({}) { refund() {} }`, ["Book.refund"]],
    ["a mixin", `${CF}export class Till extends traced(WorkerEntrypoint) { refund() {} }`, ["Till.refund"]],
    ["an abstract base in the same file", `${CF}abstract class Base extends WorkerEntrypoint { refund() {} }\nexport class Till extends Base { pay() {} }`, ["Till.refund"]],
    ["a base in another file", `import { Base } from "./base.js";\nexport class Till extends Base { pay() {} }`, ["Till.refund"], { files: { "apps/till/src/base.ts": `${CF}export abstract class Base extends WorkerEntrypoint { refund() {} }` } }],
    ["a base behind a workspace package", `import { Base } from "@acme/rpc";\nexport class Till extends Base { pay() {} }`, ["Till.refund"], { files: { "packages/rpc/src/base.ts": `${CF}export abstract class Base extends WorkerEntrypoint { refund() {} }` } }],
    ["an RpcTarget that is returned and not exported", `${CF}class Session extends RpcTarget { refund() {} fetch() {} }`, ["Session.refund", "Session.fetch"]],
    ["TypeScript private and protected, erased at run time", `${CF}export class Till extends WorkerEntrypoint { private refund() {} protected async audit() {} }`, ["Till.refund", "Till.audit"]],
    ["getters and accessors", `${CF}export class Till extends WorkerEntrypoint { get total() { return 1 } set total(v) {} accessor open = 1; }`, ["Till.total", "Till.open"]],
    ["quoted, computed, generator and modifier-named members", `${CF}export class Till extends WorkerEntrypoint { "refund"() {} ["audit"]() {} [NAME]() {} *all() {} get() {} static() {} }`, ["Till.refund", "Till.audit", "Till.[NAME]", "Till.all", "Till.get", "Till.static"]],
    ["overloads, once", `${CF}export class Till extends WorkerEntrypoint {\n  refund(a: string): Promise<Record<string, { b: number }>>;\n  refund(a: number): Promise<void>\n  refund(a: unknown): { b: number } { return { b: 1 }; }\n  audit() {}\n}`, ["Till.refund", "Till.audit"]],
    ["a decorated method after a field", `${CF}export class Till extends WorkerEntrypoint { limit: number = 3\n  @traced("x") refund() {} }`, ["Till.refund"]],
  ])("reports %s", (_, source, symbols, opts = {}) => {
    expect(lint(source, opts).sort()).toEqual(undeclared(...symbols).sort());
  });

  // admits: algorithmic: a member Workers RPC never serves must stay silent, or the gate blocks correct private code
  test.each<[string, string, Case?]>([
    ["#private, static, arrow field, constructor, symbol and reserved handlers", `${CF}export class Till extends WorkerEntrypoint {\n  #refund() {}\n  static make() {}\n  static { boot(); }\n  later = async () => { go(); };\n  constructor(a, b) { super(a, b); }\n  [Symbol.dispose]() {}\n  fetch() {}\n  pay() { class Inner { refund() {} } return new Inner(); }\n}`],
    ["an override of a base outside the repository", `import { TenantDurableObject } from "@sibylline-labs/hera";\nexport class Book extends TenantDurableObject.configure({}) { protected override onDomainAlarm() {} }`],
    ["a class that is not served", `export class Helper extends Map { refund() {} }\nexport class Alone { refund() {} }`],
    ["an entrypoint nothing exports", `${CF}class Till extends WorkerEntrypoint { refund() {} }`],
    ["an exported abstract base", `${CF}export abstract class Base extends WorkerEntrypoint { refund() {} }`],
    ["a Durable Object the service owns", `${CF}export class Book extends DurableObject { refund() {} }`, { owns: `owns: { durableObjects: [defineDurableObject({ binding: "BOOK", className: "Book", jurisdiction: "us" })] },` }],
    ["a service whose archetype does not ask", `${CF}export class Till extends WorkerEntrypoint { refund() {} }`, { archetype: "Plain" }],
  ])("says nothing about %s", (_, source, opts = {}) => {
    expect(lint(source, opts)).toEqual([]);
  });
});

describe("what a door covers", () => {
  const TILL = `${CF}export class Till extends WorkerEntrypoint { pay() {} writeKey() {} }`;
  const door = (fields: string) => `d: defineDoor({ door: "srn:door:till/d", accepts: [], ${fields} }),`;

  // admits: algorithmic: consumers use one door per method and one per class, and each grain must decide coverage on its own terms
  test.each<[string, string, string[], Case]>([
    ["a door's key or SRN names one method", TILL, [], { doors: `${PAY} k: defineDoor({ door: "srn:door:till/write-key", accepts: [] }),` }],
    ["a public door names no RPC method", TILL, undeclared("Till.pay", "Till.writeKey"), { doors: `pay: defineDoor({ door: "srn:door:till/pay", exposure: "public", accepts: [] }),` }],
    ["methods covers what it lists", TILL, undeclared("Till.writeKey"), { doors: door(`entrypoint: "Till", methods: ["pay"]`) }],
    ["methods is held to even where the archetype does not ask", TILL, undeclared("Till.writeKey"), { archetype: "Plain", doors: door(`entrypoint: "Till", methods: ["pay"]`) }],
    ["a listed method the class lacks is stale", TILL, ["error arch-declaration-stale d"], { doors: door(`entrypoint: "Till", methods: ["pay", "writeKey", "gone"]`) }],
    ["a door for the whole class is a warning, since a new method would pass", TILL, ["warn arch-method-undeclared Till"], { doors: door(`entrypoint: "Till"`) }],
    ["a door for another class covers nothing here", TILL, undeclared("Till.pay", "Till.writeKey"), { doors: door(`entrypoint: "Other", methods: ["pay"]`) }],
    ["the entrypoint is the exported name", `${CF}class Local extends WorkerEntrypoint { pay() {} }\nexport { Local as Till };`, [], { doors: door(`entrypoint: "Till", methods: ["pay"]`) }],
    ["a name two entrypoints share needs an entrypoint", `${CF}export class A extends WorkerEntrypoint { pay() {} }\nexport class B extends WorkerEntrypoint { pay() {} }`, undeclared("A.pay", "B.pay"), {}],
  ])("%s", (_, source, want, opts = {}) => {
    expect(lint(source, opts)).toEqual(want);
  });
});
