import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  assembleV1Graph,
  diffV1Graphs,
  GraphV1Schema,
  parseV1Sources,
  renderV1DiffHtml,
  renderV1DiffJson,
  renderV1DiffMarkdown,
  renderV1DiffMermaid,
  renderV1DiffText,
  renderV1Html,
  renderV1Json,
  renderV1Mermaid,
  V1_DIFF_COMMENT_MARKER,
  verifyV1,
  type SourceFileInput,
} from "../../src/core/v1/index";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const BIN_V1 = join(REPO_ROOT, "bin/pragma-v1.ts");
const BIN_MAIN = join(REPO_ROOT, "bin/pragma.ts");
const ACTION_SCRIPT = join(REPO_ROOT, "scripts/action-run.ts");
const scratchBase = join(REPO_ROOT, "data/scratch");
mkdirSync(scratchBase, { recursive: true });
const tempDirs: string[] = [];

afterAll(() => {
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
});

function runBun(script: string, args: readonly string[], envOverrides: Record<string, string> = {}) {
  const env: Record<string, string | undefined> = { ...process.env, ...envOverrides };
  if (!("BUN_CONFIG_VERBOSE_FETCH" in envOverrides)) delete env.BUN_CONFIG_VERBOSE_FETCH;
  const r = spawnSync("bun", ["--no-env-file", "--config=/dev/null", script, ...args], {
    cwd: REPO_ROOT,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function git(cwd: string, args: readonly string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return (r.stdout ?? "").trim();
}

describe("v1 renderers (JSON, Mermaid, HTML, and all Diff formats)", () => {
  // admits: algorithmic: proves deterministic JSON, Mermaid wire/alias/alarm badges, zero-CDN XSS-safe HTML, and all 5 diff formats (md, text, json, mermaid, html)
  test("renders deterministic JSON, Mermaid with wire & alarm badges, zero-CDN HTML, and all 5 diff formats", () => {
    const files: SourceFileInput[] = [
      {
        path: "apps/acme-vault/src/index.ts",
        service: "acme-vault",
        lang: "ts",
        source: `
          export type Env = {
            /** @pragma:key srn:secret:acme-vault/AGENT_KEY */
            AGENT_KEY: string;
          };
          export const ApprovalObj = defineObject({
            id: "srn:obj:acme-vault/Approval",
            states: { raw: "entry", approved: { kind: "minted", owner: "acme-vault", independent: true } },
            alias: "User Approval",
          });
          export const mintApproval = verifier(
            {
              name: "mint-approval",
              from: "srn:obj:acme-vault/Approval#raw",
              to: "srn:obj:acme-vault/Approval#approved",
              anchor: { anyOf: [{ srn: "srn:secret:acme-vault/AGENT_KEY" }, { srn: "srn:res:idp/user-eoa", probe: "eth_call:sig" }] },
            },
            async () => ({}),
          );
          export const pubDoor = defineDoor({ door: "srn:door:acme-vault/api", exposure: "public", accepts: ["srn:obj:acme-vault/Approval#raw"] });
          export const execDoor = defineDoor({ door: "srn:door:acme-vault/exec", exposure: "binding", accepts: ["srn:obj:acme-vault/Approval#approved"], envelope: "srn:wire:acme-vault/Result@1" });
          export const callExec = defineClient({ to: "srn:door:acme-vault/exec", via: "https", in: ["srn:obj:acme-vault/Approval#approved"], envelope: "srn:wire:acme-vault/Result@1", guards: ["srn:flag:acme-vault/EXEC_ON"] });
          export const leakDoor = defineDoor({ door: "srn:door:acme-vault/leak", exposure: "binding", accepts: ["srn:obj:acme-vault/Approval#raw"] });
          export const callLeak = defineClient({ to: "srn:door:acme-vault/leak", via: "https", in: ["srn:obj:acme-vault/Approval#raw"] });
        `,
      },
    ];
    const ws = parseV1Sources(files, { source: "acme-vault" });
    const assembled = assembleV1Graph(ws);
    const verified = verifyV1(ws, assembled);

    const json1 = renderV1Json(assembled.graph);
    const json2 = renderV1Json(assembled.graph);
    expect(json1).toBe(json2);
    expect(GraphV1Schema.parse(JSON.parse(json1)).schema_version).toBe("1.0.0-alpha1");

    const mmd = renderV1Mermaid(assembled.graph, verified.findings);
    expect(mmd).toContain("flowchart LR");
    expect(mmd).toContain("User Approval#approved");
    expect(mmd).toContain("wire:Result@1");
    expect(mmd).toContain("⚠ UNANCHORED");
    expect(mmd).toContain("⚠ SELF-FORGEABLE");
    expect(mmd).toContain("guards:acme-vault/EXEC_ON");

    const html = renderV1Html(assembled.graph, verified.findings);
    expect(html).toContain("<!doctype html>");
    expect(html).toContain('id="pragma-v1-data"');
    expect(html).not.toMatch(/https?:\/\/(?:cdn|fonts|unpkg|jsdelivr)/i);
    expect(html).toContain("trust-self-forgeable");

    const headGraph = {
      ...assembled.graph,
      nodes: assembled.graph.nodes.map((n) =>
        n.id === "srn:door:acme-vault/exec" ? { ...n, exposure: "public" as const } : n,
      ),
    };
    const diff = diffV1Graphs(assembled.graph, headGraph);

    const md = renderV1DiffMarkdown(diff);
    expect(md).toContain(V1_DIFF_COMMENT_MARKER);
    expect(md).toContain("Pragma v1 Posture Diff — PASS");
    expect(md).toContain("posture-exposure-widened");

    const txt = renderV1DiffText(diff);
    expect(txt).toContain("status  differs");
    expect(txt).toContain("posture-exposure-widened");

    const diffJson = JSON.parse(renderV1DiffJson(diff)) as { kind: string; schema_version: string; status: string };
    expect(diffJson.kind).toBe("pragma.v1.graph-diff");
    expect(diffJson.schema_version).toBe("1.0.0-alpha1");
    expect(diffJson.status).toBe("differs");

    const diffMmd = renderV1DiffMermaid(diff, headGraph);
    expect(diffMmd).toContain("flowchart LR");
    expect(diffMmd).toContain(":::changed");

    const diffHtml = renderV1DiffHtml(diff, headGraph);
    expect(diffHtml).toContain("<!doctype html>");
    expect(diffHtml).toContain('id="pragma-v1-diff-data"');
    expect(diffHtml).not.toMatch(/https?:\/\/(?:cdn|fonts|unpkg|jsdelivr)/i);
  });
});

describe("promoted output contracts via real bin/pragma-v1.ts, bin/pragma.ts v1, and action-run.ts", () => {
  // admits: boundary-io: executes real CLI and composite Action subprocesses against an on-disk git repository to verify promoted graph, diff, lint, check, and Action v1 output contracts
  test("satisfies promoted graph, diff, lint --json, check --base, and composite Action v1 contracts on disk", () => {
    const work = mkdtempSync(join(scratchBase, "pragma-v1-cli-"));
    tempDirs.push(work);
    const repoDir = join(work, "estate");
    mkdirSync(join(repoDir, "apps/acme-api/src"), { recursive: true });
    writeFileSync(
      join(repoDir, "apps/acme-api/wrangler.jsonc"),
      `{ "name": "acme-api", "workers_dev": false, "preview_urls": false }`,
    );
    writeFileSync(
      join(repoDir, "apps/acme-api/src/index.ts"),
      `
        export const TokenObj = defineObject({
          id: "srn:obj:acme-api/Token",
          states: { raw: "entry", ok: { kind: "minted", owner: "acme-api" } },
        });
        export const verifyTok = verifier(
          { name: "verify-tok", from: "srn:obj:acme-api/Token#raw", to: "srn:obj:acme-api/Token#ok", anchor: { srn: "srn:secret:acme-api/TOK_SECRET" } },
          async () => ({}),
        );
        export const internalDoor = defineDoor({
          door: "srn:door:acme-api/internal",
          accepts: ["srn:obj:acme-api/Token#ok"],
          guards: ["srn:flag:acme-api/ENABLED"],
        });
      `,
    );

    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.email", "ci@example.com"]);
    git(repoDir, ["config", "user.name", "CI Bot"]);
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "initial commit"]);
    const baseSha = git(repoDir, ["rev-parse", "HEAD"]);

    // 1. Refuse BUN_CONFIG_VERBOSE_FETCH
    const verboseRes = runBun(BIN_V1, ["lint", repoDir], { BUN_CONFIG_VERBOSE_FETCH: "1" });
    expect(verboseRes.code).toBe(1);
    expect(verboseRes.stderr).toContain("verbose-fetch-set");

    // 2. lint --json and pragma v1 lint --format json satisfy promoted { ok, errors, warnings, findings } contract
    const lintRes = runBun(BIN_V1, ["lint", repoDir, "--json"]);
    expect(lintRes.code, lintRes.stderr).toBe(0);
    expect(JSON.parse(lintRes.stdout)).toEqual({ ok: true, errors: 0, warnings: 0, findings: [] });

    const viaMainLint = runBun(BIN_MAIN, ["v1", "lint", "--cwd", repoDir, "--format", "json"]);
    expect(viaMainLint.code, viaMainLint.stderr).toBe(0);
    expect(JSON.parse(viaMainLint.stdout)).toEqual({ ok: true, errors: 0, warnings: 0, findings: [] });

    // 3. graph --format json|mermaid|html
    const baseJson = join(work, "base.json");
    const outMmd = join(work, "graph.mmd");
    const outHtml = join(work, "graph.html");
    expect(runBun(BIN_V1, ["graph", repoDir, "--format", "json", "--out", baseJson]).code).toBe(0);
    expect(runBun(BIN_V1, ["graph", repoDir, "--format", "mermaid", "--out", outMmd]).code).toBe(0);
    expect(runBun(BIN_V1, ["graph", repoDir, "--format", "html", "--out", outHtml]).code).toBe(0);
    expect(existsSync(baseJson)).toBe(true);
    expect(GraphV1Schema.parse(JSON.parse(readFileSync(baseJson, "utf8"))).schema_version).toBe("1.0.0-alpha1");
    expect(readFileSync(outMmd, "utf8")).toContain("flowchart LR");
    expect(readFileSync(outHtml, "utf8")).toContain("1.0.0-alpha1");

    // 4. Widen exposure on feature branch -> check --base <sha> exits 0 (advisory warn) & all diff formats succeed
    git(repoDir, ["checkout", "-b", "feat/widen-exposure"]);
    writeFileSync(join(repoDir, "apps/acme-api/wrangler.jsonc"), `{ "name": "acme-api", "workers_dev": true }`);
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "feat: widen exposure"]);

    const checkWarn = runBun(BIN_V1, ["check", "--base", baseSha, "--cwd", repoDir, "--json"]);
    expect(checkWarn.code, checkWarn.stderr).toBe(0);
    expect((JSON.parse(checkWarn.stdout) as { ok: boolean; blocking: number }).ok).toBe(true);

    for (const fmt of ["md", "text", "json", "mermaid", "html"] as const) {
      const diffRes = runBun(BIN_V1, ["diff", "--base", baseSha, "--cwd", repoDir, "--format", fmt]);
      expect(diffRes.code, `${fmt}: ${diffRes.stderr}`).toBe(0);
      expect(diffRes.stdout.length).toBeGreaterThan(20);
    }

    // 5. Composite Action v1 dry-run passes on exposure-only advisory change and fails on removed guard
    const eventFile = join(work, "event.json");
    writeFileSync(
      eventFile,
      JSON.stringify({
        repository: { full_name: "example/acme-v1" },
        pull_request: { number: 9, base: { sha: baseSha, ref: "main" } },
      }),
    );
    const commentOut = join(work, "action-comment.md");
    const actionPass = runBun(ACTION_SCRIPT, [
      "--schema-version", "1.0.0-alpha1", "--cwd", repoDir, "--event", eventFile, "--comment-out", commentOut, "--dry-run",
    ]);
    expect(actionPass.code, actionPass.stderr).toBe(0);
    const passMd = readFileSync(commentOut, "utf8");
    expect(passMd).toContain(V1_DIFF_COMMENT_MARKER);
    expect(passMd).toContain("## Pragma v1 Posture Diff — PASS");
    expect(passMd).toContain("```mermaid");

    // Remove guard -> check exits 1 AND Action v1 exits 1 with FAIL comment
    writeFileSync(
      join(repoDir, "apps/acme-api/src/index.ts"),
      `
        export const TokenObj = defineObject({
          id: "srn:obj:acme-api/Token",
          states: { raw: "entry", ok: { kind: "minted", owner: "acme-api" } },
        });
        export const verifyTok = verifier(
          { name: "verify-tok", from: "srn:obj:acme-api/Token#raw", to: "srn:obj:acme-api/Token#ok", anchor: { srn: "srn:secret:acme-api/TOK_SECRET" } },
          async () => ({}),
        );
        export const internalDoor = defineDoor({
          door: "srn:door:acme-api/internal",
          accepts: ["srn:obj:acme-api/Token#ok"],
          guards: [],
        });
      `,
    );
    expect(runBun(BIN_V1, ["check", baseJson, repoDir]).code).toBe(1);
    const actionFail = runBun(ACTION_SCRIPT, [
      "--schema-version", "v1", "--cwd", repoDir, "--event", eventFile, "--comment-out", commentOut, "--dry-run",
    ]);
    expect(actionFail.code).toBe(1);
    expect(readFileSync(commentOut, "utf8")).toContain("## Pragma v1 Posture Diff — FAIL");
    expect(readFileSync(commentOut, "utf8")).toContain("posture-guard-removed");
  });

  // admits: integration: runs real bin/pragma-v1.ts lint, check --base, and action-run.ts subprocesses on an on-disk TS+Python git repo verifying exit 1 on open:{}/open:{because:""}/open:true and standalone door org#ctx-admin@1 -> session#cookie@1
  test("fails_cli_lint_and_check_on_unjustified_open_and_cross_object_widening", () => {
    const work = mkdtempSync(join(scratchBase, "pragma-v1-posture-cli-"));
    tempDirs.push(work);
    const repoDir = join(work, "estate");
    mkdirSync(join(repoDir, "apps/acme-api/src"), { recursive: true });
    mkdirSync(join(repoDir, "services/acme-py"), { recursive: true });

    const baseTs = `
      export const OrgObj = defineObject({
        id: "srn:obj:acme/org",
        states: { "ctx-admin": { kind: "minted", owner: "acme" } },
      });
      export const SessionObj = defineObject({
        id: "srn:obj:acme/session",
        states: { cookie: "entry" },
      });
      export const adminDoor = defineDoor({
        door: "srn:door:acme-api/admin",
        exposure: "public",
        accepts: ["srn:obj:acme/org#ctx-admin@1"],
      });
    `;
    const basePy = `
OrgObj = define_object(id="srn:obj:acme/org", states={"ctx-admin": {"kind": "minted", "owner": "acme"}})
SessionObj = define_object(id="srn:obj:acme/session", states={"cookie": "entry"})
define_door(door="srn:door:acme-py/admin", exposure="public", accepts=["srn:obj:acme/org#ctx-admin@1"])
`;
    writeFileSync(join(repoDir, "apps/acme-api/src/index.ts"), baseTs);
    writeFileSync(join(repoDir, "services/acme-py/app.py"), basePy);

    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.email", "ci@example.com"]);
    git(repoDir, ["config", "user.name", "CI Bot"]);
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "initial commit"]);
    const baseSha = git(repoDir, ["rev-parse", "HEAD"]);

    // 1. Standalone TS + Python door cross-object minted -> entry widening (no downstream calls change) -> check exits 1
    writeFileSync(
      join(repoDir, "apps/acme-api/src/index.ts"),
      baseTs.replace('accepts: ["srn:obj:acme/org#ctx-admin@1"]', 'accepts: ["srn:obj:acme/session#cookie@1"]'),
    );
    writeFileSync(
      join(repoDir, "services/acme-py/app.py"),
      basePy.replace('accepts=["srn:obj:acme/org#ctx-admin@1"]', 'accepts=["srn:obj:acme/session#cookie@1"]'),
    );
    const widenCheck = runBun(BIN_V1, ["check", "--base", baseSha, "--cwd", repoDir, "--json"]);
    expect(widenCheck.code).toBe(1);
    const widenJson = JSON.parse(widenCheck.stdout) as { ok: boolean; blocking: number; findings: { slug: string; symbol: string }[] };
    expect(widenJson.ok).toBe(false);
    expect(widenJson.blocking).toBe(2);
    const widenedSyms = widenJson.findings.filter((f) => f.slug === "posture-state-widened").map((f) => f.symbol);
    expect(widenedSyms).toContain("srn:door:acme-api/admin");
    expect(widenedSyms).toContain("srn:door:acme-py/admin");

    // 2. TS & Python open: {}, open: { because: "" }, open: true on defineDoor and defineClient -> lint & check exit 1
    for (const [tsOpen, pyOpen] of [
      ["{}", "{}"],
      ['{ because: "" }', '{"because": ""}'],
      ["true", "True"],
    ] as const) {
      writeFileSync(
        join(repoDir, "apps/acme-api/src/index.ts"),
        `${baseTs}
        export const openDoor = defineDoor({ door: "srn:door:acme-api/open-test", exposure: "public", open: ${tsOpen} });
        export const openClient = defineClient({ to: "srn:door:acme-api/open-test", via: "https", open: ${tsOpen} });
      `,
      );
      writeFileSync(
        join(repoDir, "services/acme-py/app.py"),
        `${basePy}
define_door(door="srn:door:acme-py/open-test", exposure="public", open=${pyOpen})
define_client(to="srn:door:acme-py/open-test", via="https", open=${pyOpen})
`,
      );

      const lintRes = runBun(BIN_V1, ["lint", repoDir, "--json"]);
      expect(lintRes.code, `lint for ${tsOpen}`).toBe(1);
      const lintJson = JSON.parse(lintRes.stdout) as { ok: boolean; findings: { slug: string }[] };
      expect(lintJson.ok).toBe(false);
      expect(lintJson.findings.filter((f) => f.slug === "posture-open-unjustified").length).toBe(4);

      const checkRes = runBun(BIN_V1, ["check", "--base", baseSha, "--cwd", repoDir, "--json"]);
      expect(checkRes.code, `check for ${tsOpen}`).toBe(1);
      const checkJson = JSON.parse(checkRes.stdout) as { ok: boolean; blocking: number; findings: { slug: string }[] };
      expect(checkJson.ok).toBe(false);
      expect(checkJson.findings.filter((f) => f.slug === "posture-open-unjustified").length).toBe(4);
    }

    // 3. Action v1 with PRAGMA_RUN_LINT=false still fails closed on open: {} and avoids duplicate rows when both run
    const eventFile = join(work, "event.json");
    writeFileSync(
      eventFile,
      JSON.stringify({
        repository: { full_name: "example/acme-v1-posture" },
        pull_request: { number: 12, base: { sha: baseSha, ref: "main" } },
      }),
    );
    const commentOut = join(work, "action-comment.md");
    const actionCheckOnly = runBun(
      ACTION_SCRIPT,
      ["--schema-version", "1.0.0-alpha1", "--cwd", repoDir, "--event", eventFile, "--comment-out", commentOut, "--dry-run"],
      { PRAGMA_RUN_LINT: "false", PRAGMA_RUN_CHECK: "true" },
    );
    expect(actionCheckOnly.code).toBe(1);
    expect(readFileSync(commentOut, "utf8")).toContain("posture-open-unjustified");

    const actionBoth = runBun(
      ACTION_SCRIPT,
      ["--schema-version", "1.0.0-alpha1", "--cwd", repoDir, "--event", eventFile, "--comment-out", commentOut, "--dry-run"],
      { PRAGMA_RUN_LINT: "true", PRAGMA_RUN_CHECK: "true" },
    );
    expect(actionBoth.code).toBe(1);
    const bothMd = readFileSync(commentOut, "utf8");
    const openRows = bothMd.split("\n").filter((l) => l.includes("`posture-open-unjustified`"));
    expect(openRows.length).toBe(4);
  });
});
