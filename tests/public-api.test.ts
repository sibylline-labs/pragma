import { resolve } from "node:path";
import { expect, test } from "bun:test";
import ts from "typescript";
import pkg from "../package.json";

const ROOT = resolve(import.meta.dir, "..");
const SRC = resolve(ROOT, "src") + "/";

const entries = Object.entries(pkg.exports as Record<string, string>);

function surface(entry: string) {
  const options: ts.CompilerOptions = {
    noEmit: true, strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: ["bun-types"],
  };
  const file = resolve(ROOT, entry);
  const program = ts.createProgram([file], options);
  const checker = program.getTypeChecker();
  const mod = checker.getSymbolAtLocation(program.getSourceFile(file)!);
  return (mod ? checker.getExportsOfModule(mod) : []).map((symbol) => {
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const decls = target.declarations ?? [];
    return {
      name: symbol.name,
      files: decls.map((d) => d.getSourceFile().fileName),
      tags: [...symbol.getJsDocTags(checker), ...target.getJsDocTags(checker)].map((t) => t.name),
    };
  });
}

// admits: a re-export of a test/script helper or an `@internal`/`@unstable` symbol from a published entry ships it to consumers; only the declaration graph shows it.
test.each(entries)("export %s exposes no internal or unstable declaration", (_key, entry) => {
  const exported = surface(entry);
  expect(exported.length).toBeGreaterThan(0);
  const leaks = exported.flatMap((e) => [
    ...e.files.filter((f) => !f.startsWith(SRC)).map((f) => `${e.name}: declared outside src/ (${f})`),
    ...e.tags.filter((t) => t === "internal" || t === "unstable" || t === "alpha").map((t) => `${e.name}: @${t}`),
    ...(e.name.startsWith("_") && e.name !== "_tag" ? [`${e.name}: underscore-prefixed export`] : []),
  ]);
  expect(leaks).toEqual([]);
});

// admits: `./v1*` aliases drifting from their canonical entry breaks consumers pinned to the alias.
test("v1 aliases export exactly the names of their canonical entries", () => {
  const names = (entry: string) => surface(entry).map((e) => e.name).sort();
  const map = pkg.exports as Record<string, string>;
  expect(names(map["./v1/contracts"]!)).toEqual(names(map["./contracts"]!));
  expect(names(map["./v1/io"]!)).toEqual(names(map["./io"]!));
});
