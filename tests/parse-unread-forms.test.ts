import { describe, expect, test } from "bun:test";
import { parseV1Sources } from "../src/core/parse/index";

const OBJECTS = `
export const Hold = defineObject({
  id: "srn:obj:pay/hold@1",
  states: { raw: { kind: "entry" }, reserved: { kind: "minted", owner: "srn:svc:pay" } },
});
`;
const HEAD = `import { Hold } from "./objects";
type Reserved = StateOf<typeof Hold, "reserved">;
const rpc = defineDoor({ door: "rpc" });
const doors = { rpc };
const base = { go: (h: Reserved): void => run(h) };
const loose = { go: (h: any): void => run(h) };
`;
const RESERVED = "srn:obj:pay/hold#reserved@1";
const TYPED = "{ go: (h: Reserved): void => run(h) }";

function pay(source: string, more: Record<string, string> = {}) {
  const files = { "apps/pay/objects.ts": OBJECTS, "apps/pay/main.ts": HEAD + source, ...more };
  const ws = parseV1Sources(Object.entries(files).map(([path, text]) => ({ path, source: text, service: "pay", lang: "ts" as const })));
  const door = (name: string) => ws.doors.find((d) => d.door === `srn:door:pay/${name}`)!;
  return { ws, door, findings: ws.parseFindings, slugs: ws.parseFindings.map((f) => f.slug) };
}

const UNREAD = [expect.objectContaining({ slug: "obj-type-unresolvable", tier: "warn" })];

describe("a spread handler map", () => {
  // admits: boundary-io: a spread is a distinct source shape the parser has to expand
  test.each([
    ["defineDoor", (m: string) => `defineDoor({ door: "a", calls: ${m} });`],
    ["doorRouter", (m: string) => `const a = defineDoor({ door: "a" });\ndoorRouter(a, ${m});`],
  ])("is checked like the inline form: %s", (_n, form) => {
    expect(pay(form("{ ...loose }")).slugs).toEqual(["boundary-type-missing"]);
    const { door, slugs } = pay(form("{ ...base }"));
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toEqual([RESERVED]);
  });

  // admits: algorithmic: as at run time, a later key replaces a spread one
  test("lets a later key win", () => {
    expect(pay(`defineDoor({ door: "a", calls: { ...loose, go: (h: Reserved): void => run(h) } });`).slugs).toEqual([]);
  });

  // admits: integration: the spread map's types are imported where it is declared
  test("expands an imported map in its own file", () => {
    const other = `import { Hold } from "./objects";\ntype Mine = StateOf<typeof Hold, "reserved">;\nexport const shared = { go: (h: Mine): void => run(h) };`;
    const { door, slugs } = pay(`import { shared } from "./shared";\ndefineDoor({ door: "a", calls: { ...shared } });`, { "apps/pay/shared.ts": other });
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toEqual([RESERVED]);
  });

  // admits: boundary-io: a spread that cannot be read must be said
  test.each(["...build()", "...(flag ? base : loose)"])("warns on %s", (spread) => {
    expect(pay(`defineDoor({ door: "a", calls: { ${spread} } });`).findings).toEqual(UNREAD);
  });

  // admits: algorithmic: a parameter is not a constant anyone declared
  test("says nothing about a spread parameter", () => {
    expect(pay(`const f = (o) => defineDoor({ door: "a", calls: { ...o } });`).slugs).toEqual([]);
  });

  // admits: algorithmic: branching self-spreads grow exponentially, and a cut-off must be said once
  test.each([
    `const m = { ...m, ...m, ...m, ...m };\ndefineDoor({ door: "a", calls: m });`,
    `const L = [...L, ...L, ...L, ...L, ...L, ...L];\ndefineDoor({ door: "a", accepts: L });`,
  ])("terminates with one warning: %s", (source) => {
    expect(pay(source).findings).toEqual(UNREAD);
  });

  // admits: boundary-io: deeply nested source must not overflow the stack
  test.each([["[...", "]"], ["{...", "}"]])("reads 20000 nested %s without throwing", (open, close) => {
    expect(() => pay(`const L = ${open.repeat(20000)}x${close.repeat(20000)};`)).not.toThrow();
  });
});

describe("a door or handler map written another way", () => {
  // admits: boundary-io: computed and non-null access name the same door
  test.each(['doors["rpc"]', "doors.rpc!", 'doors?.["rpc"]', "rpc!"])("resolves %s", (door) => {
    const { door: d, slugs } = pay(`doorRouter(${door}, ${TYPED});`);
    expect(slugs).toEqual([]);
    expect(d("rpc").accepts).toEqual([RESERVED]);
  });

  // admits: boundary-io: none of these can be chosen statically
  test.each([
    `doorRouter(flag ? doors.rpc : rpc, ${TYPED});`,
    `doorRouter(doors.rpc ?? rpc, ${TYPED});`,
    `doorRouter(doors[name], ${TYPED});`,
    `doorRouter(getDoor(), ${TYPED});`,
    "doorRouter(rpc, flag ? base : loose);",
    "doorRouter(rpc, override ?? base);",
    `defineDoor({ door: "a", calls: override || base });`,
  ])("warns: %s", (source) => {
    expect(pay(source).findings).toEqual(UNREAD);
  });
});

describe("an SRN list held in a constant", () => {
  const LIST = "const LIST = [Hold.reserved] as const;\n";

  // admits: boundary-io: each field reads its list through its own call site
  test.each([
    ["accepts", `defineDoor({ door: "a", accepts: LIST });`, (r: ReturnType<typeof pay>) => r.door("a").accepts],
    ["returns", `defineDoor({ door: "a", returns: LIST });`, (r: ReturnType<typeof pay>) => r.door("a").returns],
    ["guards", `defineDoor({ door: "a", guards: LIST });`, (r: ReturnType<typeof pay>) => r.door("a").guards],
    ["mints", `defineDoor({ door: "a", mints: LIST });`, (r: ReturnType<typeof pay>) => r.door("a").mints?.map((m) => m.to)],
    ["in", `defineClient({ to: "srn:svc:bank", in: LIST });`, (r: ReturnType<typeof pay>) => r.ws.clients[0]!.in],
    ["out", `defineClient({ to: "srn:svc:bank", out: LIST });`, (r: ReturnType<typeof pay>) => r.ws.clients[0]!.out],
    ["a spread item", `defineDoor({ door: "a", accepts: [...LIST] });`, (r: ReturnType<typeof pay>) => r.door("a").accepts],
  ])("reads %s", (_n, source, read) => {
    const result = pay(LIST + source);
    expect(result.slugs).toEqual([]);
    expect(read(result)).toEqual([RESERVED]);
  });

  // admits: integration: an imported list names objects as its own file imports them
  test("reads an imported list in its own file", () => {
    const { door, slugs } = pay(`import { LIST } from "./lists";\ndefineDoor({ door: "a", accepts: LIST });`, {
      "apps/pay/lists.ts": `import { Hold as Held } from "./objects";\nexport const LIST = [Held.reserved];`,
    });
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toEqual([RESERVED]);
  });

  // admits: boundary-io: a list that cannot be read must be said
  test.each([
    `const LIST = build();\ndefineDoor({ door: "a", accepts: LIST });`,
    `import { LIST } from "elsewhere";\ndefineDoor({ door: "a", accepts: LIST });`,
    `defineDoor({ door: "a", accepts: flag ? [Hold.reserved] : [] });`,
    `defineDoor({ door: "a", accepts: [...build()] });`,
  ])("warns: %s", (source) => {
    expect(pay(source).findings).toEqual(UNREAD);
  });

  // admits: algorithmic: a factory's parameter is not a constant anyone declared
  test("says nothing about a parameter", () => {
    expect(pay(`const f = (inputs) => defineDoor({ door: "a", accepts: inputs });`).slugs).toEqual([]);
  });
});

describe("a destructured constant", () => {
  // admits: boundary-io: the binding sits inside a pattern, not after `const`
  test.each([
    `const { handlers } = build();\ndefineDoor({ door: "a", calls: handlers });`,
    `const { other: handlers = fallback } = build();\ndefineDoor({ door: "a", calls: handlers });`,
    `const [first, handlers]: Pair = build();\ndefineDoor({ door: "a", calls: handlers });`,
    `const { LIST } = build();\ndefineDoor({ door: "a", accepts: LIST });`,
  ])("warns when passed by name: %s", (source) => {
    expect(pay(source).findings).toEqual(UNREAD);
  });

  // admits: algorithmic: the inner binding shadows the outer constant, which must not be read for it
  test("never falls back to an outer constant of the same name", () => {
    const { findings, door } = pay(`function f() {\n  const { base } = build();\n  return defineDoor({ door: "a", calls: base });\n}`);
    expect(findings).toEqual(UNREAD);
    expect(door("a").accepts).toEqual([]);
  });
});

describe("names a pattern does not bind", () => {
  // admits: boundary-io: a loop head, a default and a computed key are not declarations of the block
  test.each([
    "for (const [base, n] of entries) { use(base) }",
    "for await (const { base } of entries) {}",
    "const { a = opts.x || base } = opts;",
    "const { b = opts ?? base, c: [d = base] } = opts;",
    "const { [base]: _x, ...rest } = user;",
  ])("keeps the outer constant readable after %s", (statement) => {
    const { door, slugs } = pay(`${statement}\ndefineDoor({ door: "a", calls: base });`);
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toEqual([RESERVED]);
  });

  // admits: algorithmic: a spread operand is a list, never one state of an object
  test("does not read a spread member as a state", () => {
    const { door, findings } = pay(`defineDoor({ door: "a", accepts: [...Hold.all] });`);
    expect(findings).toEqual(UNREAD);
    expect(door("a").accepts).toEqual([]);
  });
});
