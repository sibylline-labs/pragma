import { describe, expect, test } from "bun:test";
import { assembleV1Graph } from "../src/core/graph/assemble";
import { parseV1Sources } from "../src/core/parse/index";

const OBJECTS = `
export const Hold = defineObject({
  id: "srn:obj:pay/hold@1",
  states: { raw: { kind: "entry" }, reserved: { kind: "minted", owner: "srn:svc:pay" } },
});
export const Reply = defineEnvelope({ id: "srn:wire:pay/reply@1" });
`;
const HEAD = `import { Hold, Reply } from "./objects";\ntype Reserved = StateOf<typeof Hold, "reserved">;\n`;
const RESERVED = "srn:obj:pay/hold#reserved@1";

function pay(source: string, more: Record<string, string> = {}) {
  const files = { "apps/pay/objects.ts": OBJECTS, "apps/pay/main.ts": HEAD + source, ...more };
  const ws = parseV1Sources(Object.entries(files).map(([path, text]) => ({ path, source: text, service: "pay", lang: "ts" as const })));
  return { ws, findings: ws.parseFindings, slugs: ws.parseFindings.map((f) => f.slug) };
}

const DOOR = `defineDoor({ door: "rpc", accepts: [] })`;
const UNTYPED = "{ go: (h: any): void => run(h) }";
const TYPED = "{ go: (h: Reserved): void => run(h) }";

describe("a handler map passed by name", () => {
  const FORMS: [string, (map: string) => string][] = [
    ["defineDoor calls", (map) => `const handlers = ${map};\nexport const rpc = defineDoor({ door: "rpc", calls: handlers });`],
    ["defineDoor shorthand", (map) => `const calls = ${map};\nexport const rpc = defineDoor({ door: "rpc", calls });`],
    ["defineClient calls", (map) => `const handlers = ${map};\nexport const c = defineClient({ to: "srn:svc:bank", calls: handlers });`],
    ["doorRouter", (map) => `const rpc = ${DOOR};\nconst handlers = ${map};\ndoorRouter(rpc, handlers);`],
    ["an annotated map", (map) => `const rpc = ${DOOR};\nconst handlers: Handlers<A, B> = ${map};\ndoorRouter(rpc, handlers);`],
  ];

  // admits: boundary-io: each is a different source shape the parser has to read; no type or lint sees the target repo's text
  test.each(FORMS)("is checked like the inline form: %s", (_n, form) => {
    expect(pay(form(UNTYPED)).slugs).toEqual(["boundary-type-missing"]);
    const { ws, slugs } = pay(form(TYPED));
    expect(slugs).toEqual([]);
    expect([...ws.doors, ...ws.clients].flatMap((d) => ("accepts" in d ? d.accepts : d.in))).toEqual([RESERVED]);
  });

  // admits: integration: the map's types are imported where the map is declared, not where it is used
  test("resolves an imported map's types in the file that declares it", () => {
    const { ws, slugs } = pay(`import { handlers } from "./handlers";\nexport const rpc = defineDoor({ door: "rpc", calls: handlers });`, {
      "apps/pay/handlers.ts": `import { Hold } from "./objects";\ntype Mine = StateOf<typeof Hold, "reserved">;\nexport const handlers = { go: (h: Mine): void => run(h) };`,
    });
    expect(slugs).toEqual([]);
    expect(ws.doors.map((d) => d.accepts)).toEqual([[RESERVED]]);
  });

  // admits: boundary-io: a map from outside the scan cannot be checked, which must be said
  test.each([
    ["outside the workspace", `import { handlers } from "elsewhere";`],
    ["built from a namespace", `import * as handlers from "./objects";`],
  ])("warns when the map is %s", (_n, declare) => {
    const { findings } = pay(`${declare}\nexport const rpc = defineDoor({ door: "rpc", calls: handlers });`);
    expect(findings).toEqual([expect.objectContaining({ slug: "obj-type-unresolvable", tier: "warn" })]);
  });

  // admits: algorithmic: two blocks may each declare the name, and each call must read its own
  test("reads the constant of the block the call is in", () => {
    const factory = (n: string, map: string) => `function ${n}() {\n  const handlers = ${map};\n  return defineDoor({ door: "${n}", calls: handlers });\n}`;
    const { ws, slugs } = pay(`${factory("a", TYPED)}\n${factory("b", "{}")}`);
    expect(slugs).toEqual([]);
    expect(ws.doors.map((d) => d.accepts)).toEqual([[RESERVED], []]);
  });

  // admits: boundary-io: a handler listed by name inside the map is the same gap one level down
  test("checks a handler listed by name in the map", () => {
    expect(pay(`function go(h: any): void {}\nexport const rpc = defineDoor({ door: "rpc", calls: { go } });`).slugs).toEqual(["boundary-type-missing"]);
  });

  // admits: algorithmic: a parameter is not a constant anyone declared, so a generic factory stays quiet
  test("says nothing about a parameter", () => {
    expect(pay(`const make = (handlers) => defineDoor({ door: "rpc", calls: handlers });`).slugs).toEqual([]);
  });
});

describe("a door held in a constant", () => {
  // admits: boundary-io: the annotation sits between the name and the call in the source text
  test.each(["DoorSpec", "Readonly<Record<string, Spec>>", "{ a: string; b: number }", "(a: A) => B"])("keeps its name when annotated %s", (type) => {
    const { ws, slugs } = pay(`export const rpc: ${type} = ${DOOR};\ndoorRouter(rpc, ${TYPED});`);
    expect(slugs).toEqual([]);
    expect(ws.doors).toEqual([expect.objectContaining({ symbol: "rpc", accepts: [RESERVED] })]);
  });

  // admits: boundary-io: a member of an object constant is another way to write the door's name
  test.each([
    ["written in place", `const doors = { rpc: ${DOOR} };`],
    ["named in the object", `const rpcDoor = ${DOOR};\nconst doors = { rpc: rpcDoor };`],
    ["imported", `import { doors } from "./doors";`],
  ])("is found through an object member %s", (_n, declare) => {
    const { ws, slugs } = pay(`${declare}\ndoorRouter(doors.rpc, ${TYPED});`, declare.startsWith("import") ? { "apps/pay/doors.ts": `export const doors = { rpc: ${DOOR} };` } : {});
    expect(slugs).toEqual([]);
    expect(ws.doors.map((d) => d.accepts)).toEqual([[RESERVED]]);
  });

  // admits: algorithmic: a constant that holds no door must be reported rather than skipped
  test("warns when the member is not a door", () => {
    const { findings } = pay(`const doors = {};\ndoorRouter(doors.rpc, ${TYPED});`);
    expect(findings).toEqual([expect.objectContaining({ slug: "obj-type-unresolvable", tier: "warn" })]);
  });
});

describe("a curried client whose envelope type cannot be resolved", () => {
  // admits: algorithmic: the envelope is silently lost unless the parser says so
  test("warns", () => {
    const { findings } = pay(`export const c = bffClient<Unknown>()({ to: "srn:door:bank/rpc" });`);
    expect(findings).toEqual([expect.objectContaining({ slug: "obj-type-unresolvable", tier: "warn", symbol: "c" })]);
  });

  // admits: algorithmic: a generic factory's type parameter names nothing yet
  test("says nothing about a type parameter", () => {
    expect(pay(`export function make<E>() { return bffClient<E>()({ to: "srn:door:bank/rpc" }); }`).slugs).toEqual([]);
  });

  // admits: algorithmic: a declared wire type is an envelope the type argument may name
  test("resolves a wire type alias", () => {
    const { ws, slugs } = pay(`type Env = EnvelopeOf<typeof Reply, void>;\nexport const c = bffClient<Env>()({ to: "srn:door:bank/rpc" });`);
    expect(slugs).toEqual([]);
    expect(ws.clients.map((c) => c.envelope)).toEqual(["srn:wire:pay/reply@1"]);
  });
});

describe("an SRN of the wrong kind", () => {
  // admits: integration: parse accepts the string and the graph schema refuses it one stage later
  test.each([
    ["door accepts", `defineDoor({ door: "rpc", accepts: ["srn:svc:pay"] });`],
    ["door returns", `defineDoor({ door: "rpc", returns: ["srn:svc:pay"] });`],
    ["door mints", `defineDoor({ door: "rpc", mints: ["srn:svc:pay"] });`],
    ["client in", `defineClient({ to: "srn:svc:bank", in: ["srn:svc:pay"] });`],
    ["client out", `defineClient({ to: "srn:svc:bank", out: ["srn:svc:pay"] });`],
    ["transition from", `defineTransition({ name: "t", from: ["srn:svc:pay"], to: "${RESERVED}" });`],
    ["transition to", `defineTransition({ name: "t", from: [], to: "srn:svc:pay" });`],
    ["door guards", `defineDoor({ door: "rpc", guards: ["not-an-srn"] });`],
    ["client to", `defineClient({ to: "bank" });`],
    ["envelope", `defineDoor({ door: "rpc", envelope: "srn:svc:pay" });`],
    ["derived_from", `defineObject({ id: "srn:obj:pay/x@1", states: ["raw"], derived_from: ["nope"] });`],
    ["transition anchor", `defineTransition({ name: "t", from: [], to: "${RESERVED}", anchor: "srn:svc:pay" });`],
  ])("is a finding, not a crash: %s", (_n, source) => {
    const { ws, slugs } = pay(source);
    expect(slugs).toEqual(["srn-kind-invalid"]);
    expect(() => assembleV1Graph(ws)).not.toThrow();
  });
});

describe("mismatched brackets", () => {
  // admits: algorithmic: counts balance while the brackets do not
  test.each(["f(];", "const a = [1, 2);", "const b = { x: (1 } );", "`${f(]}`;"])("make %s unreadable", (source) => {
    expect(pay(source).slugs).toEqual(["source-unreadable"]);
  });
});
