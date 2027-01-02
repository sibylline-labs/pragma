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
const base = { accepts: [Hold.reserved] };
`;
const RESERVED = "srn:obj:pay/hold#reserved@1";
const UNREAD = [expect.objectContaining({ slug: "obj-type-unresolvable", tier: "warn" })];

function parse(files: Record<string, string>, lang: "ts" | "py") {
  const ws = parseV1Sources(Object.entries(files).map(([path, source]) => ({ path, source, service: "pay", lang })));
  const door = (name: string) => ws.doors.find((d) => d.door === `srn:door:pay/${name}`)!;
  return { ws, door, findings: ws.parseFindings, slugs: ws.parseFindings.map((f) => f.slug) };
}
const pay = (source: string, more: Record<string, string> = {}) =>
  parse({ "apps/pay/objects.ts": OBJECTS, "apps/pay/main.ts": HEAD + source, ...more }, "ts");

describe("a spread inside a config object", () => {
  // admits: boundary-io: each primitive reads its config through its own branch
  test.each([
    ["defineDoor", `defineDoor({ door: "a", ...base });`, (r: ReturnType<typeof pay>) => r.door("a").accepts],
    ["a door named in the spread", `const n = { door: "a" };\ndefineDoor({ ...n, ...base });`, (r: ReturnType<typeof pay>) => r.door("a").accepts],
    ["defineClient", `const c = { to: "srn:svc:bank", in: [Hold.reserved] };\ndefineClient({ ...c });`, (r: ReturnType<typeof pay>) => r.ws.clients[0]!.in],
    ["a router on a spread door", `const n = { door: "a" };\nconst a = defineDoor({ ...n });\ndoorRouter(a, { go: (h: Reserved): void => run(h) });`, (r: ReturnType<typeof pay>) => r.door("a").accepts],
  ])("is read like the inline form: %s", (_n, source, read) => {
    const result = pay(source);
    expect(result.slugs).toEqual([]);
    expect(read(result)).toEqual([RESERVED]);
  });

  // admits: integration: a spread config names objects and handlers as its own file imports them
  test("reads an imported config in its own file", () => {
    const other = `import { Hold as Held } from "./objects";\ntype Mine = StateOf<typeof Held, "reserved">;\nexport const cfg = { guards: [Held.reserved], calls: { go: (h: Mine): void => run(h) } };`;
    const { door, slugs } = pay(`import { cfg } from "./cfg";\ndefineDoor({ door: "a", ...cfg });`, { "apps/pay/cfg.ts": other });
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toEqual([RESERVED]);
    expect(door("a").guards).toEqual([RESERVED]);
  });

  // admits: boundary-io: a spread that cannot be read must be said
  test.each(["...build()", "...(flag ? base : {})"])("warns on %s", (spread) => {
    expect(pay(`defineDoor({ door: "a", ${spread} });`).findings).toEqual(UNREAD);
    expect(pay(`defineClient({ to: "srn:svc:bank", ${spread} });`).findings).toEqual(UNREAD);
  });
});

describe("a computed key in a handler map", () => {
  // admits: boundary-io: a computed entry is a handler whatever its key turns out to be
  test.each([
    "{ [name]: (h: Reserved): void => run(h) }",
    "{ [Op.Go](h: Reserved): void { run(h) } }",
    "{ [`go-${name}`]: (h: Reserved): void => run(h) }",
  ])("checks %s", (map) => {
    for (const source of [`defineDoor({ door: "a", calls: ${map} });`, `const a = defineDoor({ door: "a" });\ndoorRouter(a, ${map});`]) {
      const { door, slugs } = pay(source);
      expect(slugs).toEqual([]);
      expect(door("a").accepts).toEqual([RESERVED]);
    }
    expect(pay(`defineDoor({ door: "a", calls: ${map.replace("Reserved", "any")} });`).slugs).toEqual(["boundary-type-missing"]);
  });
});

describe("a route factory with a block body", () => {
  const TABLE = "const log = deps.log;\n  return { go: (h: any): void => log(h) };";
  const forms = [
    `(deps: Deps) => {\n  ${TABLE}\n}`,
    `function (deps: Deps) {\n  ${TABLE}\n}`,
    `(deps: Deps): Routes => {\n  const go = (h: any): void => deps.log(h);\n  return { go };\n}`,
    `(deps: Deps): Routes => {\n  const routes = { go: (h: any): void => deps.log(h) };\n  return routes;\n}`,
  ];

  // admits: boundary-io: each is a distinct way to write the factory
  test.each(forms)("checks the returned handlers: %s", (factory) => {
    for (const source of [
      `defineDoor({ door: "a", handlers: ${factory} });`,
      `const make = ${factory};\ndefineDoor({ door: "a", handlers: make });`,
      `const a = defineDoor({ door: "a" });\ndoorRouter(a, ${factory});`,
    ]) {
      expect(pay(source).slugs).toEqual(["boundary-type-missing"]);
    }
  });

  // admits: boundary-io: a factory that picks its table at run time must be said
  test.each([
    `(deps: Deps) => {\n  if (deps.x) return { go: (h: Reserved): void => run(h) };\n  return { go: (h: Reserved): void => run(h) };\n}`,
    `(deps: Deps): Routes => {\n  switch (deps.x) { default: return { go: (h: Reserved): void => run(h) }; }\n}`,
  ])("warns: %s", (factory) => {
    expect(pay(`defineDoor({ door: "a", handlers: ${factory} });`).findings).toEqual(UNREAD);
    expect(pay(`const a = defineDoor({ door: "a" });\ndoorRouter(a, ${factory});`).findings).toEqual(UNREAD);
  });

  // admits: boundary-io: a factory with no readable table at all
  test("warns on a handler map built by a call", () => {
    expect(pay(`defineDoor({ door: "a", handlers: (deps: Deps) => build(deps) });`).findings).toEqual(UNREAD);
  });

  // admits: algorithmic: factories returning factories must be read once each
  test("terminates on deeply nested returns", () => {
    const nested = Array.from({ length: 40 }).reduce<string>((inner) => `() => {\n  return ${inner};\n}`, "{}");
    expect(pay(`defineDoor({ door: "a", handlers: ${nested} });`).findings).toEqual(UNREAD);
  });

  // admits: algorithmic: a lone router handler with a block body is still one handler
  test("still checks a lone router handler", () => {
    const { door, slugs } = pay(`const a = defineDoor({ door: "a" });\ndoorRouter(a, (h: Reserved): void => {\n  if (!h) return;\n  run({ ok: h });\n});`);
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toEqual([RESERVED]);
  });
});

describe("a Python list field naming a constant", () => {
  const PY_OBJECTS = `Hold = define_object(id="srn:obj:pay/hold@1", states={"reserved": {"kind": "minted", "owner": "srn:svc:pay"}})\n`;
  const PY_HEAD = `from .objects import Hold\nLIST = [Hold.reserved]\n`;
  const py = (source: string, more: Record<string, string> = {}) =>
    parse({ "apps/pay/objects.py": PY_OBJECTS, "apps/pay/main.py": PY_HEAD + source, ...more }, "py");

  // admits: boundary-io: each field is read through its own call site
  test.each([
    ["accepts", `define_door(door="a", accepts=LIST)`, (r: ReturnType<typeof py>) => r.door("a").accepts],
    ["returns", `define_door(door="a", returns=LIST)`, (r: ReturnType<typeof py>) => r.door("a").returns],
    ["guards", `define_door(\n    door="a",\n    guards=LIST,\n)`, (r: ReturnType<typeof py>) => r.door("a").guards],
    ["mints", `define_door(door="a", mints=LIST)`, (r: ReturnType<typeof py>) => r.door("a").mints?.map((m) => m.to)],
    ["mints.from", `define_door(door="a", mints=[{"to": Hold.reserved, "from": LIST}])`, (r: ReturnType<typeof py>) => r.door("a").mints?.[0]?.from],
    ["in", `define_client(to="srn:svc:bank", in_=LIST)`, (r: ReturnType<typeof py>) => r.ws.clients[0]!.in],
    ["out", `define_client(to="srn:svc:bank", out=LIST)`, (r: ReturnType<typeof py>) => r.ws.clients[0]!.out],
    ["from", `define_transition(to=Hold.reserved, from_=LIST)`, (r: ReturnType<typeof py>) => r.ws.transitions[0]!.from],
    ["derived_from", `define_object(id="srn:obj:pay/copy@1", derived_from=LIST)`, (r: ReturnType<typeof py>) => r.ws.objects.find((o) => o.id === "srn:obj:pay/copy@1")!.derived_from],
    ["a tuple with an annotation", `T: tuple[str, ...] = (Hold.reserved,)\ndefine_door(door="a", accepts=T)`, (r: ReturnType<typeof py>) => r.door("a").accepts],
    ["a starred item", `define_door(door="a", accepts=[*LIST])`, (r: ReturnType<typeof py>) => r.door("a").accepts],
    ["a local in a function", `def make():\n    mine = [Hold.reserved]\n    return define_door(door="a", accepts=mine)\n`, (r: ReturnType<typeof py>) => r.door("a").accepts],
    ["a class attribute", `class Lists:\n    MINE = [Hold.reserved]\ndefine_door(door="a", accepts=Lists.MINE)`, (r: ReturnType<typeof py>) => r.door("a").accepts],
    ["a decorator", `@door(door="a", accepts=LIST)\ndef go() -> None:\n    pass\n`, (r: ReturnType<typeof py>) => r.door("a").accepts],
  ])("reads %s", (_n, source, read) => {
    const result = py(source);
    expect(result.slugs).toEqual([]);
    expect(read(result)).toEqual([RESERVED]);
  });

  // admits: integration: an imported list names objects as its own file imports them
  test("reads an imported list in its own file", () => {
    const { door, slugs } = py(`from .lists import SHARED\ndefine_door(door="a", accepts=SHARED)`, {
      "apps/pay/lists.py": `from .objects import Hold as Held\nSHARED = [Held.reserved]\n`,
    });
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toEqual([RESERVED]);
  });

  // admits: boundary-io: a list that cannot be read must be said
  test.each([
    `B = build()\ndefine_door(door="a", accepts=B)`,
    `from elsewhere import B\ndefine_door(door="a", accepts=B)`,
    `B = []\nB += LIST\ndefine_door(door="a", accepts=B)`,
    `B, C = build()\ndefine_door(door="a", accepts=B)`,
    `define_door(door="a", accepts=LIST + OTHER)`,
  ])("warns: %s", (source) => {
    expect(py(source).findings).toEqual(UNREAD);
  });

  // admits: algorithmic: a factory's parameter is not a constant anyone declared
  test("says nothing about a parameter", () => {
    expect(py(`def make(inputs):\n    return define_door(door="a", accepts=inputs)\n`).slugs).toEqual([]);
  });
});

describe("a list item or enum member naming an SRN", () => {
  const DECLS = `const ONE = Hold.reserved;\nenum S { A = "srn:obj:pay/hold#reserved@1", B }\nconst enum C { A = "srn:obj:pay/hold#reserved@1" }\nconst O = { A: Hold.reserved } as const;\n`;

  // admits: boundary-io: each is a distinct way an item names its SRN
  test.each(["accepts: [ONE]", "accepts: ONE", "accepts: [S.A]", "accepts: S.A", "accepts: [C.A]", "accepts: [O.A]", "mints: [ONE]", "mints: [{ to: ONE }]", "mints: [S.A]"])(
    "reads %s",
    (field) => {
      const { door, slugs } = pay(`${DECLS}defineDoor({ door: "a", ${field} });`);
      expect(slugs).toEqual([]);
      expect(field.startsWith("mints") ? door("a").mints?.map((m) => m.to) : door("a").accepts).toEqual([RESERVED]);
    },
  );

  // admits: boundary-io: an item that cannot be read must be said
  test.each(["accepts: [build()]", "mints: [mint(Hold.reserved)]", "mints: [{ to: mint(Hold.reserved) }]", "accepts: [S.B]", "guards: [flag ? ONE : ONE]", "accepts: [Gone.reserved]"])(
    "warns on %s",
    (field) => {
      expect(pay(`import { Gone } from "elsewhere";\n${DECLS}defineDoor({ door: "a", ${field} });`).findings).toEqual(UNREAD);
    },
  );

  // admits: algorithmic: a factory's parameter is not a constant anyone declared
  test("says nothing about a parameter item", () => {
    expect(pay(`const f = (x) => defineDoor({ door: "a", accepts: [x, x.state] });`).slugs).toEqual([]);
  });

  // admits: boundary-io: the Python parser reads items through the same path
  test("reads and reports Python items", () => {
    const head = `from .objects import Hold\nfrom enum import Enum\nONE = Hold.reserved\nclass S(Enum):\n    A = "${RESERVED}"\n`;
    const run = (field: string) =>
      parse({ "apps/pay/objects.py": `Hold = define_object(id="srn:obj:pay/hold@1", states={"reserved": {"kind": "minted", "owner": "srn:svc:pay"}})\n`, "apps/pay/main.py": `${head}define_door(door="a", ${field})` }, "py");
    for (const field of ["accepts=[ONE]", "accepts=[S.A]"]) {
      expect(run(field).door("a").accepts).toEqual([RESERVED]);
      expect(run(field).slugs).toEqual([]);
    }
    expect(run("mints=[mint(Hold.reserved)]").findings).toEqual(UNREAD);
  });
});
