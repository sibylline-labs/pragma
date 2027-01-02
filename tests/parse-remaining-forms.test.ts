import { describe, expect, test } from "bun:test";
import { collectConstants } from "../src/core/parse/constants";
import { parseV1Sources } from "../src/core/parse/index";
import { lexTs } from "../src/core/parse/lex";
import { fnBodySpan } from "../src/core/parse/param-scope";
import { TokenCursor } from "../src/core/parse/static-value";

const OBJECTS = `
export const Hold = defineObject({
  id: "srn:obj:pay/hold@1",
  states: { raw: { kind: "entry" }, reserved: { kind: "minted", owner: "srn:svc:pay" } },
});
export const Reply = defineEnvelope({ id: "srn:wire:pay/reply@1" });
`;
const HEAD = `import { Hold, Reply } from "./objects";
type Reserved = StateOf<typeof Hold, "reserved">;
const rpc = defineDoor({ door: "rpc" });
const base = { go: (h: Reserved): void => run(h) };
`;
const RESERVED = "srn:obj:pay/hold#reserved@1";
const UNREAD = [expect.objectContaining({ slug: "obj-type-unresolvable", tier: "warn" })];

const PY_OBJECTS = `Hold = define_object(id="srn:obj:pay/hold@1", states={"raw": {"kind": "entry"}, "reserved": {"kind": "minted", "owner": "srn:svc:pay"}})\n`;
const PY_HEAD = `from .objects import Hold\nLIST = [Hold.reserved]\n`;

function parse(files: Record<string, string>, lang: "ts" | "py") {
  const ws = parseV1Sources(Object.entries(files).map(([path, source]) => ({ path, source, service: "pay", lang })));
  const door = (name: string) => ws.doors.find((d) => d.door === `srn:door:pay/${name}`)!;
  return { ws, door, findings: ws.parseFindings, slugs: ws.parseFindings.map((f) => f.slug) };
}
const pay = (source: string, more: Record<string, string> = {}) =>
  parse({ "apps/pay/objects.ts": OBJECTS, "apps/pay/main.ts": HEAD + source, ...more }, "ts");
const py = (source: string, more: Record<string, string> = {}) =>
  parse({ "apps/pay/objects.py": PY_OBJECTS, "apps/pay/main.py": PY_HEAD + source, ...more }, "py");

describe("Python **base unpacking", () => {
  // admits: boundary-io: each primitive form reads kwargs and dict literals through its own call site
  test.each([
    ["define_door", `BASE = {"accepts": [Hold.reserved]}\ndefine_door(door="a", **BASE)`, (r: ReturnType<typeof py>) => r.door("a").accepts],
    ["define_door with door in base", `BASE = {"door": "a", "accepts": [Hold.reserved]}\ndefine_door(**BASE)`, (r: ReturnType<typeof py>) => r.door("a").accepts],
    ["define_client with alias", `BASE = {"to": "srn:svc:bank", "in_": [Hold.reserved]}\ndefine_client(**BASE)`, (r: ReturnType<typeof py>) => r.ws.clients[0]!.in],
    ["define_transition with from_", `BASE = {"from_": [Hold.reserved], "to": Hold.reserved}\ndefine_transition(**BASE)`, (r: ReturnType<typeof py>) => r.ws.transitions[0]!.from],
    ["decorator", `BASE = {"accepts": [Hold.reserved]}\n@door(door="a", **BASE)\ndef go() -> None:\n    pass\n`, (r: ReturnType<typeof py>) => r.door("a").accepts],
    ["dict positional arg with **base", `BASE = {"accepts": [Hold.reserved]}\ndefine_door({"door": "a", **BASE})`, (r: ReturnType<typeof py>) => r.door("a").accepts],
    ["kwarg overrides earlier **base", `BASE = {"accepts": ["srn:obj:pay/hold#raw@1"]}\ndefine_door(door="a", **BASE, accepts=[Hold.reserved])`, (r: ReturnType<typeof py>) => r.door("a").accepts],
  ])("reads %s like inline form", (_n, source, read) => {
    const result = py(source);
    expect(result.slugs).toEqual([]);
    expect(read(result)).toEqual([RESERVED]);
  });

  // admits: integration: unpacked dict resolves object names in the file that declared it
  test("reads an imported **base dict in its own file", () => {
    const { door, slugs } = py(`from .cfg import BASE\ndefine_door(door="a", **BASE)`, {
      "apps/pay/cfg.py": `from .objects import Hold as Held\nBASE = {"accepts": [Held.reserved]}\n`,
    });
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toEqual([RESERVED]);
  });

  // admits: boundary-io: unreadable **unpack expressions must warn instead of silently dropping fields
  test.each([
    `define_door(door="a", **build())`,
    `define_door(door="a", **(a if flag else b))`,
    `BASE = build()\ndefine_door(door="a", **BASE)`,
    `from elsewhere import BASE\ndefine_door(door="a", **BASE)`,
  ])("warns on %s", (source) => {
    expect(py(source).findings).toEqual(UNREAD);
  });

  // admits: algorithmic: a **kwargs parameter is not a module constant
  test("says nothing about a **base parameter", () => {
    expect(py(`def make(**base):\n    return define_door(door="a", **base)\n`).slugs).toEqual([]);
  });
});

describe("a whole config passed by name", () => {
  // admits: boundary-io: each primitive reads its first argument through readConfig
  test.each([
    ["TS defineDoor", `const cfg = { door: "a", accepts: [Hold.reserved] };\ndefineDoor(cfg);`, (r: ReturnType<typeof pay>) => r.door("a").accepts],
    ["TS defineClient", `const cfg = { to: "srn:svc:bank", in: [Hold.reserved] };\ndefineClient(cfg);`, (r: ReturnType<typeof pay>) => r.ws.clients[0]!.in],
    ["TS defineObject", `const cfg = { id: "srn:obj:pay/copy@1", states: ["raw"], derived_from: [Hold.reserved] };\ndefineObject(cfg);`, (r: ReturnType<typeof pay>) => r.ws.objects.find((o) => o.id === "srn:obj:pay/copy@1")!.derived_from],
    ["TS defineEnvelope", `const cfg = { id: "srn:wire:pay/out@1", refusals: ["bad"] };\ndefineEnvelope(cfg);`, (r: ReturnType<typeof pay>) => r.ws.envelopes.find((e) => e.id === "srn:wire:pay/out@1")!.refusals?.map((x) => x.code)],
    ["TS defineTransition", `const cfg = { from: [Hold.reserved], to: Hold.reserved };\ndefineTransition(cfg);`, (r: ReturnType<typeof pay>) => r.ws.transitions[0]!.from],
    ["TS router on defineDoor(cfg)", `const cfg = { door: "a" };\nconst a = defineDoor(cfg);\ndoorRouter(a, { go: (h: Reserved): void => run(h) });`, (r: ReturnType<typeof pay>) => r.door("a").accepts],
    ["TS router on inline defineDoor(cfg)", `const cfg = { door: "a" };\ndoorRouter(defineDoor(cfg), { go: (h: Reserved): void => run(h) });`, (r: ReturnType<typeof pay>) => r.door("a").accepts],
  ])("reads %s", (_n, source, read) => {
    const result = pay(source);
    expect(result.slugs).toEqual([]);
    const expected = _n === "TS defineEnvelope" ? ["bad"] : [RESERVED];
    expect(read(result)).toEqual(expected);
  });

  // admits: integration: imported whole config resolves types and fields in its own file
  test("reads an imported TS config in its own file", () => {
    const other = `import { Hold as Held } from "./objects";\ntype Mine = StateOf<typeof Held, "reserved">;\nexport const cfg = { door: "a", guards: [Held.reserved], calls: { go: (h: Mine): void => run(h) } };`;
    const { door, slugs } = pay(`import { cfg } from "./cfg";\ndefineDoor(cfg);`, { "apps/pay/cfg.ts": other });
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toEqual([RESERVED]);
    expect(door("a").guards).toEqual([RESERVED]);
  });

  // admits: boundary-io: unreadable whole config must warn
  test.each([
    `const cfg = build();\ndefineDoor(cfg);`,
    `defineDoor(build());`,
    `defineDoor(flag ? a : b);`,
    `import { cfg } from "elsewhere";\ndefineDoor(cfg);`,
  ])("warns in TS on %s", (source) => {
    expect(pay(source).findings).toEqual(UNREAD);
  });

  // admits: algorithmic: two-arg doorRouter keeps door resolution instead of treating arg 0 as a config
  test("does not emit extra warnings for two-arg doorRouter", () => {
    const { door, slugs } = pay(`doorRouter(rpc, { go: (h: Reserved): void => run(h) });`);
    expect(slugs).toEqual([]);
    expect(door("rpc").accepts).toEqual([RESERVED]);
  });

  // admits: boundary-io: Python positional config object follows the same contract
  test.each([
    ["define_door(cfg)", `CFG = {"door": "a", "accepts": [Hold.reserved]}\ndefine_door(CFG)`, (r: ReturnType<typeof py>) => r.door("a").accepts],
    ["define_door(cfg, override)", `CFG = {"door": "a", "accepts": ["srn:obj:pay/hold#raw@1"]}\ndefine_door(CFG, accepts=[Hold.reserved])`, (r: ReturnType<typeof py>) => r.door("a").accepts],
    ["@door(cfg)", `CFG = {"door": "a", "accepts": [Hold.reserved]}\n@door(CFG)\ndef go() -> None:\n    pass\n`, (r: ReturnType<typeof py>) => r.door("a").accepts],
    ["define_client(cfg)", `CFG = {"to": "srn:svc:bank", "in_": [Hold.reserved]}\ndefine_client(CFG)`, (r: ReturnType<typeof py>) => r.ws.clients[0]!.in],
    ["define_object(cfg)", `CFG = {"id": "srn:obj:pay/copy@1", "states": ["raw"], "derived_from": [Hold.reserved]}\ndefine_object(CFG)`, (r: ReturnType<typeof py>) => r.ws.objects.find((o) => o.id === "srn:obj:pay/copy@1")!.derived_from],
    ["define_envelope(cfg)", `CFG = {"id": "srn:wire:pay/out@1", "refusals": ["bad"]}\ndefine_envelope(CFG)`, (r: ReturnType<typeof py>) => r.ws.envelopes.find((e) => e.id === "srn:wire:pay/out@1")!.refusals?.map((x) => x.code)],
  ])("reads Python %s", (name, source, read) => {
    const result = py(source);
    expect(result.slugs).toEqual([]);
    expect(read(result)).toEqual(name === "define_envelope(cfg)" ? ["bad"] : [RESERVED]);
  });

  // admits: boundary-io: unreadable Python positional config must warn
  test.each([
    `CFG = build()\ndefine_door(CFG)`,
    `define_door(build())`,
    `from elsewhere import CFG\ndefine_door(CFG)`,
  ])("warns in Python on %s", (source) => {
    expect(py(source).findings).toEqual(UNREAD);
  });

  // admits: algorithmic: a config parameter stays quiet in both languages
  test("says nothing about a config parameter", () => {
    expect(pay(`function make(cfg) { return defineDoor(cfg); }`).slugs).toEqual([]);
    expect(py(`def make(cfg):\n    return define_door(cfg)\n`).slugs).toEqual([]);
  });
});

describe("states, order and refusals naming a constant", () => {
  // admits: boundary-io: TS parser resolves constant objects, arrays, spreads and reports unreadable forms
  test("reads TS constant states, order and refusals", () => {
    const { ws, slugs } = pay(`
const BASE_STATES = { raw: { kind: "entry" } };
const STATES = { ...BASE_STATES, ready: { kind: "minted", owner: "pay" } };
const ORDER = ["raw", "ready"] as const;
const REFUSALS = ["denied", { code: "busy", retryable: true }];
defineObject({ id: "srn:obj:pay/item@1", states: STATES, order: ORDER });
defineEnvelope({ id: "srn:wire:pay/out@1", refusals: REFUSALS });
`);
    expect(slugs).toEqual([]);
    const obj = ws.objects.find((o) => o.id === "srn:obj:pay/item@1")!;
    expect(obj.states).toEqual({ raw: { kind: "entry" }, ready: { kind: "minted", owner: "pay" } });
    expect(obj.order).toEqual([["raw", "ready"]]);
    expect(ws.envelopes.find((e) => e.id === "srn:wire:pay/out@1")!.refusals).toEqual([
      { code: "denied" },
      { code: "busy", retryable: true },
    ]);
  });

  // admits: boundary-io: Python parser resolves constant dicts, lists, tuples and spreads
  test("reads Python constant states, order and refusals", () => {
    const { ws, slugs } = py(`
BASE_STATES = {"raw": {"kind": "entry"}}
STATES = {**BASE_STATES, "ready": {"kind": "minted", "owner": "pay"}}
ORDER = ("raw", "ready")
REFUSALS = ["denied", {"code": "busy", "retryable": True}]
define_object(id="srn:obj:pay/item@1", states=STATES, order=ORDER)
define_envelope(id="srn:wire:pay/out@1", refusals=REFUSALS)
`);
    expect(slugs).toEqual([]);
    const obj = ws.objects.find((o) => o.id === "srn:obj:pay/item@1")!;
    expect(obj.states).toEqual({ raw: { kind: "entry" }, ready: { kind: "minted", owner: "pay" } });
    expect(obj.order).toEqual([["raw", "ready"]]);
    expect(ws.envelopes.find((e) => e.id === "srn:wire:pay/out@1")!.refusals).toEqual([
      { code: "denied" },
      { code: "busy", retryable: true },
    ]);
  });

  // admits: boundary-io: unreadable states, order and refusals warn in TS
  test.each([
    `const STATES = build();\ndefineObject({ id: "srn:obj:pay/item@1", states: STATES });`,
    `const ORDER = build();\ndefineObject({ id: "srn:obj:pay/item@1", states: ["raw"], order: ORDER });`,
    `const REFUSALS = build();\ndefineEnvelope({ id: "srn:wire:pay/out@1", refusals: REFUSALS });`,
    `defineObject({ id: "srn:obj:pay/item@1", states: flag ? a : b });`,
    `defineObject({ id: "srn:obj:pay/item@1", states: ["raw"], order: "not-a-list" });`,
    `defineEnvelope({ id: "srn:wire:pay/out@1", refusals: { bad: true } });`,
  ])("warns in TS on %s", (source) => {
    expect(pay(source).findings).toEqual(UNREAD);
  });

  // admits: boundary-io: unreadable states, order and refusals warn in Python
  test.each([
    `STATES = build()\ndefine_object(id="srn:obj:pay/item@1", states=STATES)`,
    `ORDER = build()\ndefine_object(id="srn:obj:pay/item@1", states=["raw"], order=ORDER)`,
    `REFUSALS = build()\ndefine_envelope(id="srn:wire:pay/out@1", refusals=REFUSALS)`,
    `from elsewhere import STATES\ndefine_object(id="srn:obj:pay/item@1", states=STATES)`,
  ])("warns in Python on %s", (source) => {
    expect(py(source).findings).toEqual(UNREAD);
  });
});

describe("a handler written as a factory call", () => {
  // admits: boundary-io: factory calls and opaque expressions inside handler maps must warn
  test.each([
    `defineDoor({ door: "a", calls: { go: build() } });`,
    `const go = build();\ndefineDoor({ door: "a", calls: { go } });`,
    `defineDoor({ door: "a", calls: { go: flag ? fnA : fnB } });`,
    `const a = defineDoor({ door: "a" });\ndoorRouter(a, { go: build() });`,
    `defineClient({ to: "srn:svc:bank", calls: { go: build() } });`,
  ])("warns in TS on %s", (source) => {
    expect(pay(source).findings).toEqual(UNREAD);
  });

  // admits: boundary-io: Python handler dicts must warn on factory-call entries
  test.each([
    `define_door(door="a", calls={"go": build()})`,
    `define_door(door="a", handlers={"go": build()})`,
    `define_client(to="srn:svc:bank", calls={"go": build()})`,
  ])("warns in Python on %s", (source) => {
    expect(py(source).findings).toEqual(UNREAD);
  });
});

describe("a parameter shadowing a module constant", () => {
  // admits: algorithmic: lexical parameter scoping prevents reading outer module constants in TS
  test.each([
    ["function decl", `function make(base: unknown) {\n  return defineDoor({ door: "a", calls: base });\n}`],
    ["typed void function decl", `function make(base: any): void {\n  return defineDoor({ door: "a", calls: base });\n}`],
    ["typed object return function decl", `function make(base: any): { ok: true } {\n  return defineDoor({ door: "a", calls: base });\n}`],
    ["nested object return function decl", `function make(base: any): { a: { b: 1 } } {\n  return defineDoor({ door: "a", calls: base });\n}`],
    ["union object return function decl", `function make(base: any): { ok: true } | { ok: false } {\n  return defineDoor({ door: "a", calls: base });\n}`],
    ["generic object return function decl", `function make(base: any): Promise<{ ok: true }> {\n  return defineDoor({ door: "a", calls: base });\n}`],
    ["array of object return function decl", `function make(base: any): { ok: true }[] {\n  return defineDoor({ door: "a", calls: base });\n}`],
    ["conditional object return function decl", `function make(base: any): true extends false ? { a: 1 } : { b: 2 } {\n  return defineDoor({ door: "a", calls: base });\n}`],
    ["keyof object return function decl", `function make(base: any): keyof { a: 1; b: 2 } {\n  return defineDoor({ door: "a", calls: base });\n}`],
    ["predicate object return function decl", `function make(base: any): base is { ok: true } {\n  return defineDoor({ door: "a", calls: base });\n}`],
    ["type named is return function decl", `function make(base: any): is {\n  return defineDoor({ door: "a", calls: base });\n}`],
    ["typed object return method", `const api = {\n  make(base: unknown): { ok: true } {\n    return defineDoor({ door: "a", calls: base });\n  },\n};`],
    ["arrow block", `const make = (base: unknown) => {\n  return defineDoor({ door: "a", calls: base });\n};`],
    ["arrow expr", `const make = (base: unknown) => defineDoor({ door: "a", calls: base });`],
    ["single-param arrow", `const make = base => defineDoor({ door: "a", calls: base });`],
    ["destructured param", `const make = ({ base }: Opts) => defineDoor({ door: "a", calls: base });`],
    ["method", `const api = {\n  make(base: unknown) {\n    return defineDoor({ door: "a", calls: base });\n  },\n};`],
    ["nested arrow", `const make = (base: unknown) => () => defineDoor({ door: "a", calls: base });`],
  ])("does not read module constant for TS %s", (_n, source) => {
    const { door, slugs } = pay(source);
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toEqual([]);
  });

  // admits: algorithmic: type annotations and control-flow conditions must not shadow module constants
  test.each([
    ["const function type", `const f: (base: Foo) => void = () => {\n  defineDoor({ door: "a", calls: base });\n};`],
    ["if condition", `if (base) {\n  defineDoor({ door: "a", calls: base });\n}`],
  ])("keeps module constant visible for TS %s", (_n, source) => {
    const { door, slugs } = pay(source);
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toEqual([RESERVED]);
  });

  // admits: algorithmic: Python def, async def, **base and lambda parameters shadow module constants
  test.each([
    ["def", `def make(LIST):\n    return define_door(door="a", accepts=LIST)\n`],
    ["async def", `async def make(LIST):\n    return define_door(door="a", accepts=LIST)\n`],
    ["**base", `BASE = {"accepts": [Hold.reserved]}\ndef make(**BASE):\n    return define_door(door="a", **BASE)\n`],
    ["nested def", `def make(LIST):\n    def inner():\n        return define_door(door="a", accepts=LIST)\n    return inner\n`],
    ["lambda", `make = lambda LIST: define_door(door="a", accepts=LIST)\n`],
  ])("does not read module constant for Python %s", (_n, source) => {
    const { door, slugs } = py(source);
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toEqual([]);
  });

  // admits: algorithmic: a decorator runs outside the function body and still sees the module constant
  test("keeps module constant visible in a Python decorator above a shadowing param", () => {
    const { door, slugs } = py(`@door(door="a", accepts=LIST)\ndef make(LIST: Hold) -> None:\n    pass\n`);
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toContain(RESERVED);
  });

  // admits: boundary-io: fnBodySpan must balance object/function return types and return null when no body follows
  test.each([
    ["void", `function go(x: any): void { return 1; }`, { from: 1, to: 1 }],
    ["object", `function go(x: any): { ok: true } {\n  return 1;\n}`, { from: 1, to: 3 }],
    ["fn returning object", `function go(x: any): () => { ok: true } { return () => ({ ok: true }); }`, { from: 1, to: 1 }],
    ["readonly array of object", `function go(x: any): readonly { ok: true }[] { return []; }`, { from: 1, to: 1 }],
    ["intersection", `function go(x: any): A & { ok: true } { return x; }`, { from: 1, to: 1 }],
    ["overload semicolon", `function go(x: any): { ok: true };\nfunction other() {}`, null],
    ["interface method", `interface I { go(x: any): { ok: true }; }`, null],
    ["type literal comma", `type T = { go(x: any): { ok: true }, y: number };`, null],
    ["type literal closing brace", `type T = { go(x: any): { ok: true } };`, null],
  ])("fnBodySpan for non-arrow %s", (_n, source, expected) => {
    const toks = lexTs(source)!;
    const closeIdx = toks.findIndex((t) => t.kind === "punct" && t.value === ")");
    expect(fnBodySpan(new TokenCursor(toks, closeIdx + 1), false)).toEqual(expected);
  });

  // admits: algorithmic: non-arrow headers and return-type annotations must not be re-parsed as arrow headers
  test.each([
    [
      "function with function-type return annotation",
      `function go(base: any): (x: number) => void { return defineDoor({ door: "a", calls: base }); }`,
      "go",
      [{ param: true, from: 1, to: 1 }],
    ],
    [
      "generator function with function-type return annotation",
      `function* go(base: any): (x: number) => void { return defineDoor({ door: "a", calls: base }); }`,
      "go",
      [{ param: true, from: 1, to: 1 }],
    ],
    [
      "async generator function declaration",
      `async function* go(base: any): AsyncGenerator<number> { yield 1; }`,
      "go",
      [{ param: true, from: 1, to: 1 }],
    ],
    [
      "arrow with function-type return annotation",
      `const f = (base: any): (x: number) => void => { return defineDoor({ door: "a", calls: base }); };`,
      "f",
      [{ param: true, from: 1, to: 1 }],
    ],
    [
      "arrow with chained function-type return annotation",
      `const f = (base: any): (x: number) => (y: string) => void => defineDoor({ door: "a", calls: base });`,
      "f",
      [{ param: true, from: 1, to: 1 }],
    ],
    [
      "arrow with zero-arg function-type return annotation",
      `const f = (base: any): () => void => defineDoor({ door: "a", calls: base });`,
      "f",
      [{ param: true, from: 1, to: 1 }],
    ],
    [
      "arrow with generic function-type return annotation",
      `const f = (base: any): <T>(x: T) => T => defineDoor({ door: "a", calls: base });`,
      "f",
      [{ param: true, from: 1, to: 1 }],
    ],
    [
      "arrow with function-type return annotation returning object",
      `const f = (base: any): () => { ok: true } => { return defineDoor({ door: "a", calls: base }); };`,
      "f",
      [{ param: true, from: 1, to: 1 }],
    ],
    [
      "arrow with object return type containing function-type property",
      `const f = (base: any): { cb: (x: number) => void } => { return defineDoor({ door: "a", calls: base }); };`,
      "f",
      [{ param: true, from: 1, to: 1 }],
    ],
    [
      "overload signature with function-type return annotation",
      `function go(base: any): (x: number) => void;\nfunction go(base: any) { return defineDoor({ door: "a", calls: base }); }`,
      "go",
      [{ param: true, from: 2, to: 2 }],
    ],
    [
      "function with object return type containing function-type property",
      `function go(base: any): { cb: (x: number) => void } {\n  return defineDoor({ door: "a", calls: base });\n}`,
      "go",
      [{ param: true, from: 1, to: 3 }],
    ],
    [
      "object method with function-type return annotation",
      `const api = { go(base: any): (x: number) => void {\n  return defineDoor({ door: "a", calls: base });\n} };`,
      "api",
      [{ param: true, from: 1, to: 3 }],
    ],
  ])("collectConstants does not leak return-type params for %s", (_n, source, declName, expectedBase) => {
    const consts = collectConstants(lexTs(source)!);
    if (declName) expect(consts.has(declName)).toBe(true);
    expect(consts.get("x")).toBeUndefined();
    expect(consts.get("base")?.map(({ param, from, to }) => ({ param, from, to }))).toEqual(expectedBase);
  });

  // admits: algorithmic: tryReadFn must skip object return types instead of treating them as function bodies
  test("collectConstants records object returnType and reads the real function body", () => {
    const consts = collectConstants(lexTs(`function go(base: any): { ok: true } { return defineDoor({ door: "a", calls: base }); }`)!);
    const expr = consts.get("go")?.[0]?.expr;
    expect(expr?.t).toBe("fn");
    if (expr?.t === "fn") {
      expect(expr.returnType).toContain("ok");
      expect(expr.block?.result).toMatchObject({ t: "call", callee: "defineDoor" });
    }
  });

  // admits: algorithmic: return-type params must not leak for arrow or method headers
  test.each([
    [
      "arrow with function-type return annotation returning nested arrow",
      `const f = (base: any): (x: number) => void => (y: string) => defineDoor({ door: "a", calls: base });`,
      "(x:number)=>void",
      false,
    ],
    [
      "arrow with function-type return annotation returning block",
      `const f = (base: any): (x: number) => void => { return defineDoor({ door: "a", calls: base }); };`,
      "(x:number)=>void",
      true,
    ],
    [
      "arrow with chained function-type return annotation",
      `const f = (base: any): (x: number) => (y: string) => void => { return defineDoor({ door: "a", calls: base }); };`,
      "(x:number)=>(y:string)=>void",
      true,
    ],
    [
      "arrow with function-type return annotation returning object",
      `const f = (base: any): () => { ok: true } => { return defineDoor({ door: "a", calls: base }); };`,
      "()=>{ ok:true }",
      true,
    ],
    [
      "arrow with object return type containing function-type property",
      `const f = (base: any): { cb: (x: number) => void } => { return defineDoor({ door: "a", calls: base }); };`,
      "{ cb:(x:number)=>void }",
      true,
    ],
    [
      "arrow with parenthesized union return type",
      `const f = (base: any): (Foo | Bar) => { return defineDoor({ door: "a", calls: base }); };`,
      "(Foo | Bar)",
      true,
    ],
    [
      "arrow with parenthesized conditional return type",
      `const f = (base: any): (T extends U ? A : B) => { return defineDoor({ door: "a", calls: base }); };`,
      "(T extends U?A:B)",
      true,
    ],
    [
      "arrow with parenthesized function return type",
      `const f = (base: any): ((x: number) => void) => { return defineDoor({ door: "a", calls: base }); };`,
      "((x:number)=>void)",
      true,
    ],
    [
      "arrow with parenthesized tuple return type",
      `const f = (base: any): ([string, number]) => { return defineDoor({ door: "a", calls: base }); };`,
      "([string, number])",
      true,
    ],
    [
      "arrow with parenthesized object return type",
      `const f = (base: any): ({ a: number }) => { return defineDoor({ door: "a", calls: base }); };`,
      "({ a:number })",
      true,
    ],
  ])("collectConstants records arrow returnType and body for %s", (_n, source, expectedRet, hasBlock) => {
    const consts = collectConstants(lexTs(source)!);
    const expr = consts.get("f")?.[0]?.expr;
    expect(expr?.t).toBe("fn");
    if (expr?.t === "fn") {
      expect(expr.returnType).toBe(expectedRet);
      expect(Boolean(expr.block)).toBe(hasBlock);
    }
    expect(consts.get("void")).toBeUndefined();
    expect(consts.get("x")).toBeUndefined();
  });

  // admits: algorithmic: anonymous generators bind params without declaring a bogus identifier
  test("collectConstants binds anonymous generator params without declaring '*'", () => {
    const consts = collectConstants(lexTs(`const g = function* (base: any) { return base; };`)!);
    expect(consts.has("g")).toBe(true);
    expect(consts.has("*")).toBe(false);
    expect(consts.get("base")?.map(({ param, from, to }) => ({ param, from, to }))).toEqual([{ param: true, from: 1, to: 1 }]);
  });

  // admits: boundary-io: obj-expr readMethod must keep full function-type and object-type return annotations and method blocks
  test.each([
    [
      "function-type return annotation",
      `const api = { go(base: any): (x: number) => void { return defineDoor({ door: "a", calls: base }); } };`,
      "(x:number)=>void",
    ],
    [
      "object-type return annotation",
      `const api = { go(base: any): { ok: true } { return defineDoor({ door: "a", calls: base }); } };`,
      "{ ok:true }",
    ],
    [
      "function-type returning object annotation",
      `const api = { go(base: any): () => { ok: true } { return defineDoor({ door: "a", calls: base }); } };`,
      "()=>{ ok:true }",
    ],
    [
      "object-type with function-type property",
      `const api = { go(base: any): { cb: (x: number) => void } { return defineDoor({ door: "a", calls: base }); } };`,
      "{ cb:(x:number)=>void }",
    ],
    [
      "computed method with function-type return annotation",
      `const api = { ["go"](base: any): (x: number) => void { return defineDoor({ door: "a", calls: base }); } };`,
      "(x:number)=>void",
    ],
  ])("readObjExpr records returnType and block for %s", (_n, source, expectedRet) => {
    const consts = collectConstants(lexTs(source)!);
    const api = consts.get("api")?.[0]?.expr;
    expect(api?.t).toBe("obj");
    if (api?.t === "obj") {
      expect(api.members).toHaveLength(1);
      const go = api.members[0]!.value;
      expect(go.t).toBe("fn");
      if (go.t === "fn") {
        expect(go.returnType).toBe(expectedRet);
        expect(go.block?.result).toMatchObject({ t: "call", callee: "defineDoor" });
      }
    }
  });

  // admits: integration: parseV1Sources keeps base shadowed and defines door a for function-type return annotations
  test.each([
    ["function decl", `function go(base: any): (x: number) => void { return defineDoor({ door: "a", calls: base }); }`],
    ["generator decl", `function* go(base: any): (x: number) => void { return defineDoor({ door: "a", calls: base }); }`],
    ["arrow fn", `const go = (base: any): (x: number) => void => defineDoor({ door: "a", calls: base });`],
    ["object method", `const api = { go(base: any): (x: number) => void { return defineDoor({ door: "a", calls: base }); } };`],
  ])("does not read module constant for TS function-type return %s", (_n, source) => {
    const { door, slugs } = pay(source);
    expect(slugs).toEqual([]);
    expect(door("a").accepts).toEqual([]);
  });
});
