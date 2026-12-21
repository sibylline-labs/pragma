import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const BIN_PATH = join(REPO_ROOT, "bin/pragma.ts");
const CORPUS_PATH = join(REPO_ROOT, "tests/fixtures/golden-0.8.0/corpus.jsonl");

interface CorpusEntry {
  readonly id: string;
  readonly args: readonly string[];
  readonly normalize: "none" | "graph-json" | "html";
  readonly snapshot: string;
  readonly exitCode: number;
}

const CORPUS: CorpusEntry[] = readFileSync(CORPUS_PATH, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line) as CorpusEntry);

function normalizeGraphJson(raw: string): string {
  const obj = JSON.parse(raw) as {
    generated_at?: string;
    nodes?: Array<{ declarations?: Array<{ derived_at?: string; commit_sha?: string }> }>;
    edges?: Array<{ declarations?: Array<{ derived_at?: string; commit_sha?: string }> }>;
  };
  obj.generated_at = "2026-01-01T00:00:00.000Z";
  for (const list of [obj.nodes ?? [], obj.edges ?? []]) {
    for (const item of list) {
      for (const d of item.declarations ?? []) {
        if ("derived_at" in d) d.derived_at = "2026-01-01T00:00:00.000Z";
        if ("commit_sha" in d) d.commit_sha = "0000000000000000000000000000000000000000";
      }
    }
  }
  return `${JSON.stringify(obj, null, 2)}\n`;
}

function normalizeHtml(raw: string): string {
  // Bun 1.4 escapes non-ASCII code points inside embedded JS strings as \uXXXX while Bun 1.5 keeps raw UTF-8;
  // leave ASCII escapes (\u003c etc.) untouched so XSS escaping remains asserted verbatim.
  return raw.replace(/\\u([0-9A-Fa-f]{4})/g, (m, hex: string) => {
    const cp = Number.parseInt(hex, 16);
    return cp >= 0x80 ? String.fromCharCode(cp) : m;
  });
}

function runPragma(args: readonly string[]): { code: number; stdout: string; stderr: string } {
  const env = { ...process.env };
  delete env.BUN_CONFIG_VERBOSE_FETCH;
  const r = spawnSync("bun", ["--no-env-file", "--config=/dev/null", BIN_PATH, ...args], {
    cwd: REPO_ROOT,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

describe("golden 0.8.0 CLI output-contract snapshots", () => {
  // admits: boundary-io: spawns real bin/pragma.ts subprocess across graph (json|mermaid|html), diff (text|json|mermaid|html), and lint (--format json) to pin incumbent 0.8.0 output contracts
  test.each(CORPUS.map((entry) => [entry.id, entry] as const))(
    "matches golden 0.8.0 snapshot for %s",
    (_id, entry) => {
      const res = runPragma(entry.args);
      expect(res.code, res.stderr).toBe(entry.exitCode);
      const actual =
        entry.normalize === "graph-json"
          ? normalizeGraphJson(res.stdout)
          : entry.normalize === "html"
            ? normalizeHtml(res.stdout)
            : res.stdout;
      const expectedRaw = readFileSync(join(REPO_ROOT, entry.snapshot), "utf8");
      const expected = entry.normalize === "html" ? normalizeHtml(expectedRaw) : expectedRaw;
      expect(actual).toBe(expected);
    },
  );
});
