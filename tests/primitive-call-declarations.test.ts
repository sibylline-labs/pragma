import { describe, expect, test } from "bun:test";
import { findPrimitiveCalls } from "../src/core/parse/expr-eval";
import { lexTs } from "../src/core/parse/lex";

const NAMES = new Set(["verifier", "defineClient", "emitState"]);
const found = (source: string): readonly string[] => findPrimitiveCalls(lexTs(source)!, NAMES).map((c) => c.callee);

describe("primitive calls and declarations", () => {
  // admits: algorithmic: a call in expression position is read as a declaration and its rules never run
  test.each([
    [`ok ? emitState("a") : null`, ["emitState"]],
    [`ok ? null : emitState("a")`, ["emitState"]],
    [`ok ? defineClient({}) : defineClient({})`, ["defineClient", "defineClient"]],
    [`ok ? verifier("x")(check) : null`, ["verifier"]],
    [`ok ? null : verifier<State>("x")`, ["verifier"]],
    [`const o = { k: ok ? emitState("a") : other };`, ["emitState"]],
    [`switch (x) { case emitState("a"): break; }`, ["emitState"]],
  ])("finds the call in %s", (source, callees) => {
    expect(found(source)).toEqual(callees);
  });

  // admits: algorithmic: a declared function or member name is reported as a call
  test.each([
    `function emitState(a: string): void {}`,
    `declare function defineClient<T>(spec: T): T;`,
    `interface I { emitState(a: string): void }`,
    `type T = { verifier(a: string): void; defineClient(b: number): void };`,
    `class C { emitState(a: string): void { this.a = a; } }`,
    `const o = { emitState(a) { return a; } };`,
    `const o = { async emitState(a): Promise<void> {} };`,
    `let v: typeof emitState;`,
  ])("skips the declaration in %s", (source) => {
    expect(found(source)).toEqual([]);
  });
});
