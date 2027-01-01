import { describe, expect, test } from "bun:test";
import { verifyVirtualRepo, V2DstObligationSchema } from "../src/core/browser";

const estate = (archetype: string, files: Record<string, string> = {}): Record<string, string> => ({
  "pragma.ts": `
export const Reducer = defineArchetype("Reducer", { summary: "Pure projections.", ${archetype} });
export const Cart = defineObject({ id: "srn:obj:cart/cart", domain: "cart", states: { raw: "entry", stored: "minted" } });
export default defineEstate({ name: "acme" });
`,
  "apps/cart/pragma.ts": `export default defineService("acme-cart", { archetype: Reducer, owns: { objects: [Cart] } });`,
  "apps/cart/src/shell.ts": "export const now = () => Date.now();",
  ...files,
});

const PURE = 'ast: { purePaths: ["src/pure"] }';
const slugs = (files: Record<string, string>) => verifyVirtualRepo(files).errors.map((f) => `${f.slug}@${f.file}`);

describe("archetype purity rule", () => {
  // admits: algorithmic: each impure construct is a separate token shape (call chain, wildcard member, member access, import)
  test.each([
    ["Date.now()", "export const f = () => Date.now();"],
    ["Math.random()", "export const f = () => Math.random();"],
    ["fetch()", "export const f = () => fetch('/x');"],
    ["crypto.randomUUID()", "export const f = () => crypto.randomUUID();"],
    ["Effect.runPromise()", "export const f = (e: unknown) => Effect.runPromise(e);"],
    ["process.env", "export const f = () => process.env.KEY;"],
    ["node:fs import", "import { readFileSync } from 'node:fs';\nexport const f = () => readFileSync;"],
  ])("a declared pure module using %s is refused", (_n, src) => {
    expect(slugs(estate(PURE, { "apps/cart/src/pure/reduce.ts": src }))).toEqual(["arch-impure-call@apps/cart/src/pure/reduce.ts"]);
  });

  // admits: algorithmic: the rule is opt-in and path-scoped, so impurity outside purePaths or without the rule must stay legal
  test("impure code outside purePaths, or with no purePaths declared, is allowed", () => {
    const pure = { "apps/cart/src/pure/reduce.ts": "export const f = (a: number) => a + 1;" };
    expect(slugs(estate(PURE, pure))).toEqual([]);
    expect(slugs(estate('ast: { forbidImports: ["x"] }', { "apps/cart/src/pure/reduce.ts": "export const f = () => Date.now();" }))).toEqual([]);
  });

  // admits: algorithmic: a pure directory prefix must not match a sibling that merely shares the name prefix
  test("purePaths matches whole path segments only", () => {
    expect(slugs(estate(PURE, { "apps/cart/src/pure-shell/io.ts": "export const f = () => Date.now();" }))).toEqual([]);
  });

  // admits: algorithmic: forbidImpureCalls extends the default list per archetype
  test("forbidImpureCalls adds to the default list", () => {
    const rule = 'ast: { purePaths: ["src/pure"], forbidImpureCalls: ["Bun.write"] }';
    expect(slugs(estate(rule, { "apps/cart/src/pure/w.ts": "export const f = () => Bun.write('a', 'b');" }))).toEqual(["arch-impure-call@apps/cart/src/pure/w.ts"]);
  });
});

describe("calls are read inside template substitutions, and signatures are not calls", () => {
  const FILE = "apps/cart/src/pure/reduce.ts";
  const verdict = (src: string) => slugs(estate(PURE, { [FILE]: src }));

  // admits: boundary-io: the lexer keeps `${…}` inside one template token, so an impure use there must still be read
  test.each([
    ["a call", "export const f = () => `id-${Date.now()}`;"],
    ["a nested template", "export const f = (u: string) => `a${`b${fetch(u)}`}`;"],
    ["process.env", "export const f = () => `${process.env.KEY}`;"],
    ["a call in a method body", "export class C { at() { return `${Math.random()}`; } }"],
  ])("a substitution holding %s is refused", (_n, src) => {
    expect(verdict(src)).toEqual([`arch-impure-call@${FILE}`]);
  });

  // admits: algorithmic: a member signature has the shape `name(` and must be told apart from a call
  test.each([
    ["an interface method", "export interface C { fetch(req: Request): Response }"],
    ["a type literal method", "export type C = { fetch(req: Request): Response };"],
    ["a class method", "export class C { async fetch(r: Request): Promise<Response> { return new Response(r.url); } }"],
    ["an object method", "export default { fetch(r: Request) { return r; } };"],
  ])("%s named like an impure call is allowed", (_n, src) => {
    expect(verdict(src)).toEqual([]);
  });

  // admits: algorithmic: the same substitution pass feeds the forbidden-import rule
  test("a forbidden import inside a substitution is refused", () => {
    const res = slugs(estate('ast: { forbidImports: ["x"] }', { [FILE]: "export const f = () => `${require('x')}`;" }));
    expect(res).toEqual([`arch-import-forbidden@${FILE}`]);
  });
});

describe("pragma-dst-obligation@1 negative mutants", () => {
  const dst = (extra: string) => estate(`dst: ["value-conservation"], ${extra}`);

  // admits: boundary-io: runners read these fields off the emitted JSON, and the id must not change when they are added
  test("declared mutants and projection module ride on the obligation without changing its id", () => {
    const plain = verifyVirtualRepo(estate('dst: ["value-conservation"]')).obligations[0]!;
    const evidence = `dstEvidence: { "value-conservation": { negativeMutants: ["stepEarlyRelease", "initWithoutAdmissionWake"], projectionModule: "src/pure/reduce.ts" } }`;
    const res = verifyVirtualRepo({ ...dst(evidence), "apps/cart/src/pure/reduce.ts": "export const f = 1;" });
    expect(res.errors).toEqual([]);
    const o = res.obligations[0]!;
    expect(V2DstObligationSchema.parse(o)).toEqual(o);
    expect(o).toEqual({ ...plain, negativeMutants: ["initWithoutAdmissionWake", "stepEarlyRelease"], projectionModule: "apps/cart/src/pure/reduce.ts" });
    expect(o.obligationId).toBe(plain.obligationId);
  });

  // admits: algorithmic: a vacuously green pack is the failure; omitted, empty or unlisted kinds must each be refused
  test.each([
    ["an evidence entry with no mutants", 'dstEvidence: { "value-conservation": { negativeMutants: [] } }'],
    ["evidence that omits a declared kind", 'dstEvidence: { "private-field-non-interference": { negativeMutants: ["leak"] } }'],
  ])("%s is refused", (_n, evidence) => {
    expect(slugs(estate(`dst: ["value-conservation"], ${evidence}`))).toEqual(["dst-negative-mutants-missing@apps/cart/pragma.ts"]);
  });

  // admits: algorithmic: a projection pointer that names no source file would send the runner nowhere
  test("a projectionModule naming no source file is refused", () => {
    const res = dst('dstEvidence: { "value-conservation": { negativeMutants: ["m"], projectionModule: "src/pure/missing.ts" } }');
    expect(slugs(res)).toEqual(["dst-projection-missing@apps/cart/pragma.ts"]);
  });

  // admits: algorithmic: existing packs declare dst with no evidence, so the contract must stay opt-in until they migrate
  test("an archetype with dst and no dstEvidence stays clean", () => {
    expect(slugs(estate('dst: ["value-conservation"]'))).toEqual([]);
  });
});
