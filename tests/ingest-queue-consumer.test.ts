import { describe, expect, test } from "bun:test";
import { verifyVirtualRepo } from "../src/core/browser";
import { archWith } from "./support/arch-estate";

const WEBHOOK = "srn:door:olympus-ingest-logfire/webhook";
const DRAIN = "srn:door:olympus-ingest-logfire/drain";
const INGEST = "apps/ingest-logfire/pragma.ts";
const DOORS: [string, string] = [
  'accepts: ["srn:obj:logfire/alert#raw"] }) },',
  `accepts: ["srn:obj:logfire/alert#raw"] }), drain: defineDoor({ door: "${DRAIN}", exposure: "queue", accepts: ["srn:obj:logfire/alert#stored"] }) },`,
];
const clients = (from: string): [string, string] => [
  'via: "queue:push" }) },',
  `via: "queue:push" }), notify: defineClient({ to: "srn:door:olympus-accounts/rpc", via: "binding"${from ? `, from: "${from}"` : ""} }) },`,
];

const lint = (from: string, source?: string) =>
  verifyVirtualRepo(
    archWith({
      [INGEST]: [DOORS, clients(from)],
      ...(source === undefined ? {} : { "apps/ingest-logfire/src/index.ts": source }),
    }),
  ).errors.filter((f) => f.slug === "arch-ingest-must-queue");

const worker = (handlers: string, extra = "") =>
  `import service from "../pragma.ts";\n${extra}\nexport const w = Hera.createWorker<Env>()(service, ${handlers}, { clients: factories });\n`;
const webhook = (handler: string) => worker(`{ webhook: ${handler}, drain: ({ clients }) => clients.notify.send() }`);

describe("arch-ingest-must-queue and queue-consumer doors", () => {
  // admits: algorithmic: only a queue door of the same service may carry a synchronous call
  test.each([
    ["a queue door", DRAIN, 0],
    ["no door", "", 1],
    ["an ingest door", WEBHOOK, 1],
    ["a door that does not exist", "srn:door:olympus-ingest-logfire/nope", 1],
  ] as const)("a client made from %s", (_name, from, count) => {
    expect(lint(from)).toHaveLength(count);
  });

  // admits: algorithmic: source that keeps other handlers off the client must stay clean
  test.each([
    ["another client from the destructured bag", webhook("({ clients }) => clients.events.send()")],
    ["only the environment", webhook("async ({ env }: Ctx): Promise<void> => env.X")],
    ["other context members", webhook('(ctx) => [ctx.env, ctx.tenantDo("a"), ctx.clients?.["events"]]')],
    ["a renamed bag", webhook("({ clients: bag }) => bag.events.send()")],
    ["no parameter", webhook("() => 1")],
    ["a method and a function expression", worker("{ webhook(ctx) { return ctx.env; }, drain: pull, api: { a: function ({ env }) { return env; } } }")],
  ] as const)("accepts %s", (_name, source) => {
    expect(lint(DRAIN, source)).toEqual([]);
  });

  // admits: algorithmic: each shape is a way an ingest handler reaches the client, or hides whether it does
  test.each([
    ["a direct read", webhook("({ clients }) => clients.notify.send()")],
    ["a context read", webhook("(ctx) => ctx.clients.notify.send()")],
    ["an indexed read", webhook('({ clients }) => clients["notify"]')],
    ["a destructured client", webhook("({ clients: { notify } }) => notify.send()")],
    ["a bag passed on", webhook("({ clients }) => helper(clients)")],
    ["a context passed on", webhook("(ctx) => helper(ctx)")],
    ["a rest element", webhook("({ ...rest }) => helper(rest)")],
    ["a computed read", webhook("({ clients }) => clients[name]")],
    ["a read inside a template", webhook("({ clients }) => `${clients.notify.send()}`")],
    ["a handler reference", webhook("onWebhook")],
    ["a wrapped handler", webhook('Effect.fn("x")(function* ({ env }) {})')],
    ["a method map", worker("{ webhook: { a: ({ clients }) => clients.notify.send() } }")],
    ["a spread handler map", worker("{ ...shared }")],
    ["a handler map held elsewhere", worker("handlers")],
    ["a second createWorker", `${webhook("() => 1")}Hera.createWorker<Env>()(service, stubs, {});\n`],
    ["an aliased createWorker", `import { createWorker as make } from "@sibylline-labs/hera";\nmake<Env>()(service, { webhook: ({ clients }) => clients.notify }, {});\n`],
  ] as const)("refuses %s", (_name, source) => {
    const found = lint(DRAIN, source);
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain("outside a queue door");
  });
});
