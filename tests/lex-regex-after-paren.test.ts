import { describe, expect, test } from "bun:test";
import { lexTs } from "../src/core/parse/lex";

const regexes = (src: string) => lexTs(src)?.filter((t) => t.kind === "regex").map((t) => t.value);

describe("lexTs reads a slash after a closing parenthesis", () => {
  // admits: algorithmic: a regex after a statement head read as division, so a quote in it left the whole file unreadable
  test.each([
    "if (ok) /it's/.test(x);",
    "if (f(a) && (b)) /it's/.test(x);",
    "while (next()) /it's/.exec(x);",
    "for (const x of xs) /it's/.exec(x);",
    "for await (const x of xs) /it's/.exec(x);",
    "if (ok) !/it's/.test(x) && go();",
    "const a = `${run(() => { if (ok) /it's/.test(x); })}`;",
  ])("a regex: %s", (src) => {
    const found = src.startsWith("const a = `") ? lexTs(src)?.flatMap((t) => t.subs?.flat() ?? []).filter((t) => t.kind === "regex").map((t) => t.value) : regexes(src);
    expect(found).toEqual(["/it's/"]);
  });

  // admits: algorithmic: a division read as a regex swallows the code after it
  test.each([
    "while ((lo + hi) / 2 < t / 2) go();",
    "if ((a + b) / 2 > c && d / e) go();",
    "const a = f(x) / 2 / n;",
    "const a = xs.with(0, 1) / 2 / n;",
    "const a = q?.if(x) / 2 / n;",
    "const a = this.#for(x) / 2 / n;",
    "const a = await (total) / 2 / n;",
    "const a = f(x)! / 2 / n;",
  ])("a division: %s", (src) => {
    expect(regexes(src)).toEqual([]);
  });

  // admits: algorithmic: `<` shares the flag with `/`, so JSX and a cast after a head are read by the same path
  test("JSX and a cast after a statement head stay readable", () => {
    expect(lexTs("if (ok) <Row id={a}>it's</Row>;\nconst b = 1;", "a.tsx")?.at(-2)?.value).toBe("1");
    expect(lexTs("if (ok) <Foo>bar.run('x');")?.some((t) => t.kind === "string")).toBe(true);
  });
});
