import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ALL_ERROR_SLUGS } from "../../src/contracts/errors";
import { scan } from "../../scripts/scrub-check";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const MAX_SRC_LINES = 300;

function listFiles(dir: string, suffix: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.endsWith(suffix))
    .map((f) => f.replace(/\\/g, "/"))
    .sort();
}

describe("repository layout, error-doc parity, and public hygiene", () => {
  // admits: integration: verifies <= 300 LOC ceiling per src/ module and plane-separated src/ root
  test("enforces <= 300 LOC per src/ file and strict plane directory structure", () => {
    const srcDir = join(REPO_ROOT, "src");
    const rootEntries = readdirSync(srcDir, { withFileTypes: true }).map((e) => e.name).sort();
    expect(rootEntries).toEqual(["cli", "contracts", "core", "index.ts", "io"]);

    const oversized: string[] = [];
    for (const rel of listFiles(srcDir, ".ts")) {
      const lines = readFileSync(join(srcDir, rel), "utf8").split("\n").length;
      if (lines > MAX_SRC_LINES) oversized.push(`src/${rel}: ${lines} lines (max ${MAX_SRC_LINES})`);
    }
    expect(oversized).toEqual([]);
  });

  // admits: integration: enforces 1:1 parity between ALL_ERROR_SLUGS in src/contracts/errors.ts and ### <slug> headings in docs/ERRORS.md
  test("maintains 1:1 parity between ALL_ERROR_SLUGS and docs/ERRORS.md headings", () => {
    const docsText = readFileSync(join(REPO_ROOT, "docs/ERRORS.md"), "utf8");
    const headings = [...docsText.matchAll(/^### ([a-z0-9-]+)\s*$/gm)].map((m) => m[1]!).sort();
    const expected: string[] = [...new Set<string>(ALL_ERROR_SLUGS)].sort();

    const missingInDocs = expected.filter((s) => !headings.includes(s));
    const extraInDocs = headings.filter((h) => !expected.includes(h));
    expect(missingInDocs).toEqual([]);
    expect(extraInDocs).toEqual([]);
  });

  // admits: integration: proves scrub-check catches private tracker keys, internal URLs, and token shapes while passing public repo prose
  test("scrub-check catches synthetic private leaks and passes public repo conventions", () => {
    const fakeTracker = ["X", "Y", "Z", "-999"].join("");
    const fakeToken = ["ghp", "_", "a".repeat(36)].join("");
    const fakeWorkspace = ["https://", "linear", ".app/team/issue"].join("");
    const hits = scan("README.md", `See ${fakeTracker} and ${fakeToken} at ${fakeWorkspace}`);
    expect(hits.map((h) => h.rule).sort()).toEqual(["token-shaped", "tracker-label", "tracker-workspace"]);

    const orgLabel = ["Sibyl", "line Labs"].join("");
    const contactMail = ["security@", "sibyl", "line.group"].join("");
    const clean = scan("README.md", `MIT licensed by ${orgLabel} (@sibylline-labs/pragma). Contact ${contactMail}.`);
    expect(clean).toEqual([]);
  });
});
