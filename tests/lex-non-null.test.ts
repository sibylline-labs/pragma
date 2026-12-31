import { describe, expect, test } from "bun:test";
import { lexTs } from "../src/core/parse/lex";

const hasRegex = (src: string) => lexTs(src)?.some((t) => t.kind === "regex");

describe("lexTs reads a TypeScript non-null assertion as postfix", () => {
  // admits: algorithmic: `!` after an operand is postfix, so the `/` after it divides instead of opening a regex that fails the file as unreadable
  test.each([
    ["index access", "const a = Math.floor(px[i]! / CELL);"],
    ["identifier", "const a = x! / 2;"],
    ["call result", "const a = fn()! / y;"],
    ["this member", "const a = this.n! / 2;"],
    ["string literal", "const a = 'k'! / 2;"],
    ["number literal", "const a = 4! / 2;"],
  ])("%s: division after `!` lexes with no regex token", (_n, src) => {
    expect(lexTs(src)).not.toBeNull();
    expect(hasRegex(src)).toBe(false);
  });

  // admits: algorithmic: prefix negation must keep opening a regex literal
  test.each([
    ["after assignment", "const a = !/foo/.test(x);"],
    ["after return", "function f() { return !/foo/.test(x); }"],
    ["after open paren", "if (!/foo/.test(x)) {}"],
    ["after typeof-like word", "const a = typeof !/foo/;"],
  ])("%s: prefix `!` still allows a regex literal", (_n, src) => {
    expect(hasRegex(src)).toBe(true);
  });
});
