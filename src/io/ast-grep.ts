/** Runs the ast-grep rule files archetypes attach, one bounded subprocess per rule and service. */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { PragmaCliError } from "../contracts/errors";
import { astGrepPlan, type AstGrepHit, type AstGrepScan } from "../core/v2/verify/ast-grep";
import type { V2Workspace } from "../core/v2/ir";

const SHIPPED_PREFIX = "@sibylline-labs/pragma/";
const PACKAGE_ROOT = resolve(import.meta.dir, "../..");
const TIMEOUT_MS = 60_000;
const MAX_OUTPUT = 32 * 1024 * 1024;

const fail = (what: string, fix: string): never => {
  throw new PragmaCliError({ slug: "ast-grep-failed", what, fix });
};

function ruleFile(root: string, ref: string): string {
  const shipped = ref.startsWith(SHIPPED_PREFIX);
  const base = shipped ? PACKAGE_ROOT : root;
  const path = resolve(base, shipped ? ref.slice(SHIPPED_PREFIX.length) : ref);
  const rel = relative(base, path);
  if (rel === "" || rel.startsWith("..") || rel.split(sep).includes("..")) {
    return fail(`ast-grep rule '${ref}' points outside ${shipped ? "the pragma package" : "the repository"}`, "name a rule file inside the repository");
  }
  if (!existsSync(path)) return fail(`ast-grep rule file '${ref}' does not exist`, "fix the path in the archetype's `astGrepRules`");
  return path;
}

function hitsOf(root: string, scan: AstGrepScan, stdout: string): AstGrepHit[] {
  return stdout.split("\n").filter((l) => l.trim() !== "").map((line) => {
    const m = JSON.parse(line) as { file: string; ruleId: string; message: string; range: { start: { line: number } } };
    const file = join(scan.dir, m.file).split(sep).join("/");
    return { rule: scan.rule, ruleId: m.ruleId, file, line: m.range.start.line + 1, message: m.message };
  });
}

export function runAstGrep(rootDir: string, scans: readonly AstGrepScan[]): readonly AstGrepHit[] {
  const root = resolve(rootDir);
  return scans.flatMap((scan) => {
    const run = spawnSync("ast-grep", ["scan", "--rule", ruleFile(root, scan.rule), "--json=stream", "."], {
      cwd: join(root, scan.dir), encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT,
    });
    if (run.error) {
      return fail(`ast-grep could not run for '${scan.service}': ${run.error.message}`, "install ast-grep and put it on PATH");
    }
    // Exit 1 means error-level matches were found; anything else is a failed scan.
    if (run.status !== 0 && run.status !== 1) {
      return fail(`ast-grep exited ${run.status} for '${scan.service}': ${run.stderr.trim()}`, "fix the rule file so `ast-grep scan` runs");
    }
    try {
      return hitsOf(root, scan, run.stdout);
    } catch {
      return fail(`ast-grep printed output pragma cannot read for '${scan.service}'`, "upgrade ast-grep");
    }
  });
}

/** Everything the workspace's archetypes ask ast-grep to check, or nothing when none ask. */
export function scanAstGrep(rootDir: string, ws: V2Workspace): readonly AstGrepHit[] {
  return runAstGrep(rootDir, astGrepPlan(ws));
}
