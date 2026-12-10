import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { GraphIngest } from "../src/contracts/graph-schema";
import { sha256Hex } from "../src/core/graph/target-parse";

const REPO_ROOT = resolve(import.meta.dir, "..");
const BIN_PATH = join(REPO_ROOT, "bin/pragma.ts");
const MONOREPO_FIXTURE = join(REPO_ROOT, "tests/fixtures/monorepo");
const scratchBase = join(REPO_ROOT, "data/scratch");
mkdirSync(scratchBase, { recursive: true });
const tempDirs: string[] = [];

function runPragma(args: string[], opts: { cwd?: string; env?: Record<string, string | undefined> } = {}) {
  const env = { ...process.env, ...opts.env };
  delete env.BUN_CONFIG_VERBOSE_FETCH;
  if (opts.env && "BUN_CONFIG_VERBOSE_FETCH" in opts.env) {
    env.BUN_CONFIG_VERBOSE_FETCH = opts.env.BUN_CONFIG_VERBOSE_FETCH;
  }
  const r = spawnSync("bun", ["--no-env-file", "--config=/dev/null", BIN_PATH, ...args], {
    cwd: opts.cwd ?? REPO_ROOT,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

async function runPragmaAsync(args: string[], opts: { cwd?: string; env?: Record<string, string | undefined> } = {}) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...process.env, ...opts.env })) {
    if (v !== undefined && k !== "BUN_CONFIG_VERBOSE_FETCH") env[k] = v;
  }
  const proc = Bun.spawn(["bun", "--no-env-file", "--config=/dev/null", BIN_PATH, ...args], {
    cwd: opts.cwd ?? REPO_ROOT,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

afterAll(() => {
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
});

describe("pragma CLI end-to-end integration", () => {
  // admits: integration: spawns real bin/pragma.ts subprocess across lint, graph (json|mermaid|html), check, and diff on TS+Python monorepo fixture with zero network calls
  test("runs pragma lint, graph (json|mermaid|html), check, and diff end-to-end on TS+Python monorepo fixture", () => {
    const lintRes = runPragma(["lint", "--cwd", MONOREPO_FIXTURE, "--format", "json"]);
    expect(lintRes.code).toBe(0);
    const lintJson = JSON.parse(lintRes.stdout) as { ok: boolean; errors: number };
    expect(lintJson.ok).toBe(true);
    expect(lintJson.errors).toBe(0);

    const graphJsonRes = runPragma(["graph", "--cwd", MONOREPO_FIXTURE, "--format", "json"]);
    expect(graphJsonRes.code).toBe(0);
    const graph = GraphIngest.parse(JSON.parse(graphJsonRes.stdout));
    expect(graph.nodes.filter((n) => n.kind === "service").map((n) => n.name).sort()).toEqual([
      "acme",
      "billing",
      "gateway",
      "web",
    ]);
    expect(graph.env_mappings?.map((m) => m.env).sort()).toEqual(["eu-west-1", "production", "staging"]);

    const mermaidRes = runPragma(["graph", "--cwd", MONOREPO_FIXTURE, "--format", "mermaid"]);
    expect(mermaidRes.code).toBe(0);
    expect(mermaidRes.stdout).toContain("flowchart LR");
    expect(mermaidRes.stdout).toContain("gateway");

    const htmlRes = runPragma(["graph", "--cwd", MONOREPO_FIXTURE, "--format", "html"]);
    expect(htmlRes.code).toBe(0);
    expect(htmlRes.stdout).toContain("<!doctype html>");
    expect(htmlRes.stdout).toContain("pragma-data");

    const checkRes = runPragma(["check", "--cwd", MONOREPO_FIXTURE, "--format", "json"]);
    expect(checkRes.code).toBe(0);
    const checkJson = JSON.parse(checkRes.stdout) as { ok: boolean; total: number };
    expect(checkJson.ok).toBe(true);
    expect(checkJson.total).toBe(0);

    // Diff a pre-code target.delta.json against baseline graph
    const tmp = mkdtempSync(join(scratchBase, "cli-diff-"));
    tempDirs.push(tmp);
    const baselinePath = join(tmp, "baseline.json");
    writeFileSync(baselinePath, graphJsonRes.stdout, "utf8");
    const deltaPath = join(tmp, "target.delta.json");
    writeFileSync(
      deltaPath,
      JSON.stringify({
        kind: "pragma.graph-target",
        version: 1,
        baseline: { file: "baseline.json", sha256: sha256Hex(graphJsonRes.stdout) },
        nodes: { add: [{ id: "srn:service:notifications", kind: "service", name: "notifications" }] },
        edges: {
          add: [
            {
              id: "calls:srn:service:billing->srn:service:notifications",
              type: "calls",
              from: "srn:service:billing",
              to: "srn:service:notifications",
              via: "https",
            },
          ],
        },
        why: { "srn:service:notifications": "new notifications service" },
      }),
      "utf8",
    );

    const diffRes = runPragma(["diff", deltaPath, "--format", "mermaid"]);
    expect(diffRes.code).toBe(0);
    expect(diffRes.stdout).toContain("+ notifications");
    expect(diffRes.stdout).toContain(":::added");
  });

  // admits: integration: verifies fail-closed delta-unchecked on unresolvable explicit --base and forbidden-import violation detection in copied monorepo
  test("fails closed on unresolvable explicit --base and flags forbidden imports", () => {
    const tmp = mkdtempSync(join(scratchBase, "cli-fail-"));
    tempDirs.push(tmp);
    cpSync(MONOREPO_FIXTURE, tmp, { recursive: true });
    writeFileSync(
      join(tmp, "apps/web/src/app.tsx"),
      `import { routeCheckout } from "../../../services/gateway/src/index";\nexport const x = routeCheckout;\n`,
      "utf8",
    );

    const checkRes = runPragma(["check", "--cwd", tmp, "--base", "nonexistent-ref-xyz", "--format", "json"]);
    expect(checkRes.code).toBe(1);
    const parsed = JSON.parse(checkRes.stdout) as { results: Array<{ findings: Array<{ rule: string }> }> };
    const rules = parsed.results.flatMap((r) => r.findings.map((f) => f.rule));
    expect(rules).toContain("forbidden-import");
    expect(rules).toContain("delta-unchecked");
  });

  // admits: boundary-io: verifies BUN_CONFIG_VERBOSE_FETCH refusal, push refusal without explicit URL, and valid HTTP POST to loopback Bun.serve
  test("refuses BUN_CONFIG_VERBOSE_FETCH and push without explicit URL, and pushes valid GraphIngest to loopback server", async () => {
    const verboseRes = runPragma(["--version"], { env: { BUN_CONFIG_VERBOSE_FETCH: "curl" } });
    expect(verboseRes.code).toBe(1);
    expect(verboseRes.stderr).toContain("verbose-fetch-set");

    const noUrlRes = runPragma(["push", "--cwd", MONOREPO_FIXTURE], {
      env: { PRAGMA_URL: undefined, PRAGMA_TOKEN: "test-tok-value" },
    });
    expect(noUrlRes.code).toBe(1);
    expect(noUrlRes.stderr).toContain("push-url-missing");
    expect(noUrlRes.stderr).not.toContain("test-tok-value");

    let receivedAuth = "";
    let receivedNodes = 0;
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        receivedAuth = req.headers.get("authorization") ?? "";
        const body = (await req.json()) as { nodes?: unknown[] };
        receivedNodes = body.nodes?.length ?? 0;
        return new Response(JSON.stringify({ accepted: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    try {
      const pushRes = await runPragmaAsync(
        ["push", "--cwd", MONOREPO_FIXTURE, "--url", `http://127.0.0.1:${server.port}`],
        { env: { PRAGMA_TOKEN: "loopback-demo-token" } },
      );
      expect(pushRes.code).toBe(0);
      const out = JSON.parse(pushRes.stdout) as { ok: boolean; status: number };
      expect(out.ok).toBe(true);
      expect(out.status).toBe(200);
      expect(receivedAuth).toBe("Bearer loopback-demo-token");
      expect(receivedNodes).toBeGreaterThanOrEqual(4);
    } finally {
      server.stop(true);
    }

    // Also verify package bin file keeps hardened shebang
    const binSource = readFileSync(BIN_PATH, "utf8");
    expect(binSource.startsWith("#!/usr/bin/env -S bun --no-env-file --config=/dev/null")).toBe(true);
  });

  // admits: boundary-io: verifies manifest discovery skips hidden dot-directories (e.g. .worktrees) so nested worktree manifests do not break workspace scans
  test("skips hidden dot-directories when discovering manifests", () => {
    const tmp = mkdtempSync(join(scratchBase, "cli-hidden-"));
    tempDirs.push(tmp);
    cpSync(MONOREPO_FIXTURE, tmp, { recursive: true });
    mkdirSync(join(tmp, ".worktrees/stale/svc"), { recursive: true });
    writeFileSync(join(tmp, ".worktrees/stale/svc/pragma.yaml"), "kind: [broken\n", "utf8");

    const res = runPragma(["graph", "--cwd", tmp, "--format", "json"]);
    expect(res.code).toBe(0);
    const graph = GraphIngest.parse(JSON.parse(res.stdout));
    expect(graph.nodes.length).toBeGreaterThanOrEqual(4);
  });
  // admits: integration: spawns real bin/pragma.ts subprocess for check and diff with --format linear-extension and --sha, verifying stdout comment parse, exit codes 0/1, and malformed --sha cli-usage error
  test("emits valid linear:extension blocks and exit codes from pragma check and pragma diff CLI subprocesses", () => {
    const pinnedSha = "cd34".repeat(10);
    const cleanCheck = runPragma([
      "check",
      "--cwd",
      MONOREPO_FIXTURE,
      "--format",
      "linear-extension",
      "--sha",
      pinnedSha,
    ]);
    expect(cleanCheck.code).toBe(0);
    expect(cleanCheck.stdout.trim().startsWith("<!-- linear:extension ")).toBe(true);
    expect(cleanCheck.stdout.trim().endsWith(" -->")).toBe(true);
    const cleanEnvelope = JSON.parse(
      cleanCheck.stdout.trim().slice("<!-- linear:extension ".length, -" -->".length),
    ) as { version: number; plugins: Array<{ plugin: string; level: number; sha?: string }> };
    expect(cleanEnvelope.version).toBe(1);
    expect(cleanEnvelope.plugins[0]?.plugin).toBe("riskScore");
    expect(cleanEnvelope.plugins[0]?.level).toBe(1);
    expect(cleanEnvelope.plugins[0]?.sha).toBe(pinnedSha);

    // Violation check -> exit 1 + level 4
    const tmp = mkdtempSync(join(scratchBase, "cli-lin-ext-"));
    tempDirs.push(tmp);
    cpSync(MONOREPO_FIXTURE, tmp, { recursive: true });
    writeFileSync(
      join(tmp, "apps/web/src/app.tsx"),
      `import { routeCheckout } from "../../../services/gateway/src/index";\nexport const x = routeCheckout;\n`,
      "utf8",
    );
    const brokenCheck = runPragma(["check", "--cwd", tmp, "--format", "linear-extension", "--sha", pinnedSha]);
    expect(brokenCheck.code).toBe(1);
    const brokenEnvelope = JSON.parse(
      brokenCheck.stdout.trim().slice("<!-- linear:extension ".length, -" -->".length),
    ) as { plugins: Array<{ level: number }> };
    expect(brokenEnvelope.plugins[0]?.level).toBe(4);

    // Diff target.delta.json -> exit 0 + level 2..3, and --rendered mismatch -> exit 1 + level 4
    const graphRes = runPragma(["graph", "--cwd", MONOREPO_FIXTURE, "--format", "json"]);
    expect(graphRes.code).toBe(0);
    const baselinePath = join(tmp, "baseline.json");
    writeFileSync(baselinePath, graphRes.stdout, "utf8");
    const deltaPath = join(tmp, "target.delta.json");
    writeFileSync(
      deltaPath,
      JSON.stringify({
        kind: "pragma.graph-target",
        version: 1,
        baseline: { file: "baseline.json", sha256: sha256Hex(graphRes.stdout) },
        nodes: {
          add: [
            {
              id: "srn:entrypoint:gateway/webhook",
              kind: "entrypoint",
              name: "webhook",
              exposure: "webhook",
              auth: [{ kind: "webhook-hmac" }],
              principals: ["vendor"],
            },
          ],
        },
        edges: {
          add: [
            {
              id: "calls:srn:service:billing->srn:service:gateway",
              type: "calls",
              from: "srn:service:billing",
              to: "srn:service:gateway",
            },
          ],
        },
      }),
      "utf8",
    );

    const diffRes = runPragma(["diff", deltaPath, "--format", "linear-extension", "--sha", pinnedSha]);
    expect(diffRes.code).toBe(0);
    const diffEnvelope = JSON.parse(
      diffRes.stdout.trim().slice("<!-- linear:extension ".length, -" -->".length),
    ) as { plugins: Array<{ level: number; sha?: string; areas?: Array<{ name: string }> }> };
    expect(diffEnvelope.plugins[0]?.level).toBe(3);
    expect(diffEnvelope.plugins[0]?.sha).toBe(pinnedSha);
    expect(diffEnvelope.plugins[0]?.areas?.map((a) => a.name)).toContain("External Entrypoints");

    const gatedFail = runPragma([
      "diff",
      deltaPath,
      "--rendered",
      baselinePath,
      "--format",
      "linear-extension",
      "--sha",
      pinnedSha,
    ]);
    expect(gatedFail.code).toBe(1);
    const gatedEnvelope = JSON.parse(
      gatedFail.stdout.trim().slice("<!-- linear:extension ".length, -" -->".length),
    ) as { plugins: Array<{ level: number }> };
    expect(gatedEnvelope.plugins[0]?.level).toBe(4);

    // Invalid --sha -> fail closed with cli-usage
    const badSha = runPragma(["check", "--cwd", MONOREPO_FIXTURE, "--format", "linear-extension", "--sha", "xyz"]);
    expect(badSha.code).toBe(1);
    expect(badSha.stderr).toContain("cli-usage");
  });
});
