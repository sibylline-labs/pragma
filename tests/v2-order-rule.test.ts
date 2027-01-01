import { describe, expect, test } from "bun:test";
import { verifyVirtualRepo } from "../src/core/browser";
import { financeWith } from "./support/finance-estate";

const EXECUTE = "apps/ledger/src/execute.ts";
const W = "writeReconcileKey(hold.key)";
const E = "executePaymentRail(hold)";
const charge = (body: string): string => `export async function charge(raw, hold: Minted<SpendHold, "reserved">) {\n${body}\n}\n`;
const errors = (body: string): string[] => [...new Set(verifyVirtualRepo(financeWith({ [EXECUTE]: charge(body) })).errors.map((f) => f.slug))].sort();

describe("the reconcile key must be certain to be written before the payment", () => {
  const refused: readonly (readonly [string, string])[] = [
    ["concurrent", `await Promise.all([${W}, ${E}]);`],
    ["concurrent effects", `yield* Effect.all([${W}, ${E}], { concurrency: 2 });`],
    ["an unbraced if", `if (raw) await ${W}; ${E};`],
    ["an unbraced if on its own line", `if (raw)\n  await ${W};\n${E};`],
    ["an unbraced else without semicolons", `if (raw) log()\nelse await ${W}\n${E}`],
    ["an unbraced loop", `for (const x of raw) await ${W}; ${E};`],
    ["an unbraced async loop", `for await (const x of raw) await ${W}; ${E};`],
    ["a transaction never run", `const save = db.transactSync((tx) => ${W}); ${E};`],
    ["an arrow never run", `const p = () => ${W}; ${E};`],
    ["an arrow never run, without semicolons", `const p = () => ${W}\n${E}`],
    ["a short circuit", `raw && (await ${W}); ${E};`],
    ["a default operand", `raw ?? await ${W}; ${E};`],
    ["one side of a ternary", `raw ? await ${W} : null; ${E};`],
    ["the other side of a ternary", `raw ? null : await ${W}; ${E};`],
    ["a payment in the other branch", `const r = raw ? ${E} : await ${W};`],
    ["an optional receiver", `await raw?.writeReconcileKey(hold.key); ${E};`],
    ["an optional call", `await writeReconcileKey?.(hold.key); ${E};`],
    ["another switch case", `switch (raw) { case 1: await ${W}; break; case 2: ${E}; }`],
    ["a hand-off never run", `const save = Effect.flatMap(writeReconcileKey); ${E};`],
    ["a hand-off beside an unrelated await", `const s = [await load(), Effect.flatMap(writeReconcileKey)]; ${E};`],
    ["a list that may be empty", `raw.forEach((x) => ${W}); ${E};`],
    ["a mapped list", `await Promise.all(raw.map(writeReconcileKey)); ${E};`],
    ["a failure handler", `await load().catch(() => ${W}); ${E};`],
    ["a rejection handler", `await load().then(ok, () => ${W}); ${E};`],
    ["a swallowed failure", `await ${W}.catch(noop); ${E};`],
    ["a skipped step, then recovery", `await load().then(() => ${W}).catch(noop); ${E};`],
    ["a race", `await Promise.race([${W}, timeout()]); ${E};`],
    ["a conditional effect", `yield* Effect.when(${W}, () => raw); ${E};`],
    ["a forked effect", `yield* Effect.fork(${W}); ${E};`],
    ["a conditional step in a pipe", `yield* pipe(raw, Effect.when(Effect.tap(writeReconcileKey), ok), Effect.flatMap(() => ${E}));`],
    ["a parameter default", `const f = async (k = ${W}) => 0; ${E};`],
    ["a destructuring default", `const [a = await ${W}] = raw; ${E};`],
  ];
  // admits: algorithmic: each row is a way textual order differs from run order, and the order rule read text
  test.each(refused)("refused: %s", (_name, body) => {
    expect(errors(body)).toEqual(["arch-order-violated"]);
  });

  const accepted: readonly (readonly [string, string])[] = [
    ["a plain await", `await ${W};\nreturn ${E};`],
    ["no semicolons", `const a = raw ?? other\nawait ${W}\nreturn ${E}`],
    ["an optional read first", `const t = raw?.x; await ${W}; ${E};`],
    ["a key in a condition", `if (await ${W}) { log(); } ${E};`],
    ["a key handed to an awaited call", `const r = await save(await ${W}); ${E};`],
    ["both in one branch", `if (raw) { await ${W}; ${E}; }`],
    ["a pipe", `return pipe(load(), Effect.tap(writeReconcileKey), Effect.flatMap(() => ${E}));`],
    ["an arrow in a pipe", `yield* load().pipe(Effect.tap(() => ${W}), Effect.flatMap(() => ${E}));`],
    ["a key written in a transaction", `const p = yield* this.db.transactSync((tx) => ${W}); return ${E};`],
    ["a then chain", `return ${W}.then(() => ${E});`],
    ["an awaited then", `await load().then(() => ${W}); return ${E};`],
    ["an object before the key", `const o = { a: 1 }; await ${W}; ${E};`],
    ["a block before the key", `if (raw) { log(); }\nawait ${W};\n${E};`],
  ];
  // admits: algorithmic: correct order written in ordinary ways must not be refused
  test.each(accepted)("accepted: %s", (_name, body) => {
    expect(errors(body)).toEqual([]);
  });
});
