import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { ALL_ERROR_SLUGS } from "../src/contracts/errors";

const REPO_ROOT = resolve(import.meta.dir, "..");
const SKILL_DIR = join(REPO_ROOT, "skills/pragma");
const SKILL_MD = join(SKILL_DIR, "SKILL.md");

describe("standalone pragma agent skill", () => {
  // admits: integration: verifies skills/pragma/SKILL.md frontmatter, <200 line budget, and resolved reference links
  test("has valid SKILL.md frontmatter, stays concise, and resolves all reference links", () => {
    expect(existsSync(SKILL_MD)).toBe(true);
    const content = readFileSync(SKILL_MD, "utf8");
    const lines = content.split("\n");
    expect(lines.length).toBeLessThan(200);

    const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(content);
    expect(fmMatch).not.toBeNull();
    const frontmatter = parseYaml(fmMatch![1]!) as { name?: unknown; description?: unknown };
    expect(frontmatter.name).toBe("pragma");
    expect(typeof frontmatter.description).toBe("string");
    expect((frontmatter.description as string).trim().length).toBeGreaterThan(20);

    const linkMatches = [...content.matchAll(/\[[^\]]+\]\((references\/[^)#]+)\)/g)];
    expect(linkMatches.length).toBeGreaterThanOrEqual(3);
    for (const m of linkMatches) {
      const target = resolve(SKILL_DIR, m[1]!);
      expect(existsSync(target)).toBe(true);
    }
  });

  // admits: integration: verifies skills/pragma/references/findings.md covers every diagnostic slug in ALL_ERROR_SLUGS
  test("documents every error and finding slug in references/findings.md", () => {
    const findingsText = readFileSync(join(SKILL_DIR, "references/findings.md"), "utf8");
    const missing = [...new Set<string>(ALL_ERROR_SLUGS)].filter((slug) => !findingsText.includes(`\`${slug}\``));
    expect(missing).toEqual([]);
  });

  // admits: integration: verifies npm tarball includes skills/pragma/SKILL.md and reference docs via npm pack --dry-run
  test("includes skills/pragma files in npm pack tarball", () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { files?: string[] };
    expect(pkg.files).toContain("skills/");

    const pack = spawnSync("npm", ["pack", "--dry-run", "--json"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(pack.status).toBe(0);
    const parsed = JSON.parse(pack.stdout) as Array<{ files: Array<{ path: string }> }>;
    const paths = new Set(parsed[0]?.files.map((f) => f.path) ?? []);
    expect(paths.has("skills/pragma/SKILL.md")).toBe(true);
    expect(paths.has("skills/pragma/references/authoring.md")).toBe(true);
    expect(paths.has("skills/pragma/references/boundaries.md")).toBe(true);
    expect(paths.has("skills/pragma/references/findings.md")).toBe(true);
  });
});
