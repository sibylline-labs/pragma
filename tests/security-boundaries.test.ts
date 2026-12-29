import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { verifyVirtualRepo, V2DstObligationSchema } from "../src/core/browser";
import { acmeWith } from "./support/acme-estate";

const NOW = Date.parse("2026-12-29T00:00:00Z");
const CHECKS = "apps/checks/pragma.ts";
const DOOR = 'door: "srn:door:acme-checks/rpc",';

const withDoor = (fields: string, more: Record<string, readonly (readonly [string, string])[]> = {}) =>
  verifyVirtualRepo(acmeWith({ [CHECKS]: [[DOOR, `${DOOR} ${fields},`]], ...more }), { nowMs: NOW });
const slugs = (res: ReturnType<typeof verifyVirtualRepo>) => res.errors.map((f) => f.slug);

const PRIVATE = { "pragma.ts": [['id: "srn:obj:checks/run",', 'id: "srn:obj:checks/run", privateFields: ["reviewer", "salary"],']] } as const;

describe("security boundary checks", () => {
  // admits: algorithmic: the refusal needs both flags together, and no override may lift it
  test("a client never sends service credentials to a user-supplied host", () => {
    const client = (fields: string) =>
      verifyVirtualRepo(acmeWith({ "apps/agents/pragma.ts": [['via: "https"', `via: "https", ${fields}`]] }));
    expect(slugs(client("dynamicHost: true, serviceIdentity: true"))).toEqual(["sec-dynamic-host-credential"]);
    expect(slugs(client("dynamicHost: true, serviceIdentity: false"))).toEqual([]);
    expect(slugs(client("serviceIdentity: true"))).toEqual([]);

    const allowed = verifyVirtualRepo(acmeWith({
      "apps/agents/pragma.ts": [["clients: { model: defineClient({", "clients: {\n// @pragma-allow sec-dynamic-host-credential: trust me\nmodel: defineClient({ dynamicHost: true, serviceIdentity: true,"]],
    }));
    expect(slugs(allowed)).toEqual(["sec-dynamic-host-credential"]);
    expect(allowed.overrides.map((o) => o.honoured)).toEqual([false]);
  });

  // admits: algorithmic: which guard strings count as domain-scoped is a parsing decision a type cannot make
  test("an admin door needs a domain-scoped guard", () => {
    for (const guards of ['["admin"]', '["default:admin"]', '["*:admin"]', '["srn:flag:acme/ADMIN"]', "[]"]) {
      expect(slugs(withDoor(`admin: true, guards: ${guards}`)), guards).toEqual(["sec-default-admin-inherited"]);
    }
    expect(slugs(withDoor("admin: true"))).toEqual(["sec-default-admin-inherited"]);
    expect(slugs(withDoor('admin: true, guards: ["admin", "checks:settings"]'))).toEqual([]);
  });

  // admits: algorithmic: date comparison at the boundary
  test("a deprecated door expires on its sunset date", () => {
    expect(slugs(withDoor('deprecated: { sunsetBefore: "2026-12-29" }'))).toEqual(["sec-deprecated-door-expired"]);
    expect(slugs(withDoor('deprecated: { sunsetBefore: "2026-12-30" }'))).toEqual([]);
  });

  // admits: algorithmic: joins a door's field lists to another file's object, including dotted paths into a private field
  test("private fields cannot be filtered or sorted by, and owe a non-interference obligation", () => {
    const red = withDoor('queryObject: CheckRun, filterableFields: ["title", "reviewer.name"], sortableFields: ["salary", "salaryBand"]', PRIVATE);
    expect(red.errors.map((f) => /by '([^']+)'/.exec(f.message)?.[1])).toEqual(["reviewer.name", "salary"]);

    const green = withDoor('queryObject: CheckRun, filterableFields: ["title"]', PRIVATE);
    expect(green.errors).toEqual([]);
    expect(green.obligations.filter((o) => o.service === "acme-checks")).toEqual([
      expect.objectContaining({ kind: "private-field-non-interference", subject: "CheckRun.privateFields" }),
    ]);
    expect(slugs(withDoor("queryObject: Unknown"))).toEqual(["pragma-ts-unresolved"]);
  });
});

describe("pragma-dst-obligation@1", () => {
  // admits: boundary-io: another package recomputes this id, so the encoding is pinned against an independent SHA-256 and a literal
  test("obligations carry a stable id that ignores file moves", () => {
    const res = verifyVirtualRepo(acmeWith({}));
    expect(res.obligations.map((o) => `${o.service}/${o.kind}/${o.subject}`)).toEqual([
      "acme-cards/custody-taint-and-injection-containment/Card",
      "acme-orders/value-conservation/Order",
    ]);
    for (const o of res.obligations) {
      expect(V2DstObligationSchema.parse(o)).toEqual(o);
      expect(o.obligationId).toBe(createHash("sha256").update(JSON.stringify([o.kind, o.service, o.subject])).digest("hex"));
    }
    expect(res.obligations[1]).toEqual({
      schema: "pragma-dst-obligation@1", obligationId: "e91278a0f9d08f3969f15baef23ab77b1f09d1db51e4ab9f3781892c0d94ab23", kind: "value-conservation",
      service: "acme-orders", subject: "Order", minSeedsCi: 250, minSeedsNightly: 10_000,
    });

    const files = acmeWith({});
    const moved = Object.fromEntries(Object.entries(files).map(([p, s]) => [p.replace("apps/orders", "services/money/orders"), s]));
    expect(verifyVirtualRepo(moved)).toEqual(expect.objectContaining({ errors: [], obligations: res.obligations }));
  });
});
