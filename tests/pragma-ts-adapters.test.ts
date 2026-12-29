import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { verifyV2, verifyVirtualRepo } from "../src/core/browser";
import { loadV2Workspace } from "../src/io/index";
import { ACME_ESTATE, acmeWith } from "./support/acme-estate";

const REPO_ROOT = resolve(import.meta.dir, "..");
const SLOW = 60_000;
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function write(root: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
}

function repo(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "pragma-ts-"));
  dirs.push(root);
  write(root, files);
  return root;
}

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", ["-c", "user.email=ci@example.com", "-c", "user.name=CI", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
};

function pragma(...args: string[]) {
  const { BUN_CONFIG_VERBOSE_FETCH: _, ...env } = process.env;
  const r = spawnSync("bun", ["--no-env-file", "bin/pragma.ts", ...args], { cwd: REPO_ROOT, env, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("browser entry", () => {
  // admits: boundary-io: a transitive import can pull a Node or Bun API into the bundle, which no per-file lint sees; the bundle is also run with those globals removed
  test("bundles without Node or Bun APIs and checks nine services within 200 ms", async () => {
    const built = await Bun.build({ entrypoints: [join(REPO_ROOT, "src/core/browser.ts")], target: "browser", external: ["node:*"] });
    expect(built.success).toBe(true);
    const code = await built.outputs[0]!.text();
    expect(code).not.toMatch(/["']node:|\brequire\(|\bBun\.|\bprocess\./);

    const out = repo({ "bundle.mjs": code });
    const { verifyVirtualRepo: bundled } = (await import(join(out, "bundle.mjs"))) as { verifyVirtualRepo: typeof verifyVirtualRepo };
    const started = performance.now();
    const res = bundled(ACME_ESTATE);
    expect(performance.now() - started).toBeLessThan(200);
    expect(res.findings).toEqual([]);
    expect(res.obligations.length).toBe(2);
  }, SLOW);

  // admits: boundary-io: the disk walker filters and reads on its own, so it could disagree with the in-memory entry
  test("reads a repository the same way from disk and from memory", () => {
    const files = acmeWith({
      "apps/checks/pragma.yaml": "service: acme-checks",
      "node_modules/x/eris.yaml": "service: x",
      "tests/fixtures/pragma.yaml": "service: fixture",
      "apps/scoring/wrangler.jsonc": [["PlayersInbox", "PlayersPublic"]],
    });
    const nowMs = 0;
    const fromDisk = verifyV2(loadV2Workspace(repo(files)), { nowMs });
    expect(fromDisk).toEqual(verifyVirtualRepo(files, { nowMs }));
    expect(fromDisk.errors.map((f) => f.slug).sort()).toEqual(["arch-entrypoint-caller-denied", "yaml-manifest-deprecated"]);
  });
});

describe("CLI", () => {
  // admits: integration: runs the real binary so exit codes, JSON fields and the base checkout are covered together
  test("lint, check and graph act on kernel findings and leftover YAML", () => {
    // Door clients have no source here, so they are removed rather than reported stale.
    const noDoorClients = (path: string) => ACME_ESTATE[path]!.replace(/\n  clients: \{[\s\S]*?\n  \},|\n  clients: \{ inbox:[^\n]*\},/, "");
    const root = repo({
      ...ACME_ESTATE, "apps/checks/eris.yaml": "service: acme-checks",
      "apps/gateway/pragma.ts": noDoorClients("apps/gateway/pragma.ts"), "apps/scoring/pragma.ts": noDoorClients("apps/scoring/pragma.ts"),
    });
    git(root, "init", "-q", "-b", "main");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "base");

    // YAML refuses everywhere on head.
    const yaml = pragma("lint", root, "--json");
    expect(yaml.code, yaml.err).toBe(1);
    expect(JSON.parse(yaml.out).findings.map((f: { slug: string }) => f.slug)).toEqual(["yaml-manifest-deprecated"]);
    const graph = pragma("graph", root);
    expect(graph.code).toBe(2);
    expect(graph.err).toContain("yaml-manifest-deprecated");

    // A change that removes it passes against a base that still has it.
    rmSync(join(root, "apps/checks/eris.yaml"));
    const clean = pragma("lint", root, "--json");
    expect(clean.code, clean.out).toBe(0);
    expect(JSON.parse(clean.out)).toMatchObject({ ok: true, findings: [], overrides: [], obligations: [{ service: "acme-cards" }, { service: "acme-orders" }] });
    const check = pragma("check", "--base", "HEAD", "--cwd", root, "--json");
    expect(check.code, check.out + check.err).toBe(0);
    expect(JSON.parse(check.out).obligations.length).toBe(2);

    // Widening authority blocks check, not lint.
    write(root, { "apps/orders/pragma.ts": ACME_ESTATE["apps/orders/pragma.ts"]!.replace(', "merchant"', "") });
    expect(pragma("lint", root).code).toBe(0);
    const widened = pragma("check", "--base", "HEAD", "--cwd", root);
    expect(widened.code).toBe(1);
    expect(widened.out).toContain("finance-authority-widened");
  }, SLOW);
});
