/**
 * Composite GitHub Action runner (`action.yml`).
 * Executes `pragma lint`, `pragma check`, computes base-vs-head architecture
 * diff, writes the sticky Mermaid Markdown PR comment, and optionally posts or
 * updates the PR comment via the GitHub REST API (skipped on `--dry-run`).
 */

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { SCHEMA_VERSION, type GraphIngest } from "../src/contracts/graph-schema";
import {
  applyDelta,
  assembleGraph,
  checkBaselineSha,
  diffGraphs,
  parseGraphFile,
  parseGraphTarget,
  parseJsonFile,
  PR_COMMENT_MARKER,
  renderDiffMermaid,
  renderPrCommentMarkdown,
} from "../src/core/graph/index";
import { lintEstate } from "../src/core/lint/checks";
import {
  checkForbiddenImports,
  checkGraph,
  formatBoundaryFinding,
  parseBoundaryGraph,
} from "../src/core/policy/index";
import { changedTargetDeltas } from "../src/io/git";
import { loadBoundaryPolicy, readForbiddenImportSources } from "../src/io/policy-loader";
import { loadEstate } from "../src/io/workspace";

interface PrEventInfo {
  readonly repo: string;
  readonly prNumber: number;
  readonly baseSha?: string;
}

function parsePrEvent(eventPath: string | undefined): PrEventInfo | null {
  if (!eventPath || !existsSync(eventPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(eventPath, "utf8")) as {
      repository?: { full_name?: string };
      pull_request?: { number?: number; base?: { sha?: string; ref?: string } };
    };
    const repo = raw.repository?.full_name;
    const prNumber = raw.pull_request?.number;
    if (!repo || typeof prNumber !== "number") return null;
    return { repo, prNumber, baseSha: raw.pull_request?.base?.sha ?? raw.pull_request?.base?.ref };
  } catch {
    return null;
  }
}

function emptyGraph(): GraphIngest {
  return {
    schema_version: SCHEMA_VERSION,
    source: "empty-base",
    generated_at: "1970-01-01T00:00:00.000Z",
    nodes: [],
    edges: [],
    observations: [],
    verdicts: [],
    bindings: [],
    proposals: [],
    probe_definitions: [],
  };
}

/** Render the base ref's graph using a detached worktree inside `.git/` (never `/tmp`). */
function assembleBaseGraph(cwd: string, baseRef: string): GraphIngest {
  const gitDirRes = spawnSync("git", ["rev-parse", "--absolute-git-dir"], { cwd, encoding: "utf8" });
  if (gitDirRes.status !== 0) return emptyGraph();
  const verify = spawnSync("git", ["rev-parse", "--verify", `${baseRef}^{commit}`], { cwd, encoding: "utf8" });
  if (verify.status !== 0) return emptyGraph();

  const baseSha = verify.stdout.trim();
  const wtDir = join(gitDirRes.stdout.trim(), `pragma-base-${process.pid}-${Date.now()}`);
  const add = spawnSync("git", ["worktree", "add", "--detach", wtDir, baseSha], { cwd, encoding: "utf8" });
  if (add.status !== 0) return emptyGraph();

  try {
    const baseEstate = loadEstate(wtDir);
    return assembleGraph({
      manifests: baseEstate.manifests,
      lifted: baseEstate.lifted,
      catalogues: baseEstate.catalogues,
      descriptors: baseEstate.descriptors.descriptors,
      wranglers: baseEstate.wranglers,
      repo: baseEstate.repo,
      commitSha: baseEstate.commitSha,
    });
  } catch {
    return emptyGraph();
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", wtDir], { cwd, encoding: "utf8" });
    rmSync(wtDir, { recursive: true, force: true });
  }
}

async function upsertPrComment(repo: string, prNumber: number, token: string, body: string): Promise<void> {
  const baseUrl = `https://api.github.com/repos/${repo}`;
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "user-agent": "@sibylline-labs/pragma",
  };
  const listRes = await fetch(`${baseUrl}/issues/${prNumber}/comments?per_page=100`, { headers });
  if (!listRes.ok) throw new Error(`GitHub list comments failed: HTTP ${listRes.status}`);
  const comments = (await listRes.json()) as Array<{ id: number; body?: string }>;
  const existing = comments.find((c) => typeof c.body === "string" && c.body.includes(PR_COMMENT_MARKER));

  const targetUrl = existing
    ? `${baseUrl}/issues/comments/${existing.id}`
    : `${baseUrl}/issues/${prNumber}/comments`;
  const method = existing ? "PATCH" : "POST";
  const saveRes = await fetch(targetUrl, { method, headers, body: JSON.stringify({ body }) });
  if (!saveRes.ok) throw new Error(`GitHub ${method} comment failed: HTTP ${saveRes.status}`);
}

function writeGithubOutput(key: string, value: string): void {
  const outFile = process.env.GITHUB_OUTPUT;
  if (outFile) appendFileSync(outFile, `${key}=${value}\n`, "utf8");
}

export async function runAction(argv: readonly string[] = []): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      cwd: { type: "string" },
      policy: { type: "string" },
      base: { type: "string" },
      event: { type: "string" },
      "comment-out": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      "no-comment": { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  const workdir = resolve(values.cwd ?? process.env.PRAGMA_WORKDIR ?? process.cwd());
  const policyArg = (values.policy ?? process.env.PRAGMA_POLICY ?? "").trim() || undefined;
  const runLint = (process.env.PRAGMA_RUN_LINT ?? "true") !== "false";
  const runCheck = (process.env.PRAGMA_RUN_CHECK ?? "true") !== "false";
  const wantComment = !values["no-comment"] && (process.env.PRAGMA_COMMENT ?? "true") !== "false";
  const dryRun = values["dry-run"] || process.env.PRAGMA_DRY_RUN === "true";

  const eventInfo = parsePrEvent(values.event ?? process.env.GITHUB_EVENT_PATH);
  const explicitBase = (values.base ?? process.env.PRAGMA_BASE_REF ?? eventInfo?.baseSha ?? "").trim();
  const baseRef = explicitBase || "origin/main";

  const estate = loadEstate(workdir);
  const headGraph = assembleGraph({
    manifests: estate.manifests,
    lifted: estate.lifted,
    catalogues: estate.catalogues,
    descriptors: estate.descriptors.descriptors,
    wranglers: estate.wranglers,
    repo: estate.repo,
    commitSha: estate.commitSha,
  });

  const findingsSummary: string[] = [];
  let lintErrors = 0;
  if (runLint) {
    const lintFindings = lintEstate({
      manifests: estate.manifests,
      lifted: estate.lifted,
      catalogues: estate.catalogues,
      descriptors: estate.descriptors,
      wranglers: estate.wranglers,
    });
    for (const f of lintFindings) {
      if (f.severity === "error") lintErrors++;
      findingsSummary.push(`${f.severity} [${f.slug}] ${f.file}:${f.line}: ${f.message}`);
    }
  }

  let boundaryFindings = 0;
  if (runCheck) {
    const { policy } = loadBoundaryPolicy(workdir, policyArg);
    const rootManifest = estate.manifests.find((m) => m.isRoot);
    const effective =
      policy.rootService === undefined && rootManifest
        ? { ...policy, rootService: rootManifest.manifest.service }
        : policy;
    for (const f of checkGraph(parseBoundaryGraph(headGraph), effective, { mode: "code" })) {
      boundaryFindings++;
      findingsSummary.push(formatBoundaryFinding("code", f));
    }
    if (effective.forbiddenImports.length > 0) {
      const files = readForbiddenImportSources(workdir, effective.forbiddenImports);
      for (const f of checkForbiddenImports(files, effective.forbiddenImports)) {
        boundaryFindings++;
        findingsSummary.push(formatBoundaryFinding("imports", f));
      }
    }
    const changed = changedTargetDeltas(workdir, baseRef);
    if (!changed.ok && explicitBase !== "") {
      boundaryFindings++;
      findingsSummary.push(`delta-unchecked ${baseRef}: ${changed.reason}`);
    } else if (changed.ok) {
      for (const dPath of changed.deltas) {
        try {
          const absD = resolve(workdir, dPath);
          const delta = parseGraphTarget(parseJsonFile(readFileSync(absD, "utf8"), dPath));
          const bBytes = readFileSync(resolve(dirname(absD), delta.baseline.file), "utf8");
          checkBaselineSha(bBytes, delta.baseline.sha256, delta.baseline.file);
          const baseG = parseGraphFile(parseJsonFile(bBytes, delta.baseline.file), delta.baseline.file);
          const targetG = applyDelta(baseG, delta);
          for (const f of checkGraph(parseBoundaryGraph(targetG), effective, { mode: "target" })) {
            boundaryFindings++;
            findingsSummary.push(formatBoundaryFinding(dPath, f));
          }
        } catch (err) {
          boundaryFindings++;
          findingsSummary.push(`delta-unapplied ${dPath}: ${(err as Error).message}`);
        }
      }
    }
  }

  const baseGraph = assembleBaseGraph(workdir, baseRef);
  const diff = diffGraphs(baseGraph, headGraph);
  const mermaidDiff = renderDiffMermaid(diff, headGraph);
  const markdown = renderPrCommentMarkdown({
    lintErrorCount: lintErrors,
    boundaryFindingCount: boundaryFindings,
    diff,
    mermaidDiff,
    findingsSummary,
  });

  const commentOut = values["comment-out"]
    ? resolve(process.cwd(), values["comment-out"])
    : join(workdir, ".pragma-comment.md");
  writeFileSync(commentOut, markdown, "utf8");

  writeGithubOutput("lint-errors", String(lintErrors));
  writeGithubOutput("boundary-findings", String(boundaryFindings));
  writeGithubOutput("comment-body-file", commentOut);

  if (wantComment && !dryRun && eventInfo && process.env.GITHUB_TOKEN) {
    await upsertPrComment(eventInfo.repo, eventInfo.prNumber, process.env.GITHUB_TOKEN, markdown);
  }

  process.stdout.write(markdown);
  return lintErrors > 0 || boundaryFindings > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = await runAction(process.argv.slice(2));
}
