/**
 * Composite GitHub Action runner (`sibylline-labs/pragma`).
 * Runs all six static gates (G-Boundary through G-Coherence, plus G-Posture
 * base..HEAD diff), writes the sticky Markdown + Mermaid PR comment, and sets
 * GitHub Action outputs without requiring `tsc`; `ast-grep` is needed only when an archetype attaches rule files.
 */

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Effect } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import {
  assembleV1Graph,
  diffV1Graphs,
  renderV1DiffMarkdown,
  renderV1DiffMermaid,
  V1_DIFF_COMMENT_MARKER,
  verifyV1,
  waiveSourceFindings,
} from "../src/core/index";
import {
  emptyV1Graph,
  loadBaseRevision,
  loadV1Observations,
  loadV1PinCache,
  loadV1Workspace,
  loadV2Workspace,
  scanAstGrep,
} from "../src/io/index";
import { checkKernel, lintKernel, unreportedByKernel } from "../src/cli/kernel";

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

interface PrComment {
  readonly id: number;
  readonly body?: string;
}

const upsertPrCommentEffect = (repo: string, prNumber: number, token: string, body: string) =>
  Effect.gen(function* () {
    const baseUrl = `https://api.github.com/repos/${repo}`;
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest((req) =>
        req.pipe(
          HttpClientRequest.setHeaders({
            accept: "application/vnd.github+json",
            authorization: `Bearer ${token}`,
            "user-agent": "@sibylline-labs/pragma",
          }),
        ),
      ),
      HttpClient.filterStatusOk,
    );
    const listRes = yield* client.get(`${baseUrl}/issues/${prNumber}/comments?per_page=100`);
    const comments = (yield* listRes.json) as unknown as readonly PrComment[];
    const existing = comments.find((c) => typeof c.body === "string" && c.body.includes(V1_DIFF_COMMENT_MARKER));
    const request = existing
      ? HttpClientRequest.patch(`${baseUrl}/issues/comments/${existing.id}`)
      : HttpClientRequest.post(`${baseUrl}/issues/${prNumber}/comments`);
    yield* client.execute(HttpClientRequest.bodyJsonUnsafe(request, { body }));
  });

async function upsertPrComment(repo: string, prNumber: number, token: string, body: string): Promise<void> {
  await Effect.runPromise(
    upsertPrCommentEffect(repo, prNumber, token, body).pipe(Effect.provide(FetchHttpClient.layer)),
  );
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
      base: { type: "string" },
      event: { type: "string" },
      observations: { type: "string" },
      "pin-cache": { type: "string" },
      strict: { type: "boolean", default: false },
      "comment-out": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      "no-comment": { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  const workdir = resolve(values.cwd ?? process.env.PRAGMA_WORKDIR ?? process.cwd());
  const runLint = (process.env.PRAGMA_RUN_LINT ?? "true") !== "false";
  const runCheck = (process.env.PRAGMA_RUN_CHECK ?? "true") !== "false";
  const wantComment = !values["no-comment"] && (process.env.PRAGMA_COMMENT ?? "true") !== "false";
  const dryRun = values["dry-run"] || process.env.PRAGMA_DRY_RUN === "true";
  const strict = values.strict || (process.env.PRAGMA_STRICT ?? "true") !== "false";

  const eventInfo = parsePrEvent(values.event ?? process.env.GITHUB_EVENT_PATH);
  const explicitBase = (values.base ?? process.env.PRAGMA_BASE_REF ?? eventInfo?.baseSha ?? "").trim();
  const baseRef = explicitBase || "origin/main";

  const obsPath = (values.observations ?? process.env.PRAGMA_OBSERVATIONS ?? "").trim() || undefined;
  const pinPath = (values["pin-cache"] ?? process.env.PRAGMA_PIN_CACHE ?? "").trim() || undefined;
  const obs = loadV1Observations(obsPath, workdir);
  const pinCache = loadV1PinCache(pinPath, workdir);

  const ws = loadV1Workspace(workdir);
  const assembled = assembleV1Graph(ws, { observations: obs });
  const lintResult = runLint ? verifyV1(ws, assembled, { observations: obs, pinCache, strict }) : null;
  const kernelWs = loadV2Workspace(workdir);
  const kernelLint = runLint ? lintKernel(kernelWs, { observations: obs, astGrepHits: scanAstGrep(workdir, kernelWs), graph: assembled.graph }) : null;
  const sourceFindings = lintResult ? waiveSourceFindings(kernelWs, unreportedByKernel(kernelWs, lintResult.findings)).findings : [];
  const lintErrors = sourceFindings.filter((f) => f.tier === "error").length + (kernelLint?.errors.length ?? 0);

  const base = loadBaseRevision(workdir, baseRef, { observations: obs });
  const diff = diffV1Graphs(base?.graph ?? emptyV1Graph(), assembled.graph, ws.parseFindings);
  const kernelCheck = runCheck ? checkKernel(kernelWs, base?.workspace ?? null) : null;
  const boundaryFindings = runCheck
    ? diff.findings.filter((f) => f.tier === "error").length + (kernelCheck?.errors.length ?? 0)
    : 0;
  const lintFindings = [...(kernelLint?.findings ?? []), ...(kernelCheck?.findings ?? []), ...sourceFindings];

  const mermaidDiff = renderV1DiffMermaid(diff, assembled.graph);
  const markdown = renderV1DiffMarkdown(diff, lintFindings, mermaidDiff);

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
