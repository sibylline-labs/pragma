import { describe, expect, test } from "bun:test";
import type { V1Finding } from "../src/contracts/index";
import { parseV2Workspace } from "../src/core/v2/workspace";
import { waiveSourceFindings } from "../src/core/v2/verify/source-waiver";

const FILE = "src/outbox/queue-sink.ts";
const ALLOW = "// @pragma-allow boundary-raw-transport: implements the governed queue boundary\n";

const estate = (mode: "warn-and-log" | "deny", extra: Record<string, string> = {}) => ({
  "pragma.ts": `
export const Library = defineArchetype("Library", { summary: "A library.", overrides: { mode: "${mode}" } });
export const Lib = defineService("lib", { archetype: Library });
export default defineEstate({ name: "lib" });
`,
  [FILE]: `${ALLOW}await queue.sendBatch(messages);\n`,
  ...extra,
});

const finding = (over: Partial<V1Finding> = {}): V1Finding => ({
  gate: "G-Boundary", slug: "boundary-raw-transport", tier: "error", file: FILE, line: 2,
  symbol: "queue.sendBatch", message: "raw", fix: "wrap", ...over,
});

const run = (files: Record<string, string>, f = finding()) => waiveSourceFindings(parseV2Workspace(files), [f]);

describe("// @pragma-allow on boundary-raw-transport", () => {
  // admits: algorithmic: the downgrade a library's own boundary implementation relies on
  test("downgrades to a warning and records the override", () => {
    const res = run(estate("warn-and-log"));
    expect(res.findings.map((f) => f.tier)).toEqual(["warn"]);
    expect(res.overrides).toEqual([expect.objectContaining({ service: "lib", file: FILE, line: 1, honoured: true })]);
  });

  // admits: algorithmic: a deny archetype must not be waivable from a source comment
  test("is refused, and recorded, where overrides are denied", () => {
    const res = run(estate("deny"));
    expect(res.findings.map((f) => f.tier)).toEqual(["error"]);
    expect(res.overrides).toEqual([expect.objectContaining({ honoured: false })]);
  });

  // admits: algorithmic: a deny zone holds even when the service would allow
  test("is refused inside a zone that denies overrides", () => {
    const res = run(estate("warn-and-log", {
      "src/outbox/pragma.ts": `
export const Sealed = defineZoneArchetype("Sealed", { summary: "Sealed." });
export default defineZone("sealed", { archetype: Sealed });
`,
    }));
    expect(res.findings.map((f) => f.tier)).toEqual(["error"]);
  });

  // admits: algorithmic: fail closed: no owning service, another slug, or a distant comment waives nothing
  test("waives nothing without an owner, for another slug, or away from the line", () => {
    const unowned = run({ [FILE]: `${ALLOW}await queue.sendBatch(messages);\n` });
    const other = run(estate("warn-and-log"), finding({ slug: "boundary-type-missing" }));
    const far = run(estate("warn-and-log"), finding({ line: 5 }));
    for (const res of [unowned, other, far]) expect(res.findings.map((f) => f.tier)).toEqual(["error"]);
  });
});
