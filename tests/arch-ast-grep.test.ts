import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { astGrepPlan, verifyV2 } from "../src/core/index";
import { loadV2Workspace, scanAstGrep } from "../src/io/index";
import { archWith } from "./support/arch-estate";

const REPO_ROOT = resolve(import.meta.dir, "..");
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const GOOD = "export const ok = (presented: string, env: Env) => verifySharedSecret(presented, env.WEBHOOK_SECRET);\nexport const q = (id: string) => db.query(\"SELECT id FROM items WHERE id = $1\", [id]);\nexport const hi = (name: string) => `hello ${name}`;";
const BAD_SECRET = "export const bad = (presented: string, env: Env) => presented === env.WEBHOOK_SECRET;";
const CORS_ORIGIN = "access-control-allow-origin";
const GOOD_CORS = `export const allow = (headers: Headers, origin: RegisteredOrigin) => headers.set("${CORS_ORIGIN}", origin);\nexport const drop = (headers: Headers) => headers.delete("${CORS_ORIGIN}");\nexport const seen = (headers: Headers) => headers.get("${CORS_ORIGIN}");`;
const WILDCARDS = [`headers.set("${CORS_ORIGIN}", "*");`, "app.use(cors());", 'app.use(cors({ origin: "*" }));'];
const REFLECT = `headers.set("${CORS_ORIGIN}", request.headers.get("origin"));`;
const BAD_SQL = "export const q = (col: string) => db.all(`SELECT id FROM items ORDER BY ${col}`);";

function repo(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "pragma-astgrep-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

function pragma(env: NodeJS.ProcessEnv, ...args: string[]) {
  const { BUN_CONFIG_VERBOSE_FETCH: _, ...rest } = env;
  const r = spawnSync(process.execPath, ["--no-env-file", "bin/pragma.ts", ...args], { cwd: REPO_ROOT, env: rest, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const lint = (root: string) => pragma(process.env, "lint", root, "--json");
const findings = (out: string): string[] =>
  (JSON.parse(out).findings as { service?: string; slug: string; file: string; line: number }[])
    // The estate names its calls but not what they send, and has no verifier. The reconciliation finding and
    // the graph gates' findings (which carry no `service`) are therefore not what these tests are about.
    .filter((f) => f.service !== undefined && f.slug !== "arch-declaration-stale")
    .map((f) => `${f.service}:${f.slug}:${f.file}:${f.line}`);

describe("archetype ast-grep rules", () => {
  // admits: algorithmic: only archetypes that list a rule are scanned, and each scan names the service directory
  test("the scan list covers the pack's rules for the archetypes that list one", () => {
    const scans = astGrepPlan(loadV2Workspace(repo(archWith({}))));
    const services = [...new Set(scans.map((s) => s.service))].sort();
    expect(services).toEqual(["olympus-accounts", "olympus-checks", "olympus-gateway", "olympus-golfer", "olympus-scoring"]);
    expect(scans.filter((s) => s.service === "olympus-gateway").map((s) => s.rule)).toEqual([
      "@sibylline-labs/pragma/rules/sec-no-wildcard-cors.yml",
      "@sibylline-labs/pragma/rules/sec-no-unvalidated-origin-reflect.yml",
    ]);
    expect(scans.filter((s) => s.service === "olympus-checks").map((s) => s.rule)).toEqual([
      "@sibylline-labs/pragma/rules/sec-empty-secret-compare.yml",
      "@sibylline-labs/pragma/rules/sec-raw-sql-interpolation.yml",
    ]);
  });

  // admits: boundary-io: runs the real ast-grep binary and the real CLI, so rule paths, cwd globs, hit lines and exit codes are covered together
  test("lint reports a secret compare and raw SQL, and passes safe code, tests and other archetypes", () => {
    const root = repo(archWith({
      "apps/checks/src/good.ts": GOOD,
      "apps/checks/src/auth.ts": `\n${BAD_SECRET}`,
      "apps/checks/src/db.ts": BAD_SQL,
      "apps/checks/test/auth.ts": BAD_SECRET,
      "apps/agents/src/auth.ts": BAD_SECRET,
    }));
    const res = lint(root);
    expect(res.code, res.out + res.err).toBe(1);
    expect(findings(res.out)).toEqual([
      "olympus-checks:arch-ast-rule-violation:apps/checks/src/auth.ts:2",
      "olympus-checks:arch-ast-rule-violation:apps/checks/src/db.ts:1",
    ]);
    expect(findings(lint(repo(archWith({ "apps/checks/src/good.ts": GOOD }))).out)).toEqual([]);
  }, 60_000);

  // admits: boundary-io: the pack's wiring, rule paths and the `.tsx` document must all reach the real binary
  test("lint reports wildcard and reflected CORS on an EdgeGateway in .ts and .tsx, and passes a RegisteredOrigin write", () => {
    for (const ext of ["ts", "tsx"]) {
      const bad = Object.fromEntries([...WILDCARDS, REFLECT].map((line, i) => [`apps/gateway/src/bad${i}.${ext}`, line]));
      const res = lint(repo(archWith({ ...bad, [`apps/gateway/src/good.${ext}`]: GOOD_CORS })));
      expect(res.code, res.out + res.err).toBe(1);
      const files = findings(res.out).map((f) => f.split(":")[2]);
      expect([...new Set(files)].sort()).toEqual(Object.keys(bad).sort());
    }
    expect(findings(lint(repo(archWith({ "apps/gateway/src/good.ts": GOOD_CORS }))).out)).toEqual([]);
  }, 60_000);

  // admits: algorithmic: the same override engine as every other finding, so allow works under warn-and-log
  test("// @pragma-allow downgrades the finding to a warning", () => {
    const root = repo(archWith({ "apps/checks/src/auth.ts": `// @pragma-allow arch-ast-rule-violation: legacy webhook\n${BAD_SECRET}` }));
    const ws = loadV2Workspace(root);
    const res = verifyV2(ws, { astGrepHits: scanAstGrep(root, ws) });
    expect(res.errors).toEqual([]);
    expect(res.warnings.map((f) => f.slug)).toEqual(["arch-ast-rule-violation"]);
  });

  // admits: boundary-io: a rule the estate asked for must never be skipped because the tool is missing
  test("lint fails closed when ast-grep is not installed", () => {
    const res = pragma({ ...process.env, PATH: "/nonexistent" }, "lint", repo(archWith({})), "--json");
    expect(res.code).not.toBe(0);
    expect(res.err + res.out).toContain("ast-grep-failed");
  });
});
