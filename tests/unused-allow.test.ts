import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { verifyVirtualRepo } from "../src/core/browser";
import type { GraphV1 } from "../src/contracts/index";
import { readAllows } from "../src/core/v2/read-file";

const BIN = join(import.meta.dir, "../bin/pragma.ts");
const ROOT = `
export const Loose = defineArchetype("Loose", { summary: "s", ast: { forbidImports: ["left-pad"] }, overrides: { mode: "warn-and-log" } });
export default defineService("a", { archetype: Loose });`;
const RAW = "export const send = (env: Env) => env.EVENTS.send({});\n";

interface Report { readonly ok: boolean; readonly findings: readonly { slug: string; tier: string; file: string; line: number; symbol: string }[] }

function lint(files: Record<string, string>, ...args: string[]): Report {
  const root = mkdtempSync(join(tmpdir(), "pragma-allow-"));
  try {
    for (const [path, text] of Object.entries({ "pragma.ts": ROOT, ...files })) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const run = Bun.spawnSync([process.execPath, BIN, "lint", root, "--json", ...args]);
    return JSON.parse(run.stdout.toString()) as Report;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const unused = (r: Report) => r.findings.filter((f) => f.slug === "pragma-allow-unused").map((f) => `${f.tier} ${f.file}:${f.line} ${f.symbol}`);

describe("an @pragma-allow that matches nothing", () => {
  // admits: integration: lint listed such a comment in neither findings nor overrides, for kernel slugs and the source scanner's own
  test("is a warning, and one that matches is not", () => {
    const r = lint({
      "src/used.ts": '// @pragma-allow arch-import-forbidden: migration\nimport pad from "left-pad";\n',
      "src/stale.ts": "// @pragma-allow arch-import-forbidden: migration\nexport const x = 1;\n",
      "src/typo.ts": "// @pragma-allow arch-import-forbiden: migration\nexport const y = 1;\n",
      "src/raw.ts": `// @pragma-allow boundary-raw-transport: governed\n${RAW}`,
      "src/raw-stale.ts": "// @pragma-allow boundary-raw-transport: governed\nexport const z = 1;\n",
    });
    expect(unused(r).sort()).toEqual([
      "warn src/raw-stale.ts:1 boundary-raw-transport",
      "warn src/stale.ts:1 arch-import-forbidden",
      "warn src/typo.ts:1 arch-import-forbiden",
    ]);
    expect(r.ok).toBe(true);
  });

  // admits: integration: --only narrows the source findings but not the comments, so every comment outside it looked unused
  test("is reported only inside --only", () => {
    const files = { "src/a/raw.ts": `// @pragma-allow boundary-raw-transport: governed\n${RAW}`, "src/b/x.ts": "export const x = 1;\n" };
    expect(unused(lint(files, "--only", "src/b"))).toEqual([]);
  });

  // admits: algorithmic: a run without an input skips the gates that need it, and their comments would be called unused
  test("is not judged by a run that skipped its gate", () => {
    const files = { "pragma.ts": ROOT, "src/a.ts": "// @pragma-allow arch-ast-rule-violation: legacy\n// @pragma-allow finance-anchor-frozen: legacy\n// @pragma-allow arch-import-forbidden: legacy\nexport const x = 1;\n" };
    const graph = { nodes: [], edges: [], transitions: [] } as unknown as GraphV1;
    const slugs = (opts: Parameters<typeof verifyVirtualRepo>[1]) => verifyVirtualRepo(files, opts).findings.map((f) => f.symbol);
    expect(slugs({})).toEqual([]);
    expect(slugs({ graph })).toEqual(["arch-ast-rule-violation", "arch-import-forbidden"]);
  });

  // admits: algorithmic: source held in a string was read as a waiver, so a snapshot of another repository would be reported
  test("is read from real comments only", () => {
    const line = "// @pragma-allow a-b: r";
    const at = (source: string) => readAllows(source, "x.ts").map((a) => a.line);
    expect(at(`const s = \`\n${line}\n\${f(1 ${line}\n)}\`;\nconst t = " ${line}";\n/*\n${line}\n*/\nf(); ${line}\r\n`)).toEqual([3, 9]);
    expect(at(`const open = "\n${line}\n`)).toEqual([2]);
  });
});
