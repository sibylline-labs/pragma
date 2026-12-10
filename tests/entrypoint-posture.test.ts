import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SCHEMA_VERSION, type GraphIngest, type Node } from "../src/contracts/graph-schema";
import { checkEntrypointPosture } from "../src/core/policy/posture";

const REPO_ROOT = resolve(import.meta.dir, "..");
const BIN_PATH = join(REPO_ROOT, "bin/pragma.ts");
const scratchBase = join(REPO_ROOT, "data/scratch");
mkdirSync(scratchBase, { recursive: true });
const tempRoots: string[] = [];

afterAll(() => {
  for (const d of tempRoots) rmSync(d, { recursive: true, force: true });
});

const door = (id: string, f: Partial<Node>): Node => ({ id: `srn:entrypoint:${id}`, kind: "entrypoint", name: id, status: "active", declarations: [], ...f });
const graph = (nodes: Node[], provides: [string, string][] = []): GraphIngest => ({
  schema_version: SCHEMA_VERSION,
  source: "t",
  generated_at: "2026-01-01T00:00:00.000Z",
  nodes,
  edges: provides.map(([from, to]) => ({ id: `provides:${from}->${to}`, type: "provides", from, to, declarations: [] })),
  observations: [],
  verdicts: [],
  bindings: [],
  proposals: [],
  probe_definitions: [],
});

describe("G-Posture: base -> head entrypoint regressions", () => {
  // admits: algorithmic: each monotonic regression is judged on its own field, and an unchanged door is silent
  test("flags auth weakening, principal widening and dangling delegation; reports widened exposure", () => {
    const admin = door("gw/admin", { exposure: "public", auth: [{ kind: "bearer" }], principals: ["admin"] });
    const base = graph([admin]);
    expect(checkEntrypointPosture(base, base)).toEqual({ blocking: [], notices: [] });

    const rules = (head: GraphIngest, from = base) => {
      const r = checkEntrypointPosture(from, head);
      return { blocking: r.blocking.map((f) => f.rule), notices: r.notices.map((f) => f.rule) };
    };
    expect(rules(graph([{ ...admin, auth: [{ kind: "none", because: "x" }] }]))).toEqual({ blocking: ["auth-weakened"], notices: [] });
    expect(rules(graph([{ ...admin, auth: undefined }]))).toEqual({ blocking: ["auth-weakened"], notices: [] });
    expect(rules(graph([{ ...admin, principals: ["admin", "user"] }]))).toEqual({ blocking: ["principal-widened"], notices: [] });
    expect(rules(graph([admin, door("gw/jwks", { exposure: "public", auth: [{ kind: "none", because: "keys" }], principals: ["anonymous"] })]))).toEqual({ blocking: [], notices: ["exposure-widened"] });

    const hook = door("gw/hook", { exposure: "webhook", auth: [{ kind: "delegated", verified_by: "srn:service:ingest" }], principals: ["vendor"] });
    const ingest = door("ingest/hook", { exposure: "binding", auth: [{ kind: "webhook-hmac" }], principals: ["vendor"] });
    const verified = graph([hook, ingest], [["srn:service:ingest", ingest.id]]);
    expect(rules(verified, verified)).toEqual({ blocking: [], notices: [] });
    expect(rules(graph([hook, { ...ingest, auth: [{ kind: "none", because: "x" }] }], [["srn:service:ingest", ingest.id]]), verified).blocking).toEqual(["delegated-dangling", "auth-weakened"]);
  });

  // admits: integration: the walking skeleton end to end: pragma check --base on a real git history fails closed when a commit drops the gateway door's auth
  test("pragma check --base fails closed on a synthetic auth drop", () => {
    const repo = mkdtempSync(join(scratchBase, "posture-"));
    tempRoots.push(repo);
    const write = (rel: string, text: string) => {
      mkdirSync(join(repo, rel, ".."), { recursive: true });
      writeFileSync(join(repo, rel), text, "utf8");
    };
    const git = (...args: string[]) => {
      const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const doorSrc = (auth: string) =>
      `export const webhookGithub = defineEntrypoint({ door: "webhook-github", exposure: "webhook", auth: [${auth}], principals: ["vendor"] });\n`;
    write("pragma.yaml", "service: estate\nkind: root\n");
    write(
      "pragma.boundaries.yaml",
      'services:\n  gateway:\n    context: "public edge"\n  ingest-github:\n    context: "webhook verifier"\n  estate:\n    context: "root"\n',
    );
    write("services/gateway/pragma.yaml", "service: gateway\ndiscover:\n  paths: [src]\n");
    write("services/gateway/wrangler.jsonc", `{ "workers_dev": false, "routes": [{ "pattern": "api.example.com", "custom_domain": true }] }`);
    write("services/gateway/src/doors.ts", doorSrc(`{ kind: "delegated", verified_by: "ingest-github" }`));
    write("services/ingest-github/pragma.yaml", "service: ingest-github\ndiscover:\n  paths: [src]\n");
    write("services/ingest-github/wrangler.jsonc", `{ "workers_dev": false }`);
    write("services/ingest-github/src/doors.ts", `export const hook = defineEntrypoint({ door: "webhook", auth: [{ kind: "webhook-hmac" }], principals: ["vendor"] });\n`);
    git("init", "-q", "-b", "main");
    git("config", "user.email", "ci@example.com");
    git("config", "user.name", "CI");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    const base = git("rev-parse", "HEAD");

    const run = (...args: string[]) => {
      const r = spawnSync("bun", ["--no-env-file", "--config=/dev/null", BIN_PATH, ...args], { cwd: repo, encoding: "utf8", timeout: 60_000 });
      return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
    };
    const clean = run("check", "--base", base);
    expect(clean.out).toContain("pragma check: clean");
    expect(clean.code).toBe(0);
    expect(run("lint").code).toBe(0);

    write("services/gateway/src/doors.ts", doorSrc(`{ kind: "none", because: "temporarily open" }`).replace(`["vendor"]`, `["anonymous", "vendor"]`));
    git("commit", "-q", "-am", "drop auth");
    const dropped = run("check", "--base", base);
    expect(dropped.code).toBe(1);
    expect(dropped.out).toContain("auth-weakened srn:entrypoint:gateway/webhook-github");
    expect(dropped.out).toContain("principal-widened srn:entrypoint:gateway/webhook-github");

    const graphOut = run("graph", "--format", "mermaid");
    expect(graphOut.out).toContain("webhook-github · webhook · none");
  });
});
