import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { astGrepPlan } from "../src/core/index";
import { loadV2Workspace } from "../src/io/index";
import { financeWith } from "./support/finance-estate";

const REPO_ROOT = resolve(import.meta.dir, "..");
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function repo(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "pragma-finance-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

function lint(root: string) {
  const { BUN_CONFIG_VERBOSE_FETCH: _, ...env } = process.env;
  const r = spawnSync(process.execPath, ["--no-env-file", "bin/pragma.ts", "lint", root, "--json"], { cwd: REPO_ROOT, env, encoding: "utf8" });
  const findings = r.stdout ? (JSON.parse(r.stdout).findings as { service: string; slug: string; file: string; line: number }[]) : [];
  return { code: r.status, out: r.stdout + r.stderr, findings: findings.map((f) => `${f.service}:${f.slug}:${f.file}:${f.line}`) };
}

describe("finance pack through the CLI", () => {
  // admits: boundary-io: the real CLI and ast-grep binary prove the pack resolves unpassed and the cast ban reaches only FinancialWorker, not the vault or test code
  test("lint passes the clean estate and reports casts to any and CustodyTagged outside the vault", () => {
    expect(lint(repo(financeWith({}))).code).toBe(0);
    const res = lint(repo(financeWith({
      "apps/ledger/src/cast.ts": "export const a = (x: unknown) => x as any;\nexport const b = (x: unknown) => <CustodyTagged>x;\nexport const ok = (x: unknown) => x as string;",
      "apps/ledger/test/cast.ts": "export const t = (x: unknown) => x as any;",
    })));
    expect(res.code, res.out).toBe(1);
    expect(res.findings).toEqual([
      "pay-ledger:arch-ast-rule-violation:apps/ledger/src/cast.ts:1",
      "pay-ledger:arch-ast-rule-violation:apps/ledger/src/cast.ts:2",
    ]);
  }, 60_000);

  // admits: algorithmic: the cast rule is attached to FinancialWorker only, so the scan list must not name the vault
  test("the scan list names the cast rule for the FinancialWorker alone", () => {
    const scans = astGrepPlan(loadV2Workspace(repo(financeWith({})))).filter((s) => s.rule.includes("finance-"));
    expect(scans.map((s) => s.service)).toEqual(["pay-ledger"]);
  });

  // admits: algorithmic: deny refuses the override on a cast hit as it does on every other finance rule
  test("// @pragma-allow does not quiet a cast hit", () => {
    const res = lint(repo(financeWith({ "apps/ledger/src/cast.ts": "// @pragma-allow arch-ast-rule-violation: legacy\nexport const a = (x: unknown) => x as any;" })));
    expect(res.code).toBe(1);
    expect(res.findings).toEqual(["pay-ledger:arch-ast-rule-violation:apps/ledger/src/cast.ts:2"]);
  }, 60_000);
});
