import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { assembleV1Graph, diffV1Graphs, inspectV2, verifyV1, verifyV2 } from "../src/core/index";
import { addClient, addDoor, loadV1Workspace, loadV2Workspace, parseV1InfraConfigText, scaffoldService } from "../src/io/index";
import { ARCH_ESTATE } from "./support/arch-estate";

const REPO_ROOT = resolve(import.meta.dir, "..");
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const CLEAN_ESTATE = `import { defineEstate } from "@sibylline-labs/pragma";
import { ArchPropertyPack } from "@sibylline-labs/pragma/arch";

export default defineEstate({ name: "acme", packs: [ArchPropertyPack] });
`;

function cleanEstate(): string {
  const root = mkdtempSync(join(tmpdir(), "pragma-verbs-clean-"));
  dirs.push(root);
  writeFileSync(join(root, "pragma.ts"), CLEAN_ESTATE);
  return root;
}

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "pragma-verbs-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(ARCH_ESTATE)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const errorsOf = (root: string) => verifyV2(loadV2Workspace(root)).errors;

describe("inspect", () => {
  // admits: a slice longer than ten lines defeats the verb's purpose (one cheap read in place of an rg/Read loop).
  test("every service, door and object slice fits in ten lines", () => {
    const ws = loadV2Workspace(repo());
    for (const s of ws.services) expect(inspectV2(ws, s.name)!.split("\n").length).toBeLessThanOrEqual(10);
    const door = inspectV2(ws, "srn:door:olympus-checks/rpc")!;
    expect(door).toContain("allowedCallers [olympus-gateway]");
    const obj = inspectV2(ws, "CheckRun")!;
    expect(obj).toContain("owner olympus-checks");
    expect(obj.split("\n").length).toBeLessThanOrEqual(10);
    expect(inspectV2(ws, "nope")).toBeNull();
  });

  // admits: the service slice must carry the facts an agent would otherwise grep for (archetype, doors, clients).
  test("service slice names archetype, tenant, doors and clients", () => {
    const out = inspectV2(loadV2Workspace(repo()), "olympus-gateway")!;
    expect(out).toContain("archetype EdgeGateway");
    expect(out).toContain("api(public)");
    expect(out).toContain("checks->srn:door:olympus-checks/rpc[binding]");
  });
});

describe("add client / add door", () => {
  // admits: a refused edit that leaves any byte behind would poison the next verify; also pins the IngestWorker redirect.
  test("a vendor client on an OrgPlane is refused, bytes restored, IngestWorker suggested", () => {
    const root = repo();
    const file = join(root, "apps/accounts/pragma.ts");
    const before = readFileSync(file);
    const res = addClient(root, "olympus-accounts", { key: "logfire", to: "srn:res:logfire/service/logfire", via: "https" });
    expect(res.ok).toBe(false);
    expect(res.snippet).toBeUndefined();
    expect(res.redirect).toContain("pragma scaffold service logfire-ingest --archetype IngestWorker");
    expect(res.redirect!.includes("\n")).toBe(false);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(errorsOf(root)).toHaveLength(0);
  });

  // admits: a passing edit must persist and return only the inserted text; olympus-checks has no clients section, so this also pins section creation.
  test("a compliant client is kept and only its snippet is returned", () => {
    const root = repo();
    const res = addClient(root, "olympus-checks", { key: "events", to: "srn:res:cloudflare/queue/events", via: "queue:push" });
    expect(res.redirect).toBeUndefined();
    expect(res.ok).toBe(true);
    expect(res.snippet).toContain("events: defineClient({");
    expect(readFileSync(join(root, "apps/checks/pragma.ts"), "utf8")).toContain(res.snippet!);
  });

  // admits: a door must land in an existing `doors` section and leave the estate at zero errors.
  test("adds a door to an existing doors section and verifies clean", () => {
    const root = repo();
    const res = addDoor(root, "olympus-checks", { key: "admin", accepts: ["srn:obj:olympus/org#ctx"], entrypoint: "ChecksAdminEntrypoint", allowedCallers: ["olympus-gateway"] });
    expect(res.ok).toBe(true);
    expect(loadV2Workspace(root).services.find((s) => s.name === "olympus-checks")!.doors.map((d) => d.key)).toContain("admin");
    expect(errorsOf(root)).toHaveLength(0);
  });

  // admits: a duplicate key would write a second definition silently; unknown service must not touch disk.
  test("duplicate key and unknown service are refused without writing", () => {
    const root = repo();
    const file = join(root, "apps/checks/pragma.ts");
    const before = readFileSync(file);
    expect(addDoor(root, "olympus-checks", { key: "rpc", accepts: ["x"] }).ok).toBe(false);
    expect(addDoor(root, "ghost", { key: "a", accepts: ["x"] }).redirect).toContain("not found");
    expect(readFileSync(file).equals(before)).toBe(true);
  });
});

describe("scaffold service", () => {
  // admits: the verb's contract is a zero-error bounded context in one call, for both archetypes.
  test.each(["DomainWorker", "IngestWorker"] as const)("%s scaffold verifies with 0 errors", (archetype) => {
    const root = repo();
    const res = scaffoldService(root, { name: "olympus-notify", archetype, domain: "notify" });
    expect(res.ok).toBe(true);
    expect(errorsOf(root)).toHaveLength(0);
    expect(loadV2Workspace(root).services.map((s) => s.name)).toContain("olympus-notify");
  });

  // admits: a scaffold that fails verification must leave no directory behind; existing services are never overwritten.
  test("refuses an existing service and rolls back an invalid scaffold", () => {
    const root = repo();
    expect(scaffoldService(root, { name: "olympus-checks", archetype: "DomainWorker" }).ok).toBe(false);
    const bare = mkdtempSync(join(tmpdir(), "pragma-verbs-bare-"));
    dirs.push(bare);
    writeFileSync(join(bare, "pragma.ts"), 'export default defineEstate({ name: "bare" });\n');
    const res = scaffoldService(bare, { name: "bare-svc", archetype: "DomainWorker" });
    expect(res.ok).toBe(false);
    expect(existsSync(join(bare, "apps/bare-svc"))).toBe(false);
  });

  // admits: boundary-io: verifies generated IngestWorker cloudflare.config.ts parses into matching queueProducers for default and custom --queue SRNs; static types cannot validate generated config text
  test.each([
    ["default queue", undefined, "srn:res:cloudflare/queue/events"],
    ["custom queue", "srn:res:cloudflare/queue/billing-events", "srn:res:cloudflare/queue/billing-events"],
  ])("IngestWorker scaffold binds %s producer in cloudflare.config.ts and passes v1+v2 verification", (_label, queue, expectedSrn) => {
    const root = cleanEstate();
    const res = scaffoldService(root, { name: "paywell-ingest", archetype: "IngestWorker", ...(queue ? { queue } : {}) });
    expect(res.ok).toBe(true);
    const cfgPath = join(root, "apps/paywell-ingest/cloudflare.config.ts");
    const infra = parseV1InfraConfigText("paywell-ingest", "apps/paywell-ingest/cloudflare.config.ts", readFileSync(cfgPath, "utf8"));
    expect([...infra.queueProducers]).toEqual([expectedSrn]);
    expect(infra.exposure.exposure).toBe("public");
    const v1Ws = loadV1Workspace(root);
    const assembled = assembleV1Graph(v1Ws);
    expect(verifyV1(v1Ws, assembled).errors).toEqual([]);
    expect(verifyV2(loadV2Workspace(root), { graph: assembled.graph }).errors).toEqual([]);
  });

  // admits: integration: verifies DomainWorker scaffold writes binding-only cloudflare.config.ts with own Durable Object binding and emits zero posture-exposure-widened warnings against base
  test("DomainWorker scaffold writes binding-only config with own Durable Object binding and zero diff warnings", () => {
    const root = cleanEstate();
    const baseGraph = assembleV1Graph(loadV1Workspace(root)).graph;
    const res = scaffoldService(root, { name: "paywell-billing", archetype: "DomainWorker" });
    expect(res.ok).toBe(true);
    const cfgText = readFileSync(join(root, "apps/paywell-billing/cloudflare.config.ts"), "utf8");
    const infra = parseV1InfraConfigText("paywell-billing", "apps/paywell-billing/cloudflare.config.ts", cfgText);
    expect(infra.exposure.exposure).toBe("binding");
    expect(cfgText).toContain('bindings.durableObject({ worker: "paywell-billing", exportName: "BillingTenant" })');
    const v1Ws = loadV1Workspace(root);
    const assembled = assembleV1Graph(v1Ws);
    expect(verifyV1(v1Ws, assembled).errors).toEqual([]);
    expect(diffV1Graphs(baseGraph, assembled.graph).findings).toEqual([]);
  });

  // admits: algorithmic: pins fail-closed SRN validation and zero-file rollback on malformed, bare-name, and non-Cloudflare --queue branches
  test.each([
    "events",
    "srn:res:aws/queue/events",
    "srn:door:paywell/webhook",
    "srn:res:cloudflare/queue",
  ])("IngestWorker scaffold refuses invalid queue '%s' without writing files", (queue) => {
    const root = cleanEstate();
    const res = scaffoldService(root, { name: "paywell-ingest", archetype: "IngestWorker", queue });
    expect(res.ok).toBe(false);
    expect(res.redirect).toContain("srn:res:cloudflare/queue/");
    expect(existsSync(join(root, "apps/paywell-ingest"))).toBe(false);
  });
});

describe("cli", () => {
  const run = (cwd: string, ...args: string[]) => {
    const { BUN_CONFIG_VERBOSE_FETCH: _, ...env } = process.env;
    const r = spawnSync("bun", ["--no-env-file", join(REPO_ROOT, "bin/pragma.ts"), ...args, "--cwd", cwd], { cwd: REPO_ROOT, env, encoding: "utf8" });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

  // admits: the exit code and stream contract agents key on: 1 + one stderr line on refusal, 0 + snippet on stdout on pass.
  test("add client refusal exits 1 with one line; scaffold then inspect succeed", () => {
    const root = repo();
    const refused = run(root, "add", "client", "olympus-accounts", "--key", "lf", "--to", "srn:res:logfire/service/logfire", "--via", "https");
    expect(refused.code).toBe(1);
    expect(refused.err.trim().split("\n")).toHaveLength(1);
    expect(refused.out).toBe("");
    const made = run(root, "scaffold", "service", "olympus-notify", "--archetype", "DomainWorker", "--domain", "notify");
    expect(made.code).toBe(0);
    expect(made.out).toContain('defineService("olympus-notify"');
    const seen = run(root, "inspect", "olympus-notify");
    expect(seen.code).toBe(0);
    expect(seen.out.trim().split("\n").length).toBeLessThanOrEqual(10);
  }, 60_000);

  // admits: boundary-io: exercises the real CLI subprocess for scaffold service followed by pragma lint across every supported archetype and custom --queue to prevent via-config-mismatch regressions
  test.each([
    ["IngestWorker (default queue)", ["scaffold", "service", "paywell-ingest", "--archetype", "IngestWorker"]],
    ["IngestWorker (custom queue)", ["scaffold", "service", "stripe-ingest", "--archetype", "IngestWorker", "--queue", "srn:res:cloudflare/queue/billing-events"]],
    ["DomainWorker", ["scaffold", "service", "paywell-billing", "--archetype", "DomainWorker"]],
  ])("scaffold service %s followed by pragma lint exits 0 with 0 findings", (_label, scaffoldArgs) => {
    const root = cleanEstate();
    const made = run(root, ...scaffoldArgs);
    expect(made.code).toBe(0);
    const linted = run(root, "lint", root, "--json");
    expect(linted.code).toBe(0);
    const report = JSON.parse(linted.out) as { ok: boolean; errors: number; warnings: number; findings: unknown[] };
    expect(report.ok).toBe(true);
    expect(report.errors).toBe(0);
    expect(report.warnings).toBe(0);
    expect(report.findings).toEqual([]);
  }, 60_000);
});
