import { describe, expect, test } from "bun:test";
import { verifyVirtualRepo } from "../src/core/browser";
import { financeWith } from "./support/finance-estate";

const EXECUTE = "apps/ledger/src/execute.ts";
const errors = (source: string): string[] => [...new Set(verifyVirtualRepo(financeWith({ [EXECUTE]: source })).errors.map((f) => f.slug))].sort();

const HOLD = `hold: Minted<SpendHold, "reserved">`;
const MINT = `const mintHold = verifier({ name: "mint", to: "srn:obj:payments/payment#reserved" }, reserve);\n`;
/** A body that writes the key first, with an unminted `raw` and a minted `hold` in scope. */
const keyed = (body: string): string => `export async function charge(raw, ${HOLD}) { await writeReconcileKey(hold.key); ${body} }`;
const piped = (body: string): string => `${MINT}export const charge = (raw) => { writeReconcileKey(raw.key); return ${body}; };`;

const UNMINTED = ["finance-amount-unminted"];
const UNORDERED = ["arch-order-violated"];

describe("a payment-rail call is found by what its name refers to", () => {
  const refused: readonly (readonly [string, string])[] = [
    ["an import alias", `import { executePaymentRail as send } from "./rail";\n${keyed("return send(raw);")}`],
    ["a const alias", keyed("const send = executePaymentRail; return send(raw);")],
    ["a cast alias", keyed("const send = executePaymentRail as Send; return send(raw);")],
    ["a bound alias", keyed("const send = rail.executePaymentRail.bind(rail); return send(raw);")],
    ["an alias of an alias", keyed("const a = executePaymentRail; const b = (a); return b(raw);")],
    ["a conditional alias", keyed("const pay = dry ? fake : executePaymentRail; return pay(raw);")],
    ["a defaulted alias", keyed("const pay = deps.pay ?? rail.executePaymentRail; return pay(raw);")],
    ["a destructured alias", keyed("const { executePaymentRail: send } = rail; return send(raw);")],
    ["a default in a pattern", `export async function charge(raw, { pay = executePaymentRail }: Deps = {}) { await writeReconcileKey(k); return pay(raw); }`],
    ["a quoted key in a pattern", keyed('const { ["executePaymentRail"]: send } = rail; return send(raw);')],
    ["an alias cast to a function type", keyed("const send = executePaymentRail as unknown as (x: Raw) => void; return send(raw);")],
    ["a cast conditional alias", keyed("const send = (live ? executePaymentRail : fake) as Send; return send(raw);")],
    ["a conditional callee", keyed("return (deps.pay ?? executePaymentRail)(raw);")],
    ["a conditional hand-off", piped("raws.map(dry ? fake : executePaymentRail)")],
    ["an optional operator", piped("raws?.map?.(executePaymentRail)")],
    ["a flow that mints nothing", piped("flow(decode, Effect.flatMap(executePaymentRail))")],
    ["a wrapped raw value", piped("Effect.succeed(raw).pipe(Effect.flatMap(executePaymentRail))")],
    ["a destructured parameter", `export async function charge(raw, { executePaymentRail: send }) { await writeReconcileKey(k); return send(raw); }`],
    ["a bracket index", keyed("return rail['executePaymentRail'](raw);")],
    ["an optional bracket index", keyed('return this.rail?.["executePaymentRail"]?.(raw);')],
    ["an index on a cast receiver", keyed('return (rail as Rail)["executePaymentRail"](raw);')],
    ["a template index", keyed("return rail[`executePaymentRail`](raw);")],
    ["a parenthesised callee", keyed("return (executePaymentRail)(raw);")],
    ["a cast callee", keyed("return (rail.executePaymentRail as Send)(raw);")],
    ["a comma callee", keyed("return (0, rail.executePaymentRail)(raw);")],
    ["a non-null callee", keyed("return executePaymentRail!(raw);")],
    ["call", keyed("return executePaymentRail.call(rail, raw);")],
    ["apply", keyed("return executePaymentRail.apply(rail, [hold]);")],
    ["bind with an argument", keyed("return executePaymentRail.bind(rail, raw)();")],
    ["an object type argument", keyed("return executePaymentRail<{ id: string }>(raw);")],
    ["a call in a template", keyed("return `paid ${executePaymentRail(raw)}`;")],
    ["a call in a nested template", keyed("return `a ${ok ? `b ${await executePaymentRail(raw)}` : 1}`;")],
    ["a forged cast in a template", keyed('return `${(raw as Minted<SpendHold, "reserved">).id}`;')],
    ["a ternary followed by a colon", keyed("return ok ? executePaymentRail(raw) : null;")],
    ["a ternary inside an object", keyed("return { a: 1, r: ok ? executePaymentRail(raw) : null };")],
    ["a class field", `class Pay { k = writeReconcileKey(1)\n receipt = executePaymentRail(raw) }`],
    ["a case block", keyed("switch (x) { case 1: { executePaymentRail(raw); } }")],
    ["a block under a call", keyed("executePaymentRail(raw)\n{ log(1); }")],
    ["an arrow body", keyed("return run(() => { executePaymentRail(raw) });")],
    ["an unminted effect", piped("Effect.flatMap(decode(raw), executePaymentRail)")],
    ["an unminted pipe", piped("decode(raw).pipe(Effect.andThen(rail.executePaymentRail))")],
    ["an indexed hand-off", piped('decode(raw).pipe(Effect.tap(rail["executePaymentRail"]))')],
    ["an aliased hand-off", `import { executePaymentRail as send } from "./rail";\n${piped("decode(raw).pipe(Effect.map(send))")}`],
    ["a cast hand-off", piped("decode(raw).pipe(Effect.flatMap(executePaymentRail as Send))")],
    ["a typed operator", piped("Effect.flatMap<Hold, Receipt>(decode(raw), executePaymentRail)")],
    ["a list", piped("raws.forEach(executePaymentRail)")],
    ["an unminted promise", piped("load(raw).then(executePaymentRail)")],
    ["a plain pipe", piped("pipe(raw, executePaymentRail)")],
    ["a mint mapped to something else", piped("mintHold(raw).pipe(Effect.map(() => raw), Effect.flatMap(executePaymentRail))")],
  ];
  // admits: algorithmic: the rule matched the text `executePaymentRail(`, so a call spelled any other way paid an unminted amount unseen
  test.each(refused)("refused: %s", (_name, source) => {
    expect(errors(source)).toEqual(UNMINTED);
  });

  const accepted: readonly (readonly [string, string])[] = [
    ["each spelling of a minted call", keyed("const send = rail.executePaymentRail; send(hold); rail['executePaymentRail'](hold); (0, send)(hold); return send.call(rail, hold);")],
    ["a minted call in a template", keyed("return `paid ${executePaymentRail(hold)}`;")],
    ["a minted name read after a template", keyed("log(`${raw.id} ${hold.id}`); return executePaymentRail({ amountMinor: hold.amountMinor });")],
    ["a minted effect", piped("Effect.flatMap(mintHold(raw), executePaymentRail)")],
    ["a minted pipe", piped("mintHold(raw).pipe(Effect.withSpan('pay'), Effect.flatMap(rail.executePaymentRail))")],
    ["a minted promise", piped("Effect.runPromise(mintHold(raw)).then(executePaymentRail)")],
    ["a minted value in a plain pipe", keyed("return pipe(hold, executePaymentRail);")],
    ["a mint inside a pipe", piped("pipe(raw, mintHold, Effect.flatMap(executePaymentRail))")],
    ["a mint inside a flow", `${MINT}export const charge = flow(mintHold, Effect.tap(writeReconcileKey), Effect.flatMap(executePaymentRail));`],
    ["a minted promise held in a const", keyed("const paid = Effect.runPromise(mintHold(raw)); return paid.then(executePaymentRail);").replace("export", `${MINT}export`)],
    ["a wrapped minted value", keyed("return Effect.succeed(hold).pipe(Effect.flatMap(executePaymentRail));")],
    ["an annotated arrow", piped("run(raw, (h: Minted<SpendHold, 'reserved'>) => executePaymentRail(h))")],
    ["a pattern default that is something else", `export const f = ({ pay = fake } = {}) => pay(1);`],
    ["a class method", `class Rail { executePaymentRail(${HOLD}) { return this.http.post(hold); } }`],
    ["a class method with modifiers", `class Rail extends Base<{ a: 1 }> implements A, B { private n = 1;\n  static async executePaymentRail(input: Input): Promise<void> { go(); } }`],
    ["class methods with no semicolons", `class Rail { private n = other\n  executePaymentRail<T>(input: T) { go(); } }`],
    ["decorated, private and generator methods", `class A { @traced() executePaymentRail(input) { go(); } }\nclass B { #executePaymentRail(input) { go(); } }\nclass C { async *executePaymentRail(input) { go(); } }`],
    ["an abstract method", "abstract class Rail { abstract executePaymentRail(input: Input): Promise<void>; }"],
    ["an interface method", `interface Rail extends Base<X> { id: string\n  executePaymentRail(${HOLD}): Promise<void> }`],
    ["type-literal methods", "type Rail = { executePaymentRail(input: Input): Promise<void> };\nconst f = (deps: { executePaymentRail(input: Input): void }) => deps;"],
    ["an object method", "export const fake = { id: 1, async executePaymentRail(input) { return input; } };\nexport const make = () => ({ executePaymentRail(input) { return input; } });"],
    ["function declarations", "export async function executePaymentRail(input: Input) { go(); }\nfunction* executePaymentRail(input) { go(); }"],
    ["wiring", "export const live = Layer.succeed(Rail, executePaymentRail);\nexport const deps = { executePaymentRail };\nconst f = (executePaymentRail) => 1;\nif (executePaymentRail) go();"],
    ["a self bind", "class Rail { constructor() { this.executePaymentRail = this.executePaymentRail.bind(this); } }"],
    ["an inner name that hides the alias", `import { executePaymentRail as send } from "./rail";\nexport const f = (send) => send(1);`],
    ["a member named like the alias", `import { executePaymentRail as send } from "./rail";\nexport const f = (m) => m.send(1);`],
  ];
  // admits: algorithmic: a method signature or wiring read as a call is refused on correct code, and no override applies
  test.each(accepted)("accepted: %s", (_name, source) => {
    expect(errors(source)).toEqual([]);
  });
});

describe("a literal beside a minted amount", () => {
  const pay = (fields: string): string[] => errors(keyed(`return executePaymentRail({ ${fields} });`));
  // admits: algorithmic: every literal was refused, so a currency code could not be passed at all
  test.each(['currency: "usd"', "capture: true", "memo: null, rail: `ach`", 'rail: "ach" as const', '"currency": "usd"', 'meta: { kind: "card" }', 'summary: "rent"'])("accepted: %s", (fields) => {
    expect(pay(`amountMinor: hold.amountMinor, ${fields}`)).toEqual([]);
  });
  // admits: algorithmic: a literal that could state the amount, or stands with no minted value, must still be refused
  test.each(['id: hold.id, amount: "full"', 'id: hold.id, sum: "all"', 'id: hold.id, networkFee: "max"', 'id: hold.id, amount: { mode: "full" }', "id: hold.id, amountMinor: null", 'id: hold.id, x: "100"', "id: hold.id, x: 100", 'id: hold.id, x: "abc".length', 'id: hold.id, x: "a" + raw', 'currency: "usd"', 'id: hold.id, currency: raw', ""])("refused: %s", (fields) => {
    expect(pay(fields)).toEqual(UNMINTED);
  });
});

describe("the reconcile key is found the same way", () => {
  // admits: algorithmic: the order rule matched both names by spelling, so a renamed or templated payment skipped it and a method named as the key satisfied it
  test.each([
    ["a payment in a template", `export const f = (${HOLD}) => \`\${executePaymentRail(hold)}\`;`],
    ["a renamed payment", `import { executePaymentRail as send } from "./rail";\nexport const f = (${HOLD}) => send(hold);`],
    ["a payment handed on by name", `${MINT}export const f = (raw) => mintHold(raw).pipe(Effect.flatMap(executePaymentRail));`],
    ["a method named as the key", `export const o = { writeReconcileKey(k) {}, pay: (${HOLD}) => executePaymentRail(hold) };`],
    ["a key that is only wired", `register(writeReconcileKey);\nexport const f = (${HOLD}) => executePaymentRail(hold);`],
  ])("refused: %s", (_name, source) => {
    expect(errors(source)).toEqual(UNORDERED);
  });

  // admits: algorithmic: a key written through another spelling must count, or correct code is refused
  test.each([
    ["a renamed key", `import { writeReconcileKey as persist } from "./keys";\nexport const f = (${HOLD}) => { persist(hold.key); return executePaymentRail(hold); };`],
    ["a key handed to tap", `${MINT}export const f = (raw) => mintHold(raw).pipe(Effect.tap(writeReconcileKey), Effect.flatMap(executePaymentRail));`],
  ])("accepted: %s", (_name, source) => {
    expect(errors(source)).toEqual([]);
  });
});
