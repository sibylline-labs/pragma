import { describe, expect, test } from "bun:test";
import { verifyVirtualRepo } from "../src/core/browser";
import { readAllows } from "../src/core/v2/read-file";
import { archWith } from "./support/arch-estate";

const RULE = "@sibylline-labs/pragma/rules/sec-raw-sql-interpolation.yml";
const PY = "apps/checks/src/pay.py";
const hit = (line: number) => ({ rule: RULE, ruleId: "sec-raw-sql-interpolation", file: PY, line, message: "raw SQL interpolation" });
const URLOPEN = "import urllib.request\n";

const DENY_WORKER = `export const DenyWorker = defineArchetype("DenyWorker", {
  summary: "Refuses overrides.",
  ast: { astGrepRules: ["${RULE}"] },
  overrides: { mode: "deny" },
});
export default defineEstate`;

function run(source: string, deny = false) {
  const files = archWith(deny
    ? { "pragma.ts": [["export default defineEstate", DENY_WORKER]], "apps/checks/pragma.ts": [["archetype: DomainWorker", "archetype: DenyWorker"]], [PY]: source }
    : { [PY]: source });
  return verifyVirtualRepo(files, { astGrepHits: [hit(3)] });
}

describe("# @pragma-allow in Python sources", () => {
  // admits: algorithmic: the Python comment form must downgrade a finding exactly as the `//` form does for TS
  test("waives a finding under warn-and-log and records the override", () => {
    const res = run(`${URLOPEN}# @pragma-allow arch-ast-rule-violation: migration probe\nurllib.request.urlopen(u)\n`);
    expect(res.errors).toEqual([]);
    expect(res.overrides).toEqual([expect.objectContaining({ slug: "arch-ast-rule-violation", file: PY, honoured: true })]);
  });

  // admits: algorithmic: a deny archetype must refuse the Python comment, not silently honour it
  test("is refused, and recorded, where the archetype denies overrides", () => {
    const res = run(`${URLOPEN}# @pragma-allow arch-ast-rule-violation: migration probe\nurllib.request.urlopen(u)\n`, true);
    expect(res.errors.map((f) => f.slug)).toEqual(["arch-ast-rule-violation"]);
    expect(res.overrides).toEqual([expect.objectContaining({ honoured: false })]);
  });

  // admits: algorithmic: false positives, a marker inside a string or a reasonless marker must not waive anything
  test("a string literal, a missing reason or a different slug waives nothing", () => {
    for (const line of [
      's = "# @pragma-allow arch-ast-rule-violation: nope"',
      "# @pragma-allow arch-ast-rule-violation",
      "# @pragma-allow arch-wrapper-required: wrong slug",
    ]) {
      const res = run(`${URLOPEN}${line}\nurllib.request.urlopen(u)\n`);
      expect(res.errors.map((f) => f.slug)).toEqual(["arch-ast-rule-violation"]);
      expect(res.overrides).toEqual([]);
    }
  });

  // admits: algorithmic: `//` is not a Python comment, and `#` is not a TS one
  test("each language reads only its own comment marker", () => {
    expect(readAllows("// @pragma-allow a-b: r\n", "x.py")).toEqual([]);
    expect(readAllows("# @pragma-allow a-b: r\n", "x.ts")).toEqual([]);
    expect(readAllows("x = 1  # @pragma-allow a-b: r\n", "x.py")).toEqual([{ slug: "a-b", reason: "r", file: "x.py", line: 1 }]);
  });
});
