import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assembleV1Graph, diffV1Graphs, verifyV1, verifyV2 } from "../src/core/index";
import { loadV1Workspace, loadV2Workspace } from "../src/io/index";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

type Files = Readonly<Record<string, string>>;

function read(files: Files) {
  const root = mkdtempSync(join(tmpdir(), "projection-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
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
