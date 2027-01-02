import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assembleV1Graph, diffV1Graphs, verifyV1, verifyV2 } from "../src/core/index";
import { validateGraphV1, type V1Observations } from "../src/contracts/index";
import { loadV1Workspace, loadV2Workspace } from "../src/io/index";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

type Files = Readonly<Record<string, string>>;

function tree(files: Files): string {
  const root = mkdtempSync(join(tmpdir(), "projection-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

function read(files: Files) {
  const root = tree(files);
  const ws = loadV1Workspace(root, { sourceName: "acme" });
  const assembled = assembleV1Graph(ws);
  const kernel = verifyV2(loadV2Workspace(root), { graph: assembled.graph, nowMs: 0 });
  return { graph: assembled.graph, slugs: [...verifyV1(ws, assembled).findings, ...kernel.findings].map((f) => `${f.slug}|${f.symbol}`) };
}

const service = (name: string, body = "") => `export default defineService("${name}", { archetype: Any, ${body} });`;

const SHARED: Files = {
  "pragma.ts": `export const Any = defineArchetype("Any", { summary: "No limits.", graph: {} });`,
  "packages/shared/src/objects.ts": `
    /** @pragma:obj srn:obj:acme/org#ctx@1 */
    export type OrgCtx = { id: string };
    defineObject({ id: "srn:obj:acme/tick", version: "2", states: { due: { kind: "entry" } } });
    defineObject({ id: "srn:obj:acme/note", version: "1", states: { sent: { kind: "entry" } } });
    defineEnvelope({ id: "srn:wire:acme/bus@1" });`,
  "apps/caller/pragma.ts": service("caller", `clients: { jobs: defineClient({ to: "srn:svc:jobs" }) }`),
  "apps/caller/src/x.ts": `defineClient({ to: "srn:door:jobs/rpc", in: ["srn:obj:acme/org#ctx@1"] });`,
  "apps/vault/pragma.ts": service("vault"),
  "apps/vault/src/x.ts": `defineDoor({ door: "srn:door:vault/read", exposure: "binding", accepts: ["srn:obj:acme/org#ctx@1"] });`,
  "apps/bus/pragma.ts": service("bus"),
  "apps/bus/src/x.ts": `queueDoor({ door: "srn:door:bus/ingest", queue: "events", accepts: ["srn:obj:acme/note#sent@1"], envelope: "srn:wire:acme/bus@1" });`,
};

const IN_SOURCE = `
  defineDoor({ door: "srn:door:jobs/rpc", exposure: "binding", accepts: ["srn:obj:acme/org#ctx@1"], returns: ["srn:obj:acme/note#sent@1"], guards: ["srn:flag:jobs/ON"], impact_floor: "U1" });
  defineDoor({ door: "srn:door:jobs/sweep", exposure: "cron", via: "cron", from: "srn:res:cloudflare/cron/jobs", accepts: ["srn:obj:acme/tick#due@2"] });
  defineClient({ to: "srn:door:vault/read", from: "srn:door:jobs/rpc", in: ["srn:obj:acme/org#ctx@1"] });
  defineClient({ to: "srn:res:cloudflare/queue/events", via: "queue:push", envelope: "srn:wire:acme/bus@1", in: ["srn:obj:acme/note#sent@1"] });
  defineClient({ to: "srn:res:mailer/service/mailer" });
  defineClient({ to: "srn:res:public-web/fetch", open: { because: "fetches a public page" } });`;

const DOORS = `doors: {
  rpc: defineDoor({ door: "srn:door:jobs/rpc", exposure: "binding", accepts: ["srn:obj:acme/org#ctx"], returns: ["srn:obj:acme/note#sent"], guards: ["srn:flag:jobs/ON", "jobs:run"], impactFloor: "U1" }),
  sweep: defineDoor({ door: "srn:door:jobs/sweep", exposure: "cron", accepts: ["srn:obj:acme/tick#due"] }),
},`;
const CLIENTS = `clients: {
  vault: defineClient({ to: "srn:door:vault/read", from: "srn:door:jobs/rpc", in: ["srn:obj:acme/org#ctx"] }),
  events: defineClient({ to: "srn:res:cloudflare/queue/events", via: "queue:push", envelope: "srn:wire:acme/bus", in: ["srn:obj:acme/note#sent"] }),
  mailer: defineClient({ to: "srn:res:mailer/service/mailer", via: "https" }),
  web: defineClient({ to: "srn:res:public-web/fetch", via: "https", open: { because: "fetches a public page" } }),
},`;
const VENDORS = `vendors: ["mailer/service/mailer", "public-web/fetch"],`;
const DECLARED = service("jobs", `${VENDORS} ${DOORS} ${CLIENTS}`);

const inSource = read({ ...SHARED, "apps/jobs/src/pragma-v1.ts": IN_SOURCE, "apps/jobs/pragma.ts": service("jobs", VENDORS) });

describe("defineService doors and clients in GraphV1", () => {
  // admits: integration: doors and clients moved from source into pragma.ts left the graph, so callers failed as contract-target-missing and vendors as stale; the disk loader, assembler and both gate sets must agree
  test("moving a service's boundaries from source into pragma.ts keeps the graph and every gate clean", () => {
    const moved = read({ ...SHARED, "apps/jobs/pragma.ts": DECLARED });
    expect(diffV1Graphs(inSource.graph, moved.graph)).toMatchObject({ status: "same", findings: [] });
    expect(moved.slugs).toEqual([]);
    const from = (id: string) => [...moved.graph.nodes, ...moved.graph.edges].find((x) => x.id === id)?.provenance;
    expect([
      from("srn:door:jobs/rpc"), from("calls:srn:res:cloudflare/cron/jobs->srn:door:jobs/sweep"),
      from("calls:srn:svc:jobs->srn:res:mailer/service/mailer"), from("srn:door:vault/read"),
    ]).toEqual(["declared", "declared", "declared", "authored"]);
  });

  // admits: algorithmic: merging both declarations would list accepts twice and draw a second edge from the service beside the one from its door
  test("a boundary declared in both places keeps its source declaration once", () => {
    const coarse = DECLARED.replace('to: "srn:door:vault/read", from: "srn:door:jobs/rpc", in: ["srn:obj:acme/org#ctx"]', 'to: "srn:svc:vault"');
    const both = read({ ...SHARED, "apps/jobs/src/pragma-v1.ts": IN_SOURCE, "apps/jobs/pragma.ts": coarse });
    expect(both.graph.edges).toEqual(inSource.graph.edges);
    expect(both.graph.nodes).toEqual(inSource.graph.nodes);
    expect(both.slugs.filter((s) => s.startsWith("arch-"))).toEqual([]);
  });

  // admits: algorithmic: a projected declaration counted as source would match itself, and no client or vendor could ever be stale again
  test("a projected declaration does not hide a stale one", () => {
    const partial = `defineClient({ to: "srn:res:mailer/service/mailer" });`;
    const stale = (files: Files) => read({ ...SHARED, ...files }).slugs.filter((s) => s.startsWith("arch-declaration-stale")).sort();
    expect(stale({ "apps/jobs/src/x.ts": partial, "apps/jobs/pragma.ts": DECLARED })).toEqual(
      ["events", "public-web/fetch", "vault", "web"].map((s) => `arch-declaration-stale|${s}`),
    );
    expect(stale({ "apps/jobs/pragma.ts": service("jobs", `vendors: ["unused/service/x"], ${CLIENTS}`) })).toEqual(["arch-declaration-stale|unused/service/x"]);
  });

  // admits: algorithmic: guessing between two declared versions would let a door accept one it never named, and a planned service has no running door to call
  test("an ambiguous version stays unversioned and a planned service is left out", () => {
    const second = "/** @pragma:obj srn:obj:acme/org#ctx@2 */\nexport type OrgCtx2 = { id: string };";
    const two = read({ ...SHARED, "packages/shared/src/next.ts": second, "apps/jobs/pragma.ts": DECLARED });
    expect(two.graph.nodes.find((n) => n.id === "srn:door:jobs/rpc")?.accepts).toEqual(["srn:obj:acme/org#ctx"]);
    expect(two.slugs).toContain("contract-version-mismatch|defineClient");
    const planned = read({ ...SHARED, "apps/jobs/pragma.ts": service("jobs", `planned: "next quarter", ${DOORS}`) });
    expect(planned.graph.nodes.filter((n) => n.kind === "door" && n.owner === "jobs" && n.provenance === "declared")).toEqual([]);
  });
});

const anchor = (srn: string) => `anchor: { srn: "${srn}", probe: "deploy:${srn.slice("srn:res:".length)}", ttlSeconds: 180, onStale: "freeze" }`;
const ANCHORED = service("jobs", `vendors: ["mailer/service/mailer"], doors: {
  sweep: defineDoor({ door: "srn:door:jobs/sweep", exposure: "cron", accepts: ["srn:obj:acme/tick#due"], ${anchor("srn:res:acme/schedule")} }),
}, clients: {
  mailer: defineClient({ to: "srn:res:mailer/service/mailer", via: "https", ${anchor("srn:res:mailer/service/mailer")} }),
},`);
const CRON_EDGE = "calls:srn:res:cloudflare/cron/jobs->srn:door:jobs/sweep";
const MAIL_EDGE = "calls:srn:svc:jobs->srn:res:mailer/service/mailer";

describe("declared anchors in GraphV1", () => {
  const project = (files: Files, observations?: V1Observations) => {
    const { graph } = assembleV1Graph(loadV1Workspace(tree(files), { sourceName: "acme" }), { observations });
    return {
      node: (id: string) => graph.nodes.find((n) => n.id === id),
      anchors: (id: string) => graph.edges.flatMap((e) => (e.id === id && e.type === "calls" ? [e.trust_anchors] : []))[0],
    };
  };
  const mail = { srn: "srn:res:mailer/service/mailer", probe: "deploy:mailer/service/mailer", ttl_seconds: 180 };
  const schedule = { srn: "srn:res:acme/schedule", probe: "deploy:acme/schedule", ttl_seconds: 180 };

  // admits: integration: the anchor was parsed and then dropped, so the resource had no probe and the call no anchor
  test("a client and a door anchor describe their resource and anchor the edge they draw", () => {
    const g = project({ ...SHARED, "apps/jobs/pragma.ts": ANCHORED });
    expect(g.node(mail.srn)).toMatchObject({ probe: mail.probe, ttl_seconds: 180 });
    expect(g.node(schedule.srn)).toMatchObject({ probe: schedule.probe, ttl_seconds: 180 });
    expect(g.anchors(MAIL_EDGE)).toEqual(mail);
    expect(g.anchors(CRON_EDGE)).toEqual(schedule);
  });

  // admits: algorithmic: observations must reach both the node and the edge leaf, or a stale anchor reads as unobserved
  test("observations overlay the node and the edge", () => {
    const seen = { observed: true, observed_at: "2026-01-01T00:00:00Z", stale: false, deploy_sha: "a".repeat(40), env: "prod" };
    const g = project({ ...SHARED, "apps/jobs/pragma.ts": ANCHORED }, { anchors: [{ srn: mail.srn, ...seen }, { srn: schedule.srn, ...seen }], service_envs: {} });
    expect(g.node(mail.srn)).toMatchObject(seen);
    expect(g.node(schedule.srn)).toMatchObject(seen);
    expect(g.anchors(MAIL_EDGE)).toEqual({ ...mail, ...seen });
    expect(g.anchors(CRON_EDGE)).toEqual({ ...schedule, ...seen });
  });

  // admits: integration: an anchor observed false counted as an anchor on the call, so no gate said it was never observed
  test("an anchor observed false warns on the call it anchors, in both verifiers", () => {
    const observations: V1Observations = { anchors: [{ srn: mail.srn, observed: false }, { srn: schedule.srn, observed: true }], service_envs: {} };
    const ws = loadV1Workspace(tree({ ...SHARED, "apps/jobs/pragma.ts": ANCHORED }), { sourceName: "acme" });
    const assembled = assembleV1Graph(ws, { observations });
    const result = verifyV1(ws, assembled, { observations });
    const unobserved = result.findings.filter((f) => f.slug === "trust-anchor-unobserved");
    expect(unobserved.map((f) => [f.tier, f.file, f.symbol])).toEqual([["warn", "apps/jobs/pragma.ts", expect.any(String)]]);
    expect(result.errors).toEqual(verifyV1(ws, assembleV1Graph(ws)).errors);
    expect(validateGraphV1(assembled.graph, observations).filter((f) => f.slug === "trust-anchor-unobserved")).toEqual(unobserved);
  });

  // admits: integration: an anchor observed true but marked stale or past its TTL raised no finding unless it froze
  test.each([
    ["marked stale", { stale: true }, ["warn"]],
    ["past its TTL", { observed_at: "2027-01-01T00:00:00Z", ttl_seconds: 60 }, ["warn"]],
    ["inside its TTL", { observed_at: "2027-01-01T00:59:00Z", ttl_seconds: 7200 }, []],
    ["holding a TTL and no observation time", { ttl_seconds: 60 }, ["warn"]],
  ])("a call anchor %s is judged in both verifiers", (_, freshness, tiers) => {
    const nowMs = Date.parse("2027-01-01T01:00:00Z");
    const observations: V1Observations = { anchors: [{ srn: mail.srn, observed: true, ...freshness }], service_envs: {} };
    const ws = loadV1Workspace(tree({ ...SHARED, "apps/jobs/pragma.ts": ANCHORED }), { sourceName: "acme" });
    const assembled = assembleV1Graph(ws, { observations });
    const stale = verifyV1(ws, assembled, { observations, nowMs }).findings.filter((f) => f.slug === "trust-anchor-stale");
    expect(stale.map((f) => f.tier)).toEqual(tiers as "warn"[]);
    expect(validateGraphV1(assembled.graph, observations, nowMs).filter((f) => f.slug === "trust-anchor-stale")).toEqual(stale);
  });

  // admits: integration: declared ttlSeconds and observed ttl_seconds took opposite precedence between freeze and warn, so they disagreed on staleness
  test.each([
    ["declared shorter than observed and age in between", 180, 7200, "2027-01-01T00:00:00Z", 180],
    ["observed shorter than declared and age in between", 7200, 60, "2027-01-01T00:00:00Z", 60],
    ["age inside both TTLs", 180, 7200, "2027-01-01T00:59:00Z", null],
  ])("freeze and warn agree when %s", (_, declaredTtl, observedTtl, observedAt, expectedTtl) => {
    const nowMs = Date.parse("2027-01-01T01:00:00Z");
    const anchored = ANCHORED.replaceAll("ttlSeconds: 180", `ttlSeconds: ${declaredTtl}`);
    const root = tree({ ...SHARED, "apps/jobs/pragma.ts": anchored });
    const observations: V1Observations = {
      anchors: [{ srn: mail.srn, observed: true, observed_at: observedAt, ttl_seconds: observedTtl }],
      service_envs: {},
    };
    const ws = loadV1Workspace(root, { sourceName: "acme" });
    const assembled = assembleV1Graph(ws, { observations });
    const frozen = verifyV2(loadV2Workspace(root), { graph: assembled.graph, observations, nowMs }).findings
      .filter((f) => f.slug === "finance-anchor-frozen" && f.message.includes(mail.srn));
    const stale = verifyV1(ws, assembled, { observations, nowMs }).findings
      .filter((f) => f.slug === "trust-anchor-stale");
    const graphStale = validateGraphV1(assembled.graph, observations, nowMs)
      .filter((f) => f.slug === "trust-anchor-stale");
    expect(frozen.map((f) => f.tier)).toEqual(expectedTtl === null ? [] : ["error"]);
    expect(stale.map((f) => f.tier)).toEqual(expectedTtl === null ? [] : ["warn"]);
    expect(graphStale).toEqual(stale);
    if (expectedTtl !== null) {
      expect(frozen[0]!.message).toContain(`${expectedTtl}s TTL`);
      expect(stale[0]!.message).toContain(`${expectedTtl}s TTL`);
    }
  });

  // admits: algorithmic: the source declaration wins the dedupe and source cannot express an anchor, so it would be lost
  test("a client also declared in source keeps the pragma.ts anchor", () => {
    const g = project({ ...SHARED, "apps/jobs/pragma.ts": ANCHORED, "apps/jobs/src/x.ts": `defineClient({ to: "srn:res:mailer/service/mailer" });` });
    expect(g.anchors(MAIL_EDGE)).toEqual(mail);
  });

  // admits: algorithmic: a source call to the service covers two declared door calls, and keeping one anchor drops the other
  test("one source client keeps the anchor of every declared client it replaces", () => {
    const two = service("jobs", `clients: {
      read: defineClient({ to: "srn:door:vault/read", ${anchor("srn:res:acme/read")} }),
      write: defineClient({ to: "srn:door:vault/write", ${anchor("srn:res:acme/write")} }),
    },`);
    const g = project({ ...SHARED, "apps/jobs/pragma.ts": two, "apps/jobs/src/x.ts": `defineClient({ to: "srn:svc:vault" });` });
    expect(g.anchors("calls:srn:svc:jobs->srn:svc:vault")).toMatchObject({ allOf: [{ srn: "srn:res:acme/read" }, { srn: "srn:res:acme/write" }] });
  });

  // admits: boundary-io: a probe nothing can run would otherwise silence trust-unanchored-path
  test("an anchor with an unrunnable probe anchors nothing", () => {
    const g = project({ ...SHARED, "apps/jobs/pragma.ts": ANCHORED.replace("deploy:mailer/service/mailer", "trust me") });
    expect(g.anchors(MAIL_EDGE)).toBeNull();
    expect(g.node(mail.srn)?.probe).toBeUndefined();
  });
});
