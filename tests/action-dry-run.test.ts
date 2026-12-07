import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PR_COMMENT_MARKER } from "../src/core/graph/mermaid";

const REPO_ROOT = resolve(import.meta.dir, "..");
const ACTION_SCRIPT = join(REPO_ROOT, "scripts/action-run.ts");
const MONOREPO_FIXTURE = join(REPO_ROOT, "tests/fixtures/monorepo");
const scratchBase = join(REPO_ROOT, "data/scratch");
mkdirSync(scratchBase, { recursive: true });
const tempDirs: string[] = [];

function git(cwd: string, args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return (r.stdout ?? "").trim();
}

afterAll(() => {
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
});

describe("composite GitHub Action dry-run", () => {
  // admits: integration: executes scripts/action-run.ts against a real temp git repo + synthetic PR event JSON and verifies sticky Mermaid architecture diff comment and boundary verdict
  test("renders sticky Mermaid architecture diff comment in dry-run mode on clean PR and fails on boundary violation", () => {
    const repo = mkdtempSync(join(scratchBase, "action-repo-"));
    tempDirs.push(repo);
    cpSync(MONOREPO_FIXTURE, repo, { recursive: true });

    git(repo, ["init", "-b", "main"]);
    git(repo, ["config", "user.email", "ci@example.com"]);
    git(repo, ["config", "user.name", "CI Bot"]);
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "initial commit"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]);

    // Add a new allowed service + call on a feature branch
    git(repo, ["checkout", "-b", "feat/add-audit"]);
    mkdirSync(join(repo, "services/audit/src"), { recursive: true });
    writeFileSync(
      join(repo, "services/audit/pragma.yaml"),
      "service: audit\ndiscover:\n  paths: [src]\n",
      "utf8",
    );
    writeFileSync(
      join(repo, "services/audit/src/index.ts"),
      `/**\n * @pragma:calls\n *   calls: srn:service:gateway\n *   via: https\n */\nexport function pingGateway() {}\n`,
      "utf8",
    );
    const updatedPolicy = `${readFileSync(join(repo, "pragma.boundaries.yaml"), "utf8").replace(
      "  web:\n",
      "  audit:\n    context: \"audit log service\"\n    vendors: []\n  web:\n",
    )}`;
    writeFileSync(join(repo, "pragma.boundaries.yaml"), updatedPolicy, "utf8");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "feat: add audit service"]);

    const eventFile = join(repo, "event.json");
    writeFileSync(
      eventFile,
      JSON.stringify({
        repository: { full_name: "example/acme-monorepo" },
        pull_request: { number: 7, base: { sha: baseSha, ref: "main" } },
      }),
      "utf8",
    );
    const commentOut = join(repo, "rendered-comment.md");

    const passRes = spawnSync(
      "bun",
      [
        "--no-env-file",
        "--config=/dev/null",
        ACTION_SCRIPT,
        "--cwd",
        repo,
        "--event",
        eventFile,
        "--comment-out",
        commentOut,
        "--dry-run",
      ],
      { cwd: REPO_ROOT, encoding: "utf8", timeout: 30_000 },
    );

    expect(passRes.status).toBe(0);
    const md = readFileSync(commentOut, "utf8");
    expect(md).toContain(PR_COMMENT_MARKER);
    expect(md).toContain("## Pragma Architecture Check — PASS");
    expect(md).toContain("```mermaid");
    expect(md).toContain("+ audit");
    expect(md).toContain("clean (0 errors)");
    expect(md).toContain("clean (0 findings)");

    // Now inject an undeclared boundary violation and assert non-zero exit + FAIL comment
    writeFileSync(
      join(repo, "services/audit/src/index.ts"),
      `/**\n * @pragma:calls\n *   calls: srn:resource:stripe/service/stripe\n *   via: https\n */\nexport function illegalVendorCall() {}\n`,
      "utf8",
    );
    const failRes = spawnSync(
      "bun",
      [
        "--no-env-file",
        "--config=/dev/null",
        ACTION_SCRIPT,
        "--cwd",
        repo,
        "--event",
        eventFile,
        "--comment-out",
        commentOut,
        "--dry-run",
      ],
      { cwd: REPO_ROOT, encoding: "utf8", timeout: 30_000 },
    );
    expect(failRes.status).toBe(1);
    const failMd = readFileSync(commentOut, "utf8");
    expect(failMd).toContain("## Pragma Architecture Check — FAIL");
    expect(failMd).toContain("vendor-edge");
  });
});
