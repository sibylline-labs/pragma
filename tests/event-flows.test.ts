import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeBoundaryPolicy } from "../src/contracts/policy-schema";
import { assembleGraph } from "../src/core/graph/assemble";
import { renderGraphMermaid } from "../src/core/graph/mermaid";
import { lintEstate } from "../src/core/lint/checks";
import { checkGraph, parseBoundaryGraph } from "../src/core/policy/engine";
import { loadEstate } from "../src/io/workspace";

const scratchBase = join(import.meta.dir, "../data/scratch");
mkdirSync(scratchBase, { recursive: true });
const tempRoots: string[] = [];

function makeRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(scratchBase, "event-flows-"));
  tempRoots.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return dir;
}

afterAll(() => {
  for (const d of tempRoots) rmSync(d, { recursive: true, force: true });
});

const ROOT_MANIFEST = `service: estate
discover:
  paths: [contracts]
  kinds:
    - queue: events
      catalogue: contracts/events.ts#EVENTS
      envelope: estate-envelope@1
    - queue: events
      catalogue: contracts/bus.ts#BUS_TYPES
      subjects: contracts/bus.ts#BUS_SUBJECTS
    - bus: bus
      catalogue: contracts/bus.ts#BUS_TYPES
`;

const CONTRACTS = {
  "contracts/events.ts": `export const EVENTS = [define("member.left@1", {}), define("org.created@1", {}), define("org.deleted@1", {})] as const;\n`,
  "contracts/bus.ts": `export const BUS_TYPES = { "gh.pull_request": ["opened", "closed"], ask: ["created"] } as const;\nexport const BUS_SUBJECTS = { ask: ["ask:id"], "gh.pull_request": ["gh:pr"] } as const;\n`,
};

const svc = (name: string) => `service: ${name}\ndiscover:\n  paths: [src]\n`;

function estate() {
  return makeRepo({
    "pragma.yaml": ROOT_MANIFEST,
    ...CONTRACTS,
    "apps/accounts/pragma.yaml": svc("accounts"),
    "apps/accounts/src/org.ts": `
/**
 * @pragma:emits
 *   queue: events
 *   emits: [member.left@1, bus.record@1]
 */
export function leave() {}
`,
    "apps/ingest/pragma.yaml": svc("ingest"),
    "apps/ingest/src/flow.ts": `
export const ingestFlow = defineEventProducer({ queue: "events", emits: ["gh.pull_request", "ask"] });

/**
 * @pragma:emits
 *   queue: events
 *   emits: [ask]
 */
export function restated() {}
`,
    "apps/router/pragma.yaml": svc("router"),
    "apps/router/src/index.ts": `
/**
 * @pragma:queue
 *   queue: events
 *   messages: [member.left@1]
 */
export async function intake() {}

/**
 * @pragma:consumes
 *   queue: events
 *   consumes: [member.left@1]
 *   role: archive
 */
export async function archive() {}

/**
 * @pragma:calls
 *   calls: srn:service:mandate
 *   via: rpc
 *   events: [member.left@1]
 */
export async function relay() {}

/**
 * @pragma:queue
 *   queue: events
 */
export async function untyped() {}
`,
    "apps/cli/pragma.yaml": svc("cli"),
    "apps/cli/src/sub.ts": `
/**
 * eris:consumes
 *   from: srn:service:bus
 *   consumes: [ask]
 *   subjects: [ask:id]
 *   role: handle
 */
export function onAsk() {}
`,
  });
}

describe("event flows end to end", () => {
  const dir = estate();
  const loaded = loadEstate(dir);
  const findings = lintEstate({
    manifests: loaded.manifests,
    lifted: loaded.lifted,
    wranglers: loaded.wranglers,
    catalogues: loaded.catalogues,
    descriptors: loaded.descriptors,
  });
  const slugs = (s: string) => findings.filter((f) => f.slug === s).map((f) => `${f.file}:${f.line}`);
  const graph = assembleGraph({
    manifests: loaded.manifests,
    lifted: loaded.lifted,
    wranglers: loaded.wranglers,
    catalogues: loaded.catalogues,
    descriptors: loaded.descriptors.descriptors,
    repo: "acme/estate",
    commitSha: "0".repeat(40),
    generatedAt: "2026-01-01T00:00:00.000Z",
  });
  const edge = (type: string, from: string, to: string) => graph.edges.find((e) => e.id === `${type}:${from}->${to}`);
  const Q = "srn:resource:cloudflare/queue/events";

  // admits: integration: a stale placeholder kind on a catalogued queue fails the catalogue gate (exit-1 tier)
  test("rejects an uncatalogued kind, with no false positive for catalogued ones", () => {
    expect(loaded.catalogues.failures).toEqual([]);
    expect(findings.filter((f) => f.slug === "event-uncatalogued").map((f) => f.message.split(" ")[0])).toEqual(["bus.record@1"]);
    expect(slugs("event-uncatalogued")).toEqual(["apps/accounts/src/org.ts:3"]);
  });

  // admits: integration: completeness gates fire on a restated descriptor and an untyped handler on a catalogued queue
  test("flags redundant pragmas and untyped handlers", () => {
    expect(slugs("emits-derived-redundant")).toEqual(["apps/ingest/src/flow.ts:5"]);
    expect(slugs("queue-messages-missing").length).toBe(1);
    expect(findings.filter((f) => f.severity === "error").map((f) => f.slug).sort()).toEqual([
      "emits-derived-redundant",
      "event-uncatalogued",
      "queue-messages-missing",
    ]);
  });

  // admits: integration: liveness warnings name unemitted catalogue entries and never error
  test("warns on unemitted catalogue events", () => {
    const unemitted = findings.filter((f) => f.slug === "event-unemitted");
    expect(unemitted.every((f) => f.severity === "warning")).toBe(true);
    expect(unemitted.map((f) => f.message.split(" ")[0]).sort()).toEqual(["org.created@1", "org.deleted@1"]);
  });

  // admits: integration: event nodes carry catalogue metadata and both topology layers are drawn
  test("assembles event nodes and dual-layer edges", () => {
    const left = graph.nodes.find((n) => n.id === "srn:event:estate/member.left@1");
    expect(left?.kind).toBe("event");
    expect(left?.envelope).toBe("estate-envelope@1");
    const ask = graph.nodes.find((n) => n.id === "srn:event:estate/ask");
    expect(ask?.actions).toEqual(["created"]);
    expect(ask?.subjects).toEqual(["ask:id"]);

    expect(edge("emits", "srn:service:accounts", "srn:event:estate/member.left@1")?.provenance).toBe("authored");
    expect(edge("emits", "srn:service:ingest", "srn:event:estate/gh.pull_request")?.provenance).toBe("derived");
    expect(edge("calls", "srn:service:accounts", Q)?.events).toEqual(["srn:event:estate/member.left@1", "srn:event:estate/bus.record@1"]);
    expect(edge("calls", "srn:service:router", "srn:service:mandate")?.events).toEqual(["srn:event:estate/member.left@1"]);
    expect(edge("consumes", "srn:service:cli", "srn:service:bus")?.role).toBe("handle");
    expect(edge("consumes", "srn:service:cli", "srn:event:estate/ask")?.subjects).toEqual(["ask:id"]);
  });

  // admits: integration: @pragma:queue messages and @pragma:consumes draw the same consumes edges
  test("@pragma:queue messages and @pragma:consumes agree", () => {
    const viaQueue = edge("consumes", "srn:service:router", "srn:event:estate/member.left@1");
    expect(viaQueue).toBeDefined();
    expect(viaQueue!.declarations.map((d) => d.symbol).sort()).toEqual(["archive", "intake"]);
    expect(edge("consumes", "srn:service:router", Q)?.events).toEqual(["srn:event:estate/member.left@1"]);
  });

  // admits: integration: event boundary rules hold on live code and report stale rows
  test("pragma check enforces event allowlists", () => {
    const policy = normalizeBoundaryPolicy({
      rootService: "estate",
      services: {
        accounts: { context: "accounts", events: { emits: ["member.left"] } },
        ingest: { context: "ingest", events: { emits: ["gh.pull_request", "ask", "org.deleted"] } },
        router: { context: "router" },
        cli: { context: "cli", events: { consumes: ["srn:event:estate/ask"] } },
        mandate: { context: "mandate", planned: "later" },
        bus: { context: "bus", planned: "later" },
      },
    });
    const found = checkGraph(parseBoundaryGraph(graph), policy, { mode: "code" }).filter((f) => f.subject.includes("event") || f.subject.includes("org.deleted"));
    expect(found.map((f) => [f.rule, f.subject])).toEqual([
      ["event-edge", "srn:service:accounts -> srn:event:estate/bus.record@1"],
      ["stale-allow", "ingest -> org.deleted"],
    ]);
    const target = checkGraph(parseBoundaryGraph(graph), policy, { mode: "target" });
    expect(target.filter((f) => f.rule === "event-edge").length).toBe(1);
    expect(target.some((f) => f.rule === "stale-allow")).toBe(false);
  });

  // admits: integration: a mermaid render labels a hop with the events it carries
  test("renders event hops in mermaid", () => {
    const mm = renderGraphMermaid(graph);
    expect(mm).toContain("calls (queue) · 2 events");
  });
});
