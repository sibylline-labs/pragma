import { describe, expect, test } from "bun:test";
import { lexTs } from "../src/core/parse/lex";

const kinds = (src: string) => lexTs(src)?.map((t) => `${t.kind}:${t.value}`) ?? null;

describe("lexTs reads ordinary one-line JSX", () => {
  // admits: algorithmic: a closing tag or self-close slash must not open a regex that swallows the rest of the line
  test.each([
    ["closing tag", "const a = <b>hi</b>;"],
    ["self-closing", "const a = <Input />;"],
    ["self-closing after attribute expression", "const a = <Input v={x} />;"],
    ["closing tag after expression child", "const a = <span>{x}</span>;"],
    ["fragment", "const a = <>x</>;"],
    ["nested", "const a = <ul><li>a</li><li>{b}</li></ul>;"],
  ])("%s lexes with no regex token and balanced brackets", (_n, src) => {
    const toks = lexTs(src);
    expect(toks).not.toBeNull();
    expect(toks!.some((t) => t.kind === "regex")).toBe(false);
    expect(toks!.at(-1)).toMatchObject({ kind: "punct", value: ";" });
  });

  // admits: algorithmic: an apostrophe or quote in JSX text must not open a string that fails the file as unreadable
  test("apostrophes and quotes in JSX text are text", () => {
    const toks = lexTs(`const a = <p>don't "stop"</p>;\nconst b = 1;`);
    expect(toks).not.toBeNull();
    expect(toks!.some((t) => t.kind === "string")).toBe(false);
    expect(toks!.at(-1)).toMatchObject({ kind: "punct", value: ";", line: 2 });
  });

  // admits: algorithmic: braces and attribute strings inside tags still lex as code, so calls in JSX stay visible
  test("code inside attributes and child expressions is still tokenised", () => {
    const toks = kinds(`const a = <A on={() => f("x")} b='y'>{g(1)}</A>;`)!;
    expect(toks).toContain("ident:f");
    expect(toks).toContain("string:x");
    expect(toks).toContain("string:y");
    expect(toks).toContain("ident:g");
  });

  // admits: algorithmic: the `>` that closes a tag's type arguments does not close the tag
  test.each([
    ["in expression position", "const a = <Chip<Kind> on={() => f(1)} />;"],
    ["as a child", "const a = <p>it's <Chip<Map<K, V>> on={() => f(1)} /> don't</p>;"],
  ])("type arguments on a component tag: %s", (_n, src) => {
    const toks = lexTs(src);
    expect(toks?.some((t) => t.value === "f")).toBe(true);
    expect(toks!.some((t) => t.kind === "string")).toBe(false);
    expect(toks!.at(-1)).toMatchObject({ kind: "punct", value: ";" });
  });

  // admits: algorithmic: a cast to a generic type opens the same way as a generic tag but has no closing tag
  test("a cast to a nested generic type is not a tag", () => {
    expect(kinds("const a = <Map<K, V>>v;\nconst b = 'x';")).toContain("string:x");
    expect(kinds("const a = <Map<K, V>>v;\nconst b = 'x';\n// closes </div>\n")).toContain("string:x");
  });

  // admits: algorithmic: the same characters are a tag in a .tsx file, where casts are not allowed
  test("a generic tag with no attributes is a tag in a .tsx file", () => {
    const toks = lexTs("const a = <Chip<Kind>>don't</Chip>;", "a.tsx");
    expect(toks!.some((t) => t.kind === "string")).toBe(false);
    expect(toks!.at(-1)).toMatchObject({ kind: "punct", value: ";" });
  });

  // admits: algorithmic: line numbers after multi-line JSX text must stay correct for findings
  test("tracks lines across multi-line JSX children", () => {
    const toks = lexTs(`const a = (\n  <div>\n    it's\n    <b>x</b>\n  </div>\n);\nconst c = 1;`)!;
    expect(toks.find((t) => t.value === "c")?.line).toBe(7);
  });
});

describe("lexTs keeps real JS/TS slashes", () => {
  // admits: algorithmic: the JSX fix must not stop regex literals being recognised in expression position
  test.each([
    ["after paren", "x.replace(/>/g, '');", "regex:/>/g"],
    ["after assignment", "const r = /a<b>c/i;", "regex:/a<b>c/i"],
    ["after return", "function f() { return /<\\/b>/.test(s); }", "regex:/<\\/b>/"],
  ])("regex literal %s", (_n, src, want) => {
    expect(kinds(src)).toContain(want);
  });

  // admits: algorithmic: comparison and generic-arrow `<` must not be mistaken for a JSX tag
  test("comparisons and generic arrows are not JSX", () => {
    const toks = kinds("const f = <T>(x: T) => x;\nconst r = a < b;\nconst s = 'it' + a<b>c;")!;
    expect(toks).not.toBeNull();
    expect(toks).toContain("string:it");
  });

  // admits: algorithmic: unbalanced input still fails closed
  test("an unterminated string or JSX text quote still fails closed", () => {
    expect(lexTs("const a = 'open")).toBeNull();
    expect(lexTs("const a = <p>don't</p>;\nconst b = 'open;")).toBeNull();
  });
});
