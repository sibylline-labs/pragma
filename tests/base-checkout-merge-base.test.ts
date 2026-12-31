import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { withBaseCheckout } from "../src/io/base-graph";

const REPO_ROOT = resolve(import.meta.dir, "..");
const BIN_PRAGMA = join(REPO_ROOT, "bin/pragma.ts");
const ACTION_SCRIPT = join(REPO_ROOT, "scripts/action-run.ts");
const scratchBase = join(REPO_ROOT, "data/scratch");
mkdirSync(scratchBase, { recursive: true });
const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function runBun(script: string, args: readonly string[]) {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.BUN_CONFIG_VERBOSE_FETCH;
  const res = spawnSync("bun", ["--no-env-file", "--config=/dev/null", script, ...args], {
    cwd: REPO_ROOT,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

function git(cwd: string, args: readonly string[]): string {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  return (res.stdout ?? "").trim();
}

function initRepo(dir: string): void {
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "ci@example.com"]);
  git(dir, ["config", "user.name", "CI Bot"]);
}

describe("withBaseCheckout merge-base resolution", () => {
  // admits: boundary-io: executes real git, bin/pragma.ts check/diff, and scripts/action-run.ts subprocesses on a diverged on-disk repo to verify merge-base resolution prevents false posture findings when main adds trust anchors while catching real feature-branch regressions
  test("diverged_main_trust_anchors_pass_clean_branch_and_fail_real_regression", () => {
    const work = mkdtempSync(join(scratchBase, "pragma-merge-base-"));
    tempDirs.push(work);
    const repoDir = join(work, "estate");
    mkdirSync(join(repoDir, "apps/acme-api/src"), { recursive: true });

    const forkSource = `
      export const TokenObj = defineObject({
        id: "srn:obj:acme-api/Token",
        states: { raw: "entry", ok: { kind: "minted", owner: "acme-api" } },
      });
      export const verifyTok = verifier(
        { name: "verify-tok", from: "srn:obj:acme-api/Token#raw", to: "srn:obj:acme-api/Token#ok", anchor: { srn: "srn:secret:acme-api/KEY_A" } },
        async () => ({}),
      );
      export const apiDoor = defineDoor({
        door: "srn:door:acme-api/api",
        exposure: "public",
        accepts: ["srn:obj:acme-api/Token#ok"],
        guards: ["srn:flag:acme-api/ENABLED"],
      });
      export const entryDoor = defineDoor({
        door: "srn:door:acme-api/entry",
        exposure: "public",
        accepts: ["srn:obj:acme-api/Token#raw"],
      });
    `;

    writeFileSync(join(repoDir, "apps/acme-api/src/index.ts"), forkSource);
    initRepo(repoDir);
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "initial commit"]);

    // Fork feature branch before main strengthens trust anchors and door state
    git(repoDir, ["checkout", "-b", "feat/unrelated"]);
    writeFileSync(join(repoDir, "README.md"), "unrelated doc note\n");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "docs: add unrelated note"]);

    // Advance main with stronger trust anchor and tighter state requirement
    git(repoDir, ["checkout", "main"]);
    writeFileSync(
      join(repoDir, "apps/acme-api/src/index.ts"),
      `
      export const TokenObj = defineObject({
        id: "srn:obj:acme-api/Token",
        states: { raw: "entry", ok: { kind: "minted", owner: "acme-api" } },
      });
      export const verifyTok = verifier(
        {
          name: "verify-tok",
          from: "srn:obj:acme-api/Token#raw",
          to: "srn:obj:acme-api/Token#ok",
          anchor: { allOf: [{ srn: "srn:secret:acme-api/KEY_A" }, { srn: "srn:secret:acme-api/KEY_B" }] },
        },
        async () => ({}),
      );
      export const apiDoor = defineDoor({
        door: "srn:door:acme-api/api",
        exposure: "public",
        accepts: ["srn:obj:acme-api/Token#ok"],
        guards: ["srn:flag:acme-api/ENABLED"],
      });
      export const entryDoor = defineDoor({
        door: "srn:door:acme-api/entry",
        exposure: "public",
        accepts: ["srn:obj:acme-api/Token#ok"],
      });
      `,
    );
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "main: add trust anchor and tighten entry door"]);

    // On the diverged feature branch, check/diff/action against main must compare against merge-base and pass
    git(repoDir, ["checkout", "feat/unrelated"]);
    const cleanCheck = runBun(BIN_PRAGMA, ["check", "--base", "main", "--cwd", repoDir, "--json"]);
    expect(cleanCheck.code, cleanCheck.stderr).toBe(0);
    const cleanJson = JSON.parse(cleanCheck.stdout) as { ok: boolean; blocking: number; findings: unknown[] };
    expect(cleanJson).toMatchObject({ ok: true, blocking: 0, findings: [] });

    const cleanDiff = runBun(BIN_PRAGMA, ["diff", "--base", "main", "--cwd", repoDir, "--format", "json"]);
    expect(cleanDiff.code, cleanDiff.stderr).toBe(0);
    expect((JSON.parse(cleanDiff.stdout) as { status: string }).status).toBe("same");

    const commentOut = join(work, "action-comment.md");
    const cleanAction = runBun(ACTION_SCRIPT, [
      "--cwd", repoDir, "--base", "main", "--comment-out", commentOut, "--dry-run", "--no-comment",
    ]);
    expect(cleanAction.code, cleanAction.stderr).toBe(0);

    // Real posture regression introduced on the feature branch must still fail exit 1 with only branch findings
    writeFileSync(
      join(repoDir, "apps/acme-api/src/index.ts"),
      forkSource
        .replace('accepts: ["srn:obj:acme-api/Token#ok"],', 'accepts: ["srn:obj:acme-api/Token#raw"],')
        .replace('guards: ["srn:flag:acme-api/ENABLED"],', "guards: [],"),
    );

    const regCheck = runBun(BIN_PRAGMA, ["check", "--base", "main", "--cwd", repoDir, "--json"]);
    expect(regCheck.code).toBe(1);
    const regJson = JSON.parse(regCheck.stdout) as {
      ok: boolean;
      blocking: number;
      findings: readonly { slug: string; symbol: string }[];
    };
    expect(regJson.ok).toBe(false);
    expect(regJson.blocking).toBe(2);
    expect(regJson.findings.map((f) => `${f.slug}:${f.symbol}`).sort()).toEqual([
      "posture-guard-removed:srn:door:acme-api/api",
      "posture-state-widened:srn:door:acme-api/api",
    ]);
  });

  // admits: boundary-io: runs real git repos for ancestor refs, orphan unrelated history, depth-1 shallow clones, nonexistent refs, and leading-dash option refs against withBaseCheckout and bin/pragma.ts check
  test("falls_back_on_shallow_and_orphan_and_rejects_option_refs", () => {
    const work = mkdtempSync(join(scratchBase, "pragma-merge-base-edge-"));
    tempDirs.push(work);
    const repoDir = join(work, "repo");
    mkdirSync(repoDir, { recursive: true });

    const readMarker = (dir: string) => readFileSync(join(dir, "marker.txt"), "utf8").trim();

    writeFileSync(join(repoDir, "marker.txt"), "fork");
    initRepo(repoDir);
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "fork commit"]);
    const forkSha = git(repoDir, ["rev-parse", "HEAD"]);

    git(repoDir, ["checkout", "-b", "feat/work"]);
    writeFileSync(join(repoDir, "marker.txt"), "feat");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "feat commit"]);

    git(repoDir, ["checkout", "main"]);
    writeFileSync(join(repoDir, "marker.txt"), "main-tip");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "main tip commit"]);
    git(repoDir, ["tag", "-a", "v1.0.0", "-m", "tag main tip"]);

    git(repoDir, ["checkout", "feat/work"]);

    // Diverged branch & annotated tag resolve to merge-base; ancestor refs resolve unchanged
    expect(withBaseCheckout(repoDir, "main", readMarker)).toBe("fork");
    expect(withBaseCheckout(repoDir, "v1.0.0", readMarker)).toBe("fork");
    expect(withBaseCheckout(repoDir, forkSha, readMarker)).toBe("fork");
    expect(withBaseCheckout(repoDir, "HEAD~1", readMarker)).toBe("fork");
    expect(withBaseCheckout(repoDir, "HEAD", readMarker)).toBe("feat");

    // Unknown and option-like refs fail closed
    expect(withBaseCheckout(repoDir, "no-such-ref", readMarker)).toBeNull();
    expect(withBaseCheckout(repoDir, "--fork-point", readMarker)).toBeNull();
    expect(withBaseCheckout(repoDir, "--all", readMarker)).toBeNull();
    expect(withBaseCheckout(repoDir, "", readMarker)).toBeNull();

    const optCheck = runBun(BIN_PRAGMA, ["check", "--base", "--fork-point", "--cwd", repoDir]);
    expect(optCheck.code).toBe(2);

    // Unrelated history (orphan branch) falls back to rev-parse --verify <baseRef>^{commit}
    git(repoDir, ["checkout", "--orphan", "orphan-branch"]);
    writeFileSync(join(repoDir, "marker.txt"), "orphan");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "orphan root"]);
    expect(withBaseCheckout(repoDir, "main", readMarker)).toBe("main-tip");

    // Shallow single-commit clone with no common ancestor falls back to rev-parse --verify
    const shallowDir = join(work, "shallow");
    git(work, ["clone", "--depth", "1", "--branch", "feat/work", `file://${repoDir}`, shallowDir]);
    git(shallowDir, ["fetch", "--depth", "1", "origin", "main:refs/remotes/origin/main"]);
    expect(withBaseCheckout(shallowDir, "origin/main", readMarker)).toBe("main-tip");
  });
});
