import { describe, expect, test } from "bun:test";
import { parseMessageKind } from "../src/contracts/srn";
import { PragmaManifestSchema } from "../src/contracts/manifest-schema";
import { catalogueEntryFor, kindInCatalogue, nearestKind, readKindCatalogue, readSubjectMap } from "../src/core/events/catalogue";
import { resolveCatalogues } from "../src/core/events/catalogue-set";
import { readEventDescriptors } from "../src/core/events/descriptors";

const read = (text: string, symbol = "KINDS") => readKindCatalogue({ text, path: "src/events.ts", symbol });

describe("message kind grammar", () => {
  // admits: regression: a single-segment bus type (`ask`) and three-segment names are message kinds
  test("accepts one to three segments with an optional major", () => {
    expect(parseMessageKind("ask")).toEqual({ name: "ask", version: null });
    expect(parseMessageKind("member.left@1")).toEqual({ name: "member.left", version: "1" });
    expect(parseMessageKind("billing.invoice.paid@2")).toEqual({ name: "billing.invoice.paid", version: "2" });
    expect(parseMessageKind("a.b.c.d")).toBeNull();
    expect(parseMessageKind("Ask")).toBeNull();
    expect(parseMessageKind("ask@0")).toBeNull();
  });
});

describe("static catalogue reader", () => {
  // admits: contract: the three catalogue shapes read, including bare object keys and per-kind actions
  test("reads arrays of literals and calls, objects with bare keys, and literal unions", () => {
    const arr = read(`import { z } from "zod";
export const KINDS = [
  // section comment with "quotes" and a /regex-like/ path
  define("org.created@1", "accounts", z.object({ id: z.string().regex(/^[a-z]+$/) }).strict()),
  "member.left@1",
] as const;`);
    expect(arr.value?.kinds).toEqual(["org.created@1", "member.left@1"]);

    const obj = read(`export const KINDS = {
  "linear.issue": ["create", "update"],
  ask: ["created", "answered"],
  "gh.check_suite": SOME_LIST,
} as const;
export type Kind = keyof typeof KINDS;`);
    expect(obj.value?.kinds).toEqual(["linear.issue", "ask", "gh.check_suite"]);
    expect(obj.value?.actions).toEqual({ "linear.issue": ["create", "update"], ask: ["created", "answered"] });

    const union = read(`export type KINDS = | "job.queued@1" | "job.done@1";`);
    expect(union.value?.kinds).toEqual(["job.queued@1", "job.done@1"]);

    const withAlias = read(`export const KINDS = ["a.b@1"] as const;\nexport type KINDS = (typeof KINDS)[number];`);
    expect(withAlias.value?.kinds).toEqual(["a.b@1"]);
  });

  // admits: contract: every unreadable shape fails closed with a coded reason, never an empty list
  test("fails closed with a coded reason", () => {
    const reasons = [
      read(`export const KINDS = ["a.b@1"`),
      read(`export const OTHER = ["a.b@1"];`),
      read(`export const KINDS = ["a.b@1"];\nexport const KINDS = ["c.d@1"];`),
      read(`export function KINDS() {}`),
      read(`export let KINDS = ["a.b@1"];`),
      read(`export const KINDS = [someVar];`),
      read(`export const KINDS = { ...base };`),
      read(`export const KINDS = ["Not.A.Kind"];`),
      read(`export const KINDS = [];`),
      read(`export const KINDS = makeKinds();`),
      read("export const KINDS = [`a.${b}`];"),
    ].map((r) => (r.value === null ? r.reason.split(":")[0] : "READ"));
    expect(reasons).toEqual([
      "anchor-lex-unbalanced",
      "anchor-symbol-missing",
      "anchor-symbol-duplicate",
      "kinds-shape-unreadable",
      "kinds-shape-unreadable",
      "kinds-element-unreadable",
      "kinds-element-unreadable",
      "kinds-kind-invalid",
      "kinds-empty",
      "kinds-shape-unreadable",
      "kinds-element-unreadable",
    ]);
  });

  // admits: contract: subject maps read per kind and fail closed on a non-literal value
  test("reads a subject map", () => {
    const ok = readSubjectMap({ path: "s.ts", symbol: "S", text: `export const S = { ask: "ask:id", "gh.pull_request": ["gh:pr", "gh:repo"] };` });
    expect(ok.value).toEqual({ ask: ["ask:id"], "gh.pull_request": ["gh:pr", "gh:repo"] });
    const bad = readSubjectMap({ path: "s.ts", symbol: "S", text: `export const S = { ask: fn() };` });
    expect(bad.value).toBeNull();
  });

  // admits: regression: version matching and the nearest-kind hint
  test("matches versions and suggests the nearest kind", () => {
    const kinds = ["graph.node_ingested@1", "ask"];
    expect(kindInCatalogue(kinds, "graph.node_ingested")).toBe(true);
    expect(kindInCatalogue(kinds, "graph.node_ingested@2")).toBe(false);
    expect(catalogueEntryFor(kinds, "graph.node_ingested")).toBe("graph.node_ingested@1");
    expect(nearestKind(kinds, "graph.node_ingest")).toBe("graph.node_ingested@1");
    expect(nearestKind(kinds, "zzz.yyy")).toBeNull();
  });
});

describe("transport-scoped discover.kinds", () => {
  // admits: contract: the manifest accepts a scalar anchor and a transport list, and refuses an entry naming both transports
  test("parses scalar and list forms", () => {
    const base = { service: "svc" };
    expect(PragmaManifestSchema.safeParse({ ...base, discover: { kinds: "src/e.ts#KINDS" } }).success).toBe(true);
    expect(
      PragmaManifestSchema.safeParse({
        ...base,
        discover: { kinds: [{ queue: "events", catalogue: "src/e.ts#A", envelope: "env@1" }, { bus: "bus", catalogue: "src/b.ts#B", subjects: "src/b.ts#S" }] },
      }).success,
    ).toBe(true);
    expect(PragmaManifestSchema.safeParse({ ...base, discover: { kinds: [{ queue: "q", bus: "b", catalogue: "a.ts#X" }] } }).success).toBe(false);
    expect(PragmaManifestSchema.safeParse({ ...base, discover: { kinds: [{ queue: "q", catalogue: "a.py#X" }] } }).success).toBe(false);
  });

  // admits: contract: each entry resolves to its own transport; a broken entry is kept as a failure, not dropped
  test("resolves catalogues per transport and keeps failures", () => {
    const files: Record<string, string> = {
      "src/e.ts": `export const A = ["member.left@1"];`,
      "src/b.ts": `export const B = { ask: ["created"] }; export const S = { ask: ["ask:id"] };`,
    };
    const set = resolveCatalogues(
      [
        { service: "root", manifest: "pragma.yaml", kinds: [{ queue: "events", catalogue: "src/e.ts#A" }, { bus: "bus", catalogue: "src/b.ts#B", subjects: "src/b.ts#S" }] },
        { service: "leaf", manifest: "leaf/pragma.yaml", kinds: [{ queue: "jobs", catalogue: "src/missing.ts#J" }] },
      ],
      (p) => files[p] ?? null,
    );
    expect(set.catalogues.map((c) => [c.owner, c.transport, c.catalogue.kinds])).toEqual([
      ["root", { queue: "srn:resource:cloudflare/queue/events" }, ["member.left@1"]],
      ["root", { service: "srn:service:bus" }, ["ask"]],
    ]);
    expect(set.catalogues[1]!.subjects).toEqual({ ask: ["ask:id"] });
    expect(set.failures.map((f) => [f.owner, f.reason.split(":")[0]])).toEqual([["leaf", "anchor-file-unreadable"]]);
  });
});

describe("declarative descriptors", () => {
  // admits: contract: qualified, generic and plain descriptor calls read; definitions and signatures are not calls
  test("reads producer and consumer descriptors", () => {
    const src = `
import { defineEventProducer } from "./sdk";
export function defineEventConsumer<const K extends string>(d: unknown) { return d; }
export const jobs = defineEventProducer({ queue: "jobs", emits: ["job.queued@1"] });
const busIn = sdk.defineEventConsumer<"ask">({ from: "bus", consumes: ["ask"], subjects: ["ask:id"], role: "handle" });
export const flow = { consumer: defineEventConsumer({ queue: "jobs", consumes: ["job.queued@1"], dead_letter_queue: "jobs-dlq", role: "archive" }) };
class X { defineEventProducer(spec: Spec): Out { return spec; } }
`;
    const r = readEventDescriptors(src, "src/flow.ts");
    expect(r.errors).toEqual([]);
    expect(r.descriptors.map((d) => [d.symbol, d.direction, d.transport, d.kinds, d.role, d.dead_letter_queue, d.subjects ?? null])).toEqual([
      ["jobs", "emit", { queue: "srn:resource:cloudflare/queue/jobs" }, ["job.queued@1"], null, null, null],
      ["busIn", "consume", { service: "srn:service:bus" }, ["ask"], "handle", null, ["ask:id"]],
      ["consumer", "consume", { queue: "srn:resource:cloudflare/queue/jobs" }, ["job.queued@1"], "archive", "srn:resource:cloudflare/queue/jobs-dlq", null],
    ]);
  });

  // admits: contract: a non-literal descriptor fails closed with descriptor-unreadable instead of being guessed
  test("fails closed on non-literal descriptors", () => {
    const cases = [
      `defineEventProducer({ queue: QUEUE, emits: ["a.b@1"] })`,
      `defineEventProducer({ queue: "q", emits: KINDS })`,
      `defineEventProducer({ queue: "q", to: "bus", emits: ["a.b@1"] })`,
      `defineEventProducer({ queue: "q", emits: ["a.b@1"], extra: "x" })`,
      `defineEventConsumer({ ...base, consumes: ["a.b@1"] })`,
      `defineEventConsumer({ queue: "q", consumes: ["A.B"] })`,
      `defineEventConsumer({ queue: "q", consumes: ["a.b"], role: "eat" })`,
      `defineEventProducer(spec)`,
    ];
    for (const c of cases) {
      const r = readEventDescriptors(c, "x.ts");
      expect(r.descriptors).toEqual([]);
      expect(r.errors.map((e) => e.slug)).toEqual(["descriptor-unreadable"]);
    }
  });
});

describe("descriptors in semicolon-free modules", () => {
  // admits: regression: a descriptor call followed by a new statement on the next line (no semicolon) reads
  test("reads calls without statement terminators", () => {
    const src = 'const a = sdk.defineEventProducer({ queue: "q", emits: ["a.b@1"] })\nconst b = 1\n';
    const r = readEventDescriptors(src, "x.ts");
    expect(r.errors).toEqual([]);
    expect(r.descriptors.map((d) => d.symbol)).toEqual(["a"]);
  });
});

describe("catalogues in semicolon-free modules", () => {
  // admits: regression: a catalogue followed by another statement with no semicolon reads, and a later duplicate is still seen
  test("reads without statement terminators", () => {
    expect(read('export const KINDS = ["a.b@1"]\nexport const OTHER = 1\n').value?.kinds).toEqual(["a.b@1"]);
    expect(read('export const KINDS = { ask: ["x"] } as const\nexport type K = keyof typeof KINDS\n').value?.kinds).toEqual(["ask"]);
    expect(read('export const KINDS = ["a.b@1"] as const\nexport const KINDS = ["c.d@1"]\n').value).toBeNull();
  });
});

describe("static entrypoint", () => {
  // admits: contract: the dependency-free role list matches the graph schema's EventRole enum
  test("EVENT_ROLES mirrors the graph schema", async () => {
    const { EventRole } = await import("../src/contracts/graph-schema");
    const { EVENT_ROLES } = await import("../src/core/events/static");
    expect([...EVENT_ROLES]).toEqual([...EventRole.options]);
  });
});
