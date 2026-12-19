import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { GraphIngest, SCHEMA_VERSION } from "../src/contracts/graph-schema";
import { isSrn, kindFromSrn } from "../src/contracts/srn";
import { renderGraphHtml } from "../src/core/graph/html";
import { renderGraphMermaid } from "../src/core/graph/mermaid";

const EVENT = "srn:event:acme/member.left@1";
const DOOR = "srn:entrypoint:acme-gateway/webhook-payments";
const ACC = "srn:service:acme-accounts";
const MND = "srn:service:acme-billing";
const GW = "srn:service:acme-gateway";

const n = (id: string, kind: string, over: Record<string, unknown> = {}) => ({
  id,
  kind,
  name: id.split(/[:/]/).at(-1),
  authority: "git",
  provenance: "authored",
  ...over,
});
const e = (type: string, from: string, to: string, over: Record<string, unknown> = {}) => ({
  id: `${type}:${from}->${to}`,
  type,
  from,
  to,
  provenance: "authored",
  ...over,
});
const doorNode = (over: Record<string, unknown> = {}) =>
  n(DOOR, "entrypoint", { exposure: "webhook", auth: [{ kind: "webhook-hmac" }], principals: ["vendor"], impact_floor: "U1", ...over });

/** A 0.8.0 document: an event its producer emits and a consumer handles, and a webhook door. */
function doc(version: string = SCHEMA_VERSION, extra: { nodes?: unknown[]; edges?: unknown[] } = {}) {
  return {
    schema_version: version,
    source: "fixture",
    generated_at: "2026-12-09T00:00:00.000Z",
    nodes: [n(ACC, "service"), n(MND, "service"), n(GW, "service"), n(EVENT, "event", { envelope: "estate-envelope@1" }), doorNode(), ...(extra.nodes ?? [])],
    edges: [e("calls", GW, ACC), e("emits", ACC, EVENT), e("consumes", MND, EVENT, { role: "handle" }), e("provides", GW, DOOR), ...(extra.edges ?? [])],
  };
}

const issues = (raw: unknown) => {
  const r = GraphIngest.safeParse(raw);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
};

describe("graph-schema 0.8.0", () => {
  // admits: boundary-io: real documents through the public parser across the version window; a reader stuck on one
  // version breaks the moment a registry stamps the other.
  test("emits 0.8.0, reads a 0.7.0 and a 0.8.0 document, and refuses 0.6.0", () => {
    expect(SCHEMA_VERSION).toBe("0.8.0");
    const v8 = GraphIngest.parse(doc());
    expect(v8.nodes.find((x) => x.id === EVENT)).toMatchObject({ kind: "event", envelope: "estate-envelope@1" });
    expect(v8.edges.find((x) => x.type === "consumes")?.role).toBe("handle");
    const v7 = { ...doc("0.7.0"), nodes: doc().nodes.slice(0, 3), edges: doc().edges.slice(0, 1) };
    expect(issues(v7)).toEqual([]);
    expect(GraphIngest.parse(JSON.parse(JSON.stringify(v8)))).toEqual(v8);
    expect(issues(doc("0.6.0"))).toEqual([expect.stringContaining("schema_version")]);
  });

  // admits: boundary-io: the door's auth must say why it is open and who verifies a delegated check; an
  // empty list would read as a stated "no auth" when nothing was stated.
  test("refuses an open door with no reason, a delegated door with no verifier, and empty auth or principals", () => {
    const withDoor = (over: Record<string, unknown>) => {
      const d = doc();
      return { ...d, nodes: [...d.nodes.filter((x) => (x as { id: string }).id !== DOOR), doorNode(over)] };
    };
    expect(issues(withDoor({ auth: [{ kind: "none" }] }))).toEqual([expect.stringContaining("requires a non-empty because")]);
    expect(issues(withDoor({ auth: [{ kind: "none", because: "  " }] }))).toEqual([expect.stringContaining("requires a non-empty because")]);
    expect(issues(withDoor({ auth: [{ kind: "none", because: "public status page" }] }))).toEqual([]);
    expect(issues(withDoor({ auth: [{ kind: "delegated" }] }))).toEqual([expect.stringContaining("requires verified_by")]);
    expect(issues(withDoor({ auth: [{ kind: "delegated", verified_by: GW }] }))).toEqual([]);
    expect(issues(withDoor({ auth: [] })).length).toBe(1);
    expect(issues(withDoor({ principals: [] })).length).toBe(1);
  });
});

describe("SRN grammar for events and entrypoints", () => {
  // admits: algorithmic: the event branch's segment count and major suffix are regex arithmetic no type sees.
  test("accepts one- to three-segment event names with an optional major, and entrypoint doors", () => {
    for (const ok of ["srn:event:acme/ask@1", EVENT, "srn:event:acme/billing.invoice.paid", DOOR]) expect([ok, isSrn(ok)]).toEqual([ok, true]);
    for (const bad of ["srn:event:acme/a.b.c.d@1", "srn:event:acme/member.left@0", "srn:event:acme", "srn:entrypoint:acme-gateway"]) {
      expect([bad, isSrn(bad)]).toEqual([bad, false]);
    }
    expect(kindFromSrn(EVENT)).toBe("event");
    expect(kindFromSrn(DOOR)).toBe("entrypoint");
  });
});

describe("renderers draw events, entrypoints and emits", () => {
  // admits: integration: the renderer output for the new members (tsc holds that each kind has a shape, not what it draws).
  test("mermaid gives events and doors their own class and shape, and emits a thick link", () => {
    const out = renderGraphMermaid(GraphIngest.parse(doc()));
    expect(out).toContain("classDef event ");
    expect(out).toContain("classDef entrypoint ");
    expect(out).toMatch(/srn_event_acme_member_left_1>"member.left@1"\]:::event/);
    // A door's label carries its exposure and auth kinds.
    expect(out).toMatch(/\[\/"webhook-payments · webhook · webhook-hmac"\/\]:::entrypoint/);
    expect(out).toMatch(/srn_service_acme_accounts ==>\|"emits"\| srn_event_acme_member_left_1/);
  });

  // admits: integration: verifies the explorer HTML payload embeds Dash OKLCH tokens and edge dash strings; tsc checks keys, not rendered token strings.
  test("html embeds the kind colours and edge dashes the explorer draws with", () => {
    const html = renderGraphHtml(GraphIngest.parse(doc()));
    expect(html).toContain('"event":"var(--gl-emits)"');
    expect(html).toContain('"entrypoint":"var(--gl-entrypoint)"');
    expect(html).toContain('"emits":"1.5 4"');
    expect(html).toContain(EVENT);
  });

  // admits: boundary-io: the CLI reads a graph file through the public parser and renders it offline.
  test("pragma graph --graph renders an existing 0.8.0 file", () => {
    const dir = mkdtempSync(join(tmpdir(), "pragma-graph-080-"));
    try {
      writeFileSync(join(dir, "graph.json"), JSON.stringify(doc()));
      const bin = resolve(import.meta.dir, "../bin/pragma.ts");
      const r = Bun.spawnSync(["bun", "--no-env-file", "--config=/dev/null", bin, "graph", "--graph", "graph.json", "--format", "mermaid", "--cwd", dir]);
      expect(r.exitCode).toBe(0);
      expect(r.stdout.toString()).toContain(":::event");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
