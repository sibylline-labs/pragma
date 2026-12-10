import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readDoorDescriptors } from "../src/core/entrypoints/descriptor";
import { serviceExposure } from "../src/core/graph/wrangler-facts";
import { assembleGraph } from "../src/core/graph/assemble";
import { lintEstate } from "../src/core/lint/checks";
import { loadEstate } from "../src/io/workspace";
import { parseWranglerText } from "../src/io/wrangler";

const scratchBase = join(import.meta.dir, "../data/scratch");
mkdirSync(scratchBase, { recursive: true });
const tempRoots: string[] = [];

function makeTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(scratchBase, "entrypoints-"));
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

const ROOT = "service: estate\nkind: root\n";
const svc = (name: string) => `service: ${name}\ndiscover:\n  paths: [src]\n`;
const PUBLIC = `{ "workers_dev": false, "routes": [{ "pattern": "api.example.com", "custom_domain": true }] }`;
const INTERNAL = `{ "workers_dev": false }`;

/** A gateway forwarding a vendor webhook to an ingest Worker that verifies it (the walking skeleton). */
function estate(gatewayDoor: string, ingestDoor = `defineEntrypoint({ door: "webhook", auth: [{ kind: "webhook-hmac" }], principals: ["vendor"] });`): Record<string, string> {
  return {
    "pragma.yaml": ROOT,
    "services/gateway/pragma.yaml": svc("gateway"),
    "services/gateway/wrangler.jsonc": PUBLIC,
    "services/gateway/src/doors.ts": `export const door = ${gatewayDoor}\n`,
    "services/ingest-github/pragma.yaml": svc("ingest-github"),
    "services/ingest-github/wrangler.jsonc": INTERNAL,
    "services/ingest-github/src/doors.ts": `export const door = ${ingestDoor}\n`,
  };
}

const DELEGATED = `defineEntrypoint({ door: "webhook-github", exposure: "webhook", auth: [{ kind: "delegated", verified_by: "ingest-github" }], principals: ["vendor"] });`;

function lint(files: Record<string, string>) {
  const e = loadEstate(makeTempRepo(files));
  return lintEstate({ manifests: e.manifests, lifted: e.lifted, wranglers: e.wranglers, doors: e.doors }).filter((f) => f.slug.startsWith("entry-") || f.slug === "descriptor-unreadable");
}

describe("external doors: wrangler exposure and G-Auth", () => {
  // admits: algorithmic: wrangler's reachability defaults (no route and no workers_dev deploys to the account subdomain) and env inheritance decide fail-closed exposure
  test("derives public vs binding exposure from routes, workers_dev and preview_urls", () => {
    const exp = (text: string) => serviceExposure(parseWranglerText("w", "wrangler.jsonc", text)).exposure;
    expect(exp(`{}`)).toBe("public");
    expect(exp(`{ "workers_dev": false }`)).toBe("binding");
    expect(exp(`{ "workers_dev": false, "route": "a.example.com/*" }`)).toBe("public");
    expect(exp(`{ "routes": ["a.example.com/*"] }`)).toBe("public");
    expect(exp(`{ "workers_dev": false, "preview_urls": true }`)).toBe("public");
    expect(exp(`{ "workers_dev": false, "env": { "staging": {} } }`)).toBe("binding");
    expect(exp(`{ "workers_dev": false, "env": { "staging": { "workers_dev": true } } }`)).toBe("public");
  });

  // admits: integration: the walking skeleton through the real scanner, descriptor reader, resolver and gates is clean, and the graph carries the door and its delegated hop
  test("a delegated webhook door verified downstream is clean and lands in the graph", () => {
    const dir = makeTempRepo(estate(DELEGATED));
    const e = loadEstate(dir);
    const findings = lintEstate({ manifests: e.manifests, lifted: e.lifted, wranglers: e.wranglers, doors: e.doors });
    expect(findings.filter((f) => f.slug.startsWith("entry-"))).toEqual([]);
    const g = assembleGraph({ manifests: e.manifests, lifted: e.lifted, wranglers: e.wranglers, doors: e.doors.doors });
    const door = g.nodes.find((n) => n.id === "srn:entrypoint:gateway/webhook-github");
    expect(door).toMatchObject({ kind: "entrypoint", exposure: "webhook", principals: ["vendor"] });
    expect(door?.auth).toEqual([{ kind: "delegated", verified_by: "srn:service:ingest-github" }]);
    expect(g.nodes.find((n) => n.id === "srn:entrypoint:ingest-github/webhook")?.exposure).toBe("binding");
    const ids = g.edges.map((x) => x.id);
    expect(ids).toContain("provides:srn:service:gateway->srn:entrypoint:gateway/webhook-github");
    expect(ids).toContain("calls:srn:entrypoint:gateway/webhook-github->srn:service:ingest-github");
  });

  // admits: algorithmic: each G-Auth rule fires on its own shape (absent auth is never none)
  test("fails closed on missing auth, unjustified none, dangling delegation and undeclared public Workers", () => {
    expect(lint(estate(`defineEntrypoint({ door: "a", principals: ["user"] });`)).map((f) => f.slug)).toEqual(["entry-auth-missing"]);
    expect(lint(estate(`defineEntrypoint({ door: "a", auth: [{ kind: "none" }], principals: ["anonymous"] });`)).map((f) => f.slug)).toEqual(["entry-auth-none-unjustified"]);
    expect(lint(estate(`defineEntrypoint({ door: "a", auth: [{ kind: "none", because: "jwks" }], principals: ["user"] });`)).map((f) => f.slug)).toEqual(["entry-auth-none-unjustified"]);
    expect(lint(estate(`defineEntrypoint({ door: "a", auth: [{ kind: "none", because: "public jwks" }], principals: ["anonymous"] });`))).toEqual([]);
    expect(lint(estate(DELEGATED, `defineEntrypoint({ door: "w", auth: [{ kind: "none", because: "x" }], principals: ["anonymous"] });`)).map((f) => f.slug)).toEqual(["entry-delegated-unverified"]);
    expect(lint(estate(`defineEntrypoint({ door: "a", auth: [{ kind: "delegated", verified_by: "elsewhere" }], principals: ["vendor"] });`)).map((f) => f.slug)).toEqual(["entry-delegated-unverified"]);
    expect(lint(estate(`defineEntrypoint({ door: "a", auth: [{ kind: "delegated" }], principals: ["vendor"] });`)).map((f) => f.slug)).toEqual(["entry-delegated-unverified"]);
    expect(lint(estate(`undefined;`)).map((f) => f.slug)).toEqual(["entry-undeclared"]);
  });

  // admits: algorithmic: derive-don't-restate: a pragma restating a descriptor's door, or a door restating its derived exposure
  test("flags a door restated by @pragma:entry and an exposure restated from wrangler", () => {
    const files = estate(`defineEntrypoint({ door: "api", auth: [{ kind: "bearer" }], principals: ["user"] });`);
    files["services/gateway/src/pragma.ts"] = `/**\n * @pragma:entry\n *   door: api\n *   auth:\n *     - kind: bearer\n *   principals: [user]\n */\nexport function api() {}\n`;
    expect(lint(files).map((f) => f.slug)).toEqual(["entry-derived-redundant"]);
    expect(lint(estate(`defineEntrypoint({ door: "api", exposure: "public", auth: [{ kind: "bearer" }], principals: ["user"] });`)).map((f) => f.slug)).toEqual(["entry-derived-redundant"]);
  });

  // admits: boundary-io: the @pragma:entry family (and the eris:entry alias) lifts through the real ast-grep pattern pack on a non-Worker host
  test("lifts @pragma:entry and eris:entry on a host with no wrangler config", () => {
    const files: Record<string, string> = {
      "pragma.yaml": ROOT,
      "apps/web/pragma.yaml": svc("web"),
      "apps/web/src/app.tsx": `/**\n * @pragma:entry\n *   door: app\n *   exposure: public\n *   auth:\n *     - kind: session-cookie\n *   principals: [user, admin]\n *   impact_floor: U1\n */\nexport const Route = 1;\n\n/**\n * eris:entry\n *   door: site\n *   auth:\n *     - kind: none\n *       because: marketing pages\n *   principals: [anonymous]\n */\nexport function site() {}\n// @pragma:entry door: x\n`,
    };
    const e = loadEstate(makeTempRepo(files));
    expect(e.lifted.entries.map((x) => x.door)).toEqual(["app", "site"]);
    const found = lintEstate({ manifests: e.manifests, lifted: e.lifted, wranglers: e.wranglers, doors: e.doors }).map((f) => f.slug);
    expect(found.filter((s) => s.startsWith("entry-")).sort()).toEqual(["entry-exposure-missing", "entry-line-comment"]);
  });

  // admits: boundary-io: the static reader over real source text: qualified callees, type arguments, nested router options, and every non-literal shape is unreadable, never guessed
  test("reads defineEntrypoint statically and refuses computed values", () => {
    const ok = readDoorDescriptors(
      `import { Hera } from "x";\nexport const r = Hera.router(routes, { door: Hera.defineEntrypoint<Door>({ door: "app", auth: [{ kind: "bearer", gate: "srn:contract:a/object/token" }], principals: ["user"], calls: ["srn:service:b"] }) });\nexport function defineEntrypoint(d: unknown) { return d; }\ntype T = typeof defineEntrypoint;\n`,
      "a.ts",
    );
    expect(ok.errors).toEqual([]);
    expect(ok.doors).toHaveLength(1);
    expect(ok.doors[0]).toMatchObject({ door: "app", calls: ["srn:service:b"], source: "descriptor", line: 2 });
    const bad = (src: string) => readDoorDescriptors(src, "b.ts").errors.map((e) => e.slug);
    expect(bad(`defineEntrypoint({ door: name, auth: [], principals: [] })`)).toEqual(["descriptor-unreadable"]);
    expect(bad(`defineEntrypoint({ ...base, door: "x" })`)).toEqual(["descriptor-unreadable"]);
    expect(bad(`defineEntrypoint({ door: "x", auth: [bearer], principals: ["user"] })`)).toEqual(["descriptor-unreadable"]);
    expect(bad(`defineEntrypoint({ door: "x", auth: [{ kind: "basic" }], principals: ["user"] })`)).toEqual(["entry-vocab-unknown"]);
    expect(bad(`defineEntrypoint({ door: "x", auth: [{ kind: "bearer" }], principals: ["everyone"] })`)).toEqual(["entry-vocab-unknown"]);
    expect(bad(`defineEntrypoint({ door: "x", auth: [{ kind: "bearer", gate: "token" }], principals: ["user"] })`)).toEqual(["entry-srn-invalid"]);
    expect(bad(`defineEntrypoint({ door: "x", owner: "y" })`)).toEqual(["entry-block-malformed"]);
  });
});
