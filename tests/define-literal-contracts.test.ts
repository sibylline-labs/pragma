import { expect, test } from "bun:test";
import { defineClient, defineDoor, defineService } from "../src/core/browser";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <_T extends true>() => undefined;
type NotWidened<A, Wide> = Equal<Equal<A, Wide>, false>;

const archetype = { _tag: "PragmaArchetype", name: "worker", summary: "w" } as never;

// admits: widening a door or client contract field to string/boolean/number only fails `bun run typecheck`; no runtime rung sees types.
test("defineService keeps literal door contract fields", () => {
  const pay = defineDoor({
    door: "pay",
    accepts: ["srn:obj:billing/charge#proposed"],
    returns: ["srn:obj:billing/charge#settled"],
    exposure: "webhook",
    guards: ["billing:write"],
    money: true,
    mandateScope: { family: "payments", predicates: ["amount<=cap"] },
    queryObject: "srn:obj:billing/charge",
  });
  const svc = defineService("billing", { archetype, doors: { pay } });
  type Pay = NonNullable<(typeof svc)["doors"]>["pay"];
  assertType<Equal<Pay["exposure"], "webhook">>();
  assertType<Equal<Pay["guards"], readonly ["billing:write"]>>();
  assertType<Equal<Pay["money"], true>>();
  assertType<Equal<Pay["queryObject"], "srn:obj:billing/charge">>();
  assertType<Equal<Pay["mandateScope"], { readonly family: "payments"; readonly predicates: readonly ["amount<=cap"] }>>();
  assertType<NotWidened<Pay["exposure"], "public" | "webhook" | "binding" | "queue" | "cron" | undefined>>();
  assertType<NotWidened<Pay["money"], boolean | undefined>>();
  assertType<NotWidened<Pay["guards"], readonly string[] | undefined>>();
  expect(svc.doors?.pay.exposure).toBe("webhook");
});

test("defineService keeps literal client contract fields", () => {
  const charge = defineClient({
    to: "srn:svc:ledger",
    paymentRail: true,
    maxRetries: 3,
    amountFrom: "body.amount",
  });
  const svc = defineService("billing", { archetype, clients: { charge } });
  type Charge = NonNullable<(typeof svc)["clients"]>["charge"];
  assertType<Equal<Charge["to"], "srn:svc:ledger">>();
  assertType<Equal<Charge["paymentRail"], true>>();
  assertType<Equal<Charge["maxRetries"], 3>>();
  assertType<Equal<Charge["amountFrom"], "body.amount">>();
  assertType<NotWidened<Charge["to"], string>>();
  assertType<NotWidened<Charge["maxRetries"], number | undefined>>();
  expect(svc.clients?.charge.maxRetries).toBe(3);
});

test("inline door and client literals survive defineService", () => {
  const svc = defineService("inline", {
    archetype,
    doors: { d: { _tag: "PragmaDoor", door: "d", accepts: [], exposure: "cron", money: false } },
    clients: { c: { _tag: "PragmaClient", to: "srn:svc:x", maxRetries: 0 } },
  });
  assertType<Equal<NonNullable<(typeof svc)["doors"]>["d"]["exposure"], "cron">>();
  assertType<Equal<NonNullable<(typeof svc)["doors"]>["d"]["money"], false>>();
  assertType<Equal<NonNullable<(typeof svc)["clients"]>["c"]["maxRetries"], 0>>();
  expect(svc.clients?.c.to).toBe("srn:svc:x");
});
