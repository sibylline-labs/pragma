import { describe, expect, test } from "bun:test";
import { assembleV1Graph } from "../src/core/graph/assemble";
import { parseV1Sources } from "../src/core/parse/index";
import { verifyV1 } from "../src/core/verify/index";

/** Each file belongs to the service named by its directory under `apps/`. */
function read(files: Record<string, string>) {
  const ws = parseV1Sources(
    Object.entries(files).map(([path, source]) => ({
      path, source, service: path.split("/")[1]!, lang: path.endsWith(".py") ? ("py" as const) : ("ts" as const),
    })),
  );
  const assembled = assembleV1Graph(ws);
  const { findings } = verifyV1(ws, assembled);
  return { ws, graph: assembled.graph, findings, slugs: ws.parseFindings.map((f) => f.slug) };
}

const OBJECTS = `
export const Hold = defineObject({
  id: "srn:obj:pay/hold@1",
  states: { raw: { kind: "entry" }, reserved: { kind: "minted", owner: "srn:svc:pay" } },
});
export const Reply = defineEnvelope({ id: "srn:wire:pay/reply@1" });
export const Other = defineEnvelope({ id: "srn:wire:pay/other@1" });
`;
const IMPORT = `import { Hold, Reply, Other } from "./objects";\n`;
const pay = (source: string, more: Record<string, string> = {}) =>
  read({ "apps/pay/objects.ts": OBJECTS, "apps/pay/main.ts": IMPORT + source, ...more });

const RAW = "srn:obj:pay/hold#raw@1";
const RESERVED = "srn:obj:pay/hold#reserved@1";
const REPLY = "srn:wire:pay/reply@1";

describe("curried bffClient<Env>()(spec)", () => {
  // admits: algorithmic: the spec sits in the second argument list and the envelope in the first call's type argument
  test.each([
    ["descriptor", "typeof Reply"],
    ["SRN literal", `"${REPLY}"`],
  ])("reads the spec and the %s envelope", (_n, env) => {
    const { ws, graph } = pay(`export const c = bffClient<${env}>()({ to: "srn:door:bank/rpc", in: ["${RAW}"] });`);
    expect(ws.clients).toEqual([
      expect.objectContaining({ to: "srn:door:bank/rpc", symbol: "c", in: [RAW], envelope: REPLY }),
    ]);
    expect(graph.edges.map((e) => e.id)).toContain("calls:srn:svc:pay->srn:door:bank/rpc");
  });

  // admits: algorithmic: the first type argument of the uncurried form is the target, never an envelope
  test("the direct form takes no envelope from its type arguments", () => {
    const { ws } = pay(`export const c = bffClient<typeof Reply>({ to: "srn:door:bank/rpc" });`);
    expect(ws.clients.map((c) => c.envelope)).toEqual([undefined]);
  });

  // admits: algorithmic: the governed range must end at the second call's closing bracket, not before or after it
  test("transport inside the spec is governed and transport after it is not", () => {
    const spec = `{ to: "srn:door:bank/rpc", send: () => env.BANK.fetch("/a") }`;
    expect(pay(`export const c = bffClient<typeof Reply>()(${spec});`).slugs).toEqual([]);
    expect(pay(`export const c = bffClient<typeof Reply>()(${spec});\nenv.BANK.fetch("/b");`).slugs).toEqual(["boundary-raw-transport"]);
  });

  // admits: algorithmic: the phantom envelope is compared with what the methods return
  test("a method returning another envelope is a mismatch", () => {
    const { slugs } = pay(`
type Wrong = EnvelopeOf<typeof Other, void>;
export const c = bffClient<typeof Reply>()({ to: "srn:door:bank/rpc", calls: (send) => ({ go: (): Promise<Wrong> => send() }) });`);
    expect(slugs).toEqual(["contract-envelope-mismatch"]);
  });
});

describe("descriptor expressions", () => {
  // admits: algorithmic: the parser recomputes the SRN each expression formats at runtime
  test("a door reads the same from expressions as from literals", () => {
    const { ws } = pay(`export const d = defineDoor({
      door: doorSrn("pay", "tick"), exposure: "cron", via: "cron", from: cronResSrn("tick"),
      accepts: [Hold.srn("reserved"), OPAQUE_HTTP_RAW_SRN], returns: [Hold.id], envelope: Reply.id,
      mints: [Hold.srn("raw")],
    });`);
    expect(ws.doors).toEqual([
      expect.objectContaining({
        door: "srn:door:pay/tick", from: "srn:res:cloudflare/cron/tick", accepts: [RESERVED, "srn:obj:http/raw@1"],
        returns: ["srn:obj:pay/hold@1"], envelope: REPLY, mints: [{ to: RAW }],
      }),
    ]);
  });

  // admits: algorithmic: a namespace adds a segment before the descriptor name
  test("a namespace import resolves the same descriptor", () => {
    const { ws } = read({
      "apps/pay/objects.ts": OBJECTS,
      "apps/pay/main.ts": `import * as o from "./objects";\nexport const d = HeraV1.defineDoor({ door: "rpc", accepts: [o.Hold.srn("raw")], returns: [o.Hold.id], envelope: o.Reply.id });`,
    });
    expect(ws.doors).toEqual([expect.objectContaining({ accepts: [RAW], returns: ["srn:obj:pay/hold@1"], envelope: REPLY })]);
  });

  // admits: algorithmic: transitions, clients and anchors read SRNs through separate fields
  test("transitions, clients and anchors read them too", () => {
    const { ws } = pay(`
export const t = defineTransition({ name: "t", from: [Hold.srn("raw")], to: Hold.srn("reserved"), anchor: { allOf: [secretSrn("pay", "KEY")] } });
export const c = queueClient({ to: queueResSrn("events"), in: [Hold.srn("reserved")] });`);
    expect(ws.transitions).toEqual([
      expect.objectContaining({ from: [RAW], to: RESERVED, anchor: { allOf: [{ srn: "srn:secret:pay/KEY" }] } }),
    ]);
    expect(ws.clients).toEqual([expect.objectContaining({ to: "srn:res:cloudflare/queue/events", in: [RESERVED] })]);
  });

  // admits: algorithmic: declarations and derivations read SRNs through their own fields
  test("declared ids and derived_from read them too", () => {
    const { ws } = pay(`
export const Cap = defineObject({ id: objSrn("pay", "cap"), states: { raw: { kind: "entry" } }, derived_from: [configSrn("pay", "LIMIT"), Hold.id] });
export const Ack = defineEnvelope({ id: wireSrn("pay", "ack", "1") });
export const d = defineDoor({ door: "rpc", accepts: [Cap.srn("raw")], envelope: Ack.id });`);
    expect(ws.objects.find((o) => o.symbol === "Cap")).toMatchObject({ id: "srn:obj:pay/cap", derived_from: ["srn:config:pay/LIMIT", "srn:obj:pay/hold@1"] });
    expect(ws.doors).toEqual([expect.objectContaining({ accepts: ["srn:obj:pay/cap#raw"], envelope: "srn:wire:pay/ack@1" })]);
  });

  // admits: algorithmic: a value that is not static, or formats to a malformed SRN, must not reach the graph
  test("non-literal and malformed arguments produce no SRN", () => {
    const { ws } = pay(`export const d = defineDoor({ door: "rpc", accepts: [Hold.srn(state), Hold.srn(""), objSrn("A B", "c"), svcSrn(name), Reply.id] });`);
    expect(ws.doors.map((d) => d.accepts)).toEqual([[]]);
  });
});

describe("StateOf and EnvelopeOf aliases", () => {
  const door = (types: string) =>
    pay(`import type { HoldState, ReplyOf } from "./types";\nexport const d = defineDoor({ door: "rpc", accepts: [], calls: { go: (h: HoldState): Promise<ReplyOf<HoldState>> => run(h) } });`, {
      "apps/pay/types.ts": `import { Hold, Reply } from "./objects";\n${types}`,
    });

  // admits: integration: descriptor, alias and boundary sit in three files, and none carries a tag
  test.each([
    ["plain", `export type HoldState = StateOf<typeof Hold, "reserved">;`],
    ["payload, no semicolons", `export type HoldState = StateOf<typeof Hold, "reserved", { readonly id: string }>\n`],
    ["namespaced", `export type HoldState = HeraV1.StateOf<typeof Hold, "reserved">;`],
  ])("resolve without a tag: %s", (_n, state) => {
    const { ws, slugs } = door(`${state}\nexport type ReplyOf<T> = EnvelopeOf<typeof Reply, T>;`);
    expect(slugs).toEqual([]);
    expect(ws.doors).toEqual([expect.objectContaining({ accepts: [RESERVED], returns: [RESERVED], envelope: REPLY })]);
  });

  // admits: algorithmic: only a whole alias names one state, so a union or an unknown descriptor must stay unresolved
  test.each([
    ["union", `export type HoldState = StateOf<typeof Hold, "reserved"> | Raw;`],
    ["unknown descriptor", `export type HoldState = StateOf<typeof Missing, "reserved">;`],
    ["envelope descriptor", `export type HoldState = StateOf<typeof Reply, "reserved">;`],
  ])("stay unresolved: %s", (_n, state) => {
    const { slugs } = door(`${state}\nexport type ReplyOf<T> = EnvelopeOf<typeof Reply, T>;`);
    expect(new Set(slugs)).toEqual(new Set(["obj-type-unresolvable"]));
  });

  // admits: integration: a concrete envelope alias carries its payload, which its own file must resolve
  test("a concrete envelope alias exposes its payload", () => {
    const reply = (payload: string) =>
      pay(`import type { Out } from "./types";\nexport const d = defineDoor({ door: "rpc", accepts: [], calls: { go: (): Promise<Out> => run() } });`, {
        "apps/pay/types.ts": `import { Hold, Reply } from "./objects";\ntype Reserved = StateOf<typeof Hold, "reserved">;\nexport type Out = EnvelopeOf<typeof Reply, ${payload}>;`,
      });
    expect(reply("Reserved").ws.doors).toEqual([expect.objectContaining({ returns: [RESERVED], envelope: REPLY })]);
    expect(reply("any").slugs).toEqual(["boundary-type-missing"]);
  });

  // admits: algorithmic: TypeScript keeps types and values of one name apart, and so must the index
  test("an alias may share its descriptor's name", () => {
    const { ws, slugs } = read({
      "apps/pay/objects.ts": `export const Hold = defineObject({ id: "srn:obj:pay/hold@1", states: { reserved: { kind: "minted" } } });\nexport type Hold = StateOf<typeof Hold, "reserved">;`,
      "apps/pay/main.ts": `import { Hold } from "./objects";\nexport const d = defineDoor({ door: "rpc", accepts: [], returns: [Hold.id], calls: { go: (h: Hold): void => run(h) } });`,
    });
    expect(slugs).toEqual([]);
    expect(ws.doors).toEqual([expect.objectContaining({ accepts: [RESERVED], returns: ["srn:obj:pay/hold@1"] })]);
  });

  // admits: algorithmic: an authored tag carries qualifiers the alias cannot express
  test("an authored tag wins over the alias", () => {
    const { ws } = door(`/** @pragma:obj srn:obj:pay/hold#raw@1 (entry) */\nexport type HoldState = StateOf<typeof Hold, "reserved">;\nexport type ReplyOf<T> = EnvelopeOf<typeof Reply, T>;`);
    expect(ws.doors.map((d) => d.accepts)).toEqual([[RAW]]);
  });
});

describe("doorRouter(door, handlers)", () => {
  const DOORS = `export const rpc = defineDoor({ door: "rpc", exposure: "webhook", accepts: ["${RAW}"], envelope: "${REPLY}" });`;
  const router = (handlers: string, imported = `import { rpc } from "./doors";`) =>
    pay(`${imported}\ntype Reserved = StateOf<typeof Hold, "reserved">;\ntype Wrong = EnvelopeOf<typeof Other, void>;\nexport const app = doorRouter(rpc, ${handlers});`, {
      "apps/pay/doors.ts": DOORS,
      "apps/pay/barrel.ts": `export { rpc as entry } from "./doors";`,
    });

  // admits: integration: the door is declared in one file and its handler types in another
  test.each([
    ["imported", `import { rpc } from "./doors";`],
    ["re-exported and renamed", `import { entry as rpc } from "./barrel";`],
  ])("merges handler types into the %s door once", (_n, imported) => {
    const { ws, graph, slugs } = router("{ go: (h: Reserved): void => run(h) }", imported);
    expect(slugs).toEqual([]);
    expect(ws.doors).toEqual([expect.objectContaining({ door: "srn:door:pay/rpc", accepts: [RAW, RESERVED], authoredExposure: "webhook" })]);
    expect(graph.nodes.find((n) => n.id === "srn:door:pay/rpc")).toMatchObject({ exposure: "webhook", envelope: REPLY });
  });

  // admits: algorithmic: a handler map, a lone handler and a door in the same file are separate argument shapes
  test("reports untyped handlers for imported and local doors", () => {
    expect(router("{ go: (h: any): void => run(h) }").slugs).toEqual(["boundary-type-missing"]);
    expect(router("(h: any): void => run(h)").slugs).toEqual(["boundary-type-missing"]);
    expect(pay(`const rpc = defineDoor({ door: "rpc", accepts: [] });\ndoorRouter(rpc, { go: (h: any): void => run(h) });`).slugs).toEqual(["boundary-type-missing"]);
  });

  // admits: integration: the door's envelope is in another file than the handler that disagrees with it
  test("reports a handler that returns another envelope", () => {
    expect(router("{ go: (h: Reserved): Promise<Wrong> => run(h) }").slugs).toEqual(["contract-envelope-mismatch"]);
  });

  // admits: algorithmic: the door may be written in place, where no constant names it
  test("checks handlers of a door declared in the call", () => {
    const { ws, slugs } = pay(`type Reserved = StateOf<typeof Hold, "reserved">;\ndoorRouter(defineDoor({ door: "rpc", accepts: [] }), { go: (h: Reserved, x: any): void => run(h) });`);
    expect(slugs).toEqual(["boundary-type-missing"]);
    expect(ws.doors).toEqual([expect.objectContaining({ door: "srn:door:pay/rpc", accepts: [RESERVED] })]);
  });

  // admits: algorithmic: one name for two doors in a file cannot be told apart, so neither may take the handlers
  test("warns when two doors in the file share the constant's name", () => {
    const { ws } = pay(`type Reserved = StateOf<typeof Hold, "reserved">;
function a() { const rpc = defineDoor({ door: "one", accepts: [] }); return doorRouter(rpc, { go: (h: Reserved): void => run(h) }); }
function b() { const rpc = defineDoor({ door: "two", accepts: [] }); return rpc; }`);
    expect(ws.doors.map((d) => d.accepts)).toEqual([[], []]);
    expect(ws.parseFindings).toEqual([expect.objectContaining({ slug: "obj-type-unresolvable", tier: "warn" })]);
  });

  // admits: algorithmic: a route table is typed by its schemas, so its unannotated handlers are not findings
  test("leaves a route table alone", () => {
    expect(router(`[Hera.publicRoute({ path: "/x", handler: (input) => run(input) })]`).slugs).toEqual([]);
  });

  // admits: algorithmic: another function of the same name takes arguments that never name a door
  test.each([
    ["a member", "const app = doorRouter(this.env, { go: (h: any): void => run(h) });"],
    ["a parameter", "const make = (door) => doorRouter(door, { go: (h: any): void => run(h) });"],
  ])("ignores a call whose first argument is %s", (_n, source) => {
    expect(pay(source).slugs).toEqual([]);
  });

  // admits: algorithmic: a door outside the workspace cannot be checked, which must be said rather than passed over
  test("warns when the door cannot be found", () => {
    const { ws } = pay(`import { rpc } from "elsewhere";\nexport const app = doorRouter(rpc, { go: (h: any): void => run(h) });`);
    expect(ws.parseFindings).toEqual([expect.objectContaining({ slug: "obj-type-unresolvable", tier: "warn" })]);
  });
});

describe("owner written as srn:svc:<slug>", () => {
  const mint = (service: string, declaration: string) =>
    read({
      "apps/pay/objects.ts": declaration,
      [`apps/${service}/mint.ts`]: `export const t = defineTransition({ name: "t", from: [], to: "${RESERVED}", anchor: "srn:secret:pay/KEY" });`,
    }).findings.filter((f) => f.slug === "mint-owner-violation").length;
  const tag = `/** @pragma:obj srn:obj:pay/hold#reserved@1 (minted: srn:svc:pay) */\nexport interface Reserved { id: string }`;

  // admits: integration: the parser and the owner gate must agree on one form of the name
  test.each([["defineObject", OBJECTS], ["tag", tag]])("is the same service as the bare slug: %s", (_n, declaration) => {
    expect(mint("pay", declaration)).toBe(0);
    expect(mint("shop", declaration)).toBe(1);
  });
});

describe("what cannot be read is an error", () => {
  // admits: boundary-io: a truncated source file yields no tokens in either language
  test.each([
    ["TypeScript", "apps/pay/cut.ts", "const a = `open;\nexport const d = defineDoor({ door: 'rpc', accepts: [] });"],
    ["Python", "apps/pay/cut.py", "a = '''open\ndef f(): pass\n"],
  ])("an unreadable %s file", (_n, path, source) => {
    expect(read({ [path]: source }).findings).toEqual([
      expect.objectContaining({ gate: "G-Boundary", slug: "source-unreadable", tier: "error", file: path }),
    ]);
  });

  // admits: algorithmic: the recursion limit sits between a readable and an unreadable depth
  test("a type nested past the recursion limit", () => {
    const nested = (depth: number, inner: string) => "Readonly<".repeat(depth) + inner + ">".repeat(depth);
    const slugs = (type: string) =>
      pay(`type Reserved = StateOf<typeof Hold, "reserved">;\nexport const d = defineDoor({ door: "rpc", accepts: [], calls: { go: (h: ${type}): ${type} => h } });`).slugs;
    expect(slugs(nested(12, "Reserved"))).toEqual([]);
    expect(slugs(nested(14, "Reserved"))).toEqual(["boundary-type-missing", "boundary-type-missing"]);
  });
});
