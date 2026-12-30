import { describe, expect, test } from "bun:test";
import type { GraphV1 } from "../src/contracts/index";
import { parseV2Workspace, verifyV2 } from "../src/core/index";

const ROOT = `
export const Plane = defineArchetype("Plane", {
  summary: "Limits vendors, keys and calls.",
  graph: { vendors: { allow: ["idp/service/login"] }, keys: { forbidPrefixes: ["ALERTS_"] }, calls: { allowServices: ["ledger"] } },
  overrides: { mode: "deny" },
});
export const Open = defineArchetype("Open", { summary: "No limits.", graph: {} });
`;

const svc = (name: string, archetype: string, body = "") =>
  `export default defineService("${name}", { archetype: ${archetype}, ${body} });`;

function graph(edges: readonly unknown[]): GraphV1 {
  return { schema_version: "1.0.0-alpha1", source: "t", generated_at: "1970-01-01T00:00:00.000Z", nodes: [], edges, transitions: [] } as unknown as GraphV1;
}
const call = (from: string, to: string, via = "https") => ({
  id: `calls:srn:svc:${from}->${to}`, type: "calls", from: `srn:svc:${from}`, to, via, declarations: [{ path: `apps/${from}/src/x.ts`, line: 7 }],
});
const doorCall = (service: string, to: string, via = "https") => ({
  id: `calls:srn:door:${service}/x->${to}`, type: "calls", from: `srn:door:${service}/x`, to, via, declarations: [{ path: `apps/${service}/src/door.ts`, line: 11 }],
});
const read = (from: string, name: string) => ({
  id: `reads:srn:svc:${from}->srn:secret:${from}/${name}`, type: "reads", from: `srn:svc:${from}`, to: `srn:secret:${from}/${name}`,
  declarations: [{ path: `apps/${from}/src/env.ts`, line: 3 }],
});

function lint(files: Record<string, string>, g: GraphV1 | undefined) {
  return verifyV2(parseV2Workspace({ "pragma.ts": ROOT, ...files }), { graph: g }).findings.map((f) => `${f.slug}|${f.symbol}|${f.file}:${f.line}`);
}

describe("source reconciliation", () => {
  // admits: algorithmic: a vendor client added in source alone passed lint; the archetype allow list now judges it and the declaration gap is named at the source line
  test("an undeclared vendor in source is reported at its source line and judged by the archetype", () => {
    const out = lint({ "apps/a/pragma.ts": svc("a", "Plane") }, graph([call("a", "srn:res:stripe/service/pay")]));
    expect(out).toContain("arch-declaration-missing|srn:res:stripe/service/pay|apps/a/src/x.ts:7");
    expect(out).toContain("arch-vendor-forbidden|stripe/service/pay|apps/a/src/x.ts:7");
  });

  // admits: algorithmic: a declaration whose source was deleted stayed forever; a stale vendor, client and key are each reported
  test("declarations with no source counterpart are stale", () => {
    const body = `vendors: ["idp/service/login"], keys: [defineKey({ name: "OLD_KEY", category: "auth" })], clients: { l: defineClient({ to: "srn:svc:ledger" }) }`;
    const out = lint({ "apps/a/pragma.ts": svc("a", "Plane", body) }, graph([]));
    expect(out.filter((x) => x.startsWith("arch-declaration-stale")).map((x) => x.split("|")[1]).sort()).toEqual(["OLD_KEY", "idp/service/login", "l"]);
  });

  // admits: algorithmic: isolatedFrom and calls rules looked only at declared clients, so a source client to a forbidden service passed
  test("isolatedFrom and graph.calls apply to source clients", () => {
    const files = { "apps/a/pragma.ts": svc("a", "Plane", `isolatedFrom: ["b"]`), "apps/b/pragma.ts": svc("b", "Open") };
    const out = lint(files, graph([call("a", "srn:door:b/rpc", "binding")]));
    expect(out.map((x) => x.split("|")[0])).toEqual(expect.arrayContaining(["arch-isolated-call", "arch-call-denied"]));
  });

  // admits: algorithmic: keys are compared only where the archetype limits them, since source gives a key no category; a forbidden prefix read in source is judged without a declaration
  test("keys are reconciled only under an archetype that limits keys, and a forbidden prefix is caught from source", () => {
    const files = { "apps/a/pragma.ts": svc("a", "Plane"), "apps/o/pragma.ts": svc("o", "Open") };
    const out = lint(files, graph([read("a", "ALERTS_TOKEN"), read("o", "ANY_KEY")]));
    expect(out).toContain("arch-key-forbidden|ALERTS_TOKEN|apps/a/src/env.ts:3");
    expect(out.some((x) => x.includes("ANY_KEY"))).toBe(false);
  });

  // admits: algorithmic: a call to a door and a declared client to its service are one target; matching them exactly would report both missing and stale
  test("a declared service client covers a source call to one of its doors; a planned service is skipped; no graph means no comparison", () => {
    const files = { "apps/a/pragma.ts": svc("a", "Open", `clients: { b: defineClient({ to: "srn:svc:b" }) }`), "apps/b/pragma.ts": svc("b", "Open") };
    expect(lint(files, graph([call("a", "srn:door:b/rpc", "binding")]))).toEqual([]);
    const planned = { "apps/p/pragma.ts": svc("p", "Plane", `planned: "later", vendors: ["idp/service/login"]`) };
    expect(lint(planned, graph([]))).toEqual([]);
    expect(lint(files, undefined)).toEqual([]);
  });
  // admits: algorithmic: a source client written from a door was skipped, so isolatedFrom never judged a door reaching a forbidden service
  test("a source client from a door is judged by isolatedFrom against the door's service", () => {
    const files = { "apps/a/pragma.ts": svc("a", "Plane", `isolatedFrom: ["b"]`), "apps/b/pragma.ts": svc("b", "Open") };
    const out = lint(files, graph([doorCall("a", "srn:door:b/rpc", "binding")]));
    expect(out).toContain("arch-isolated-call|srn:door:b/rpc|apps/a/src/door.ts:11");
  });

  // admits: algorithmic: an undeclared vendor called from a door raised no arch-declaration-missing and no vendor rule
  test("an undeclared vendor called from a door is reported and judged by the archetype", () => {
    const out = lint({ "apps/a/pragma.ts": svc("a", "Plane") }, graph([doorCall("a", "srn:res:stripe/service/pay")]));
    expect(out).toContain("arch-declaration-missing|srn:res:stripe/service/pay|apps/a/src/door.ts:11");
    expect(out).toContain("arch-vendor-forbidden|stripe/service/pay|apps/a/src/door.ts:11");
  });

  // admits: algorithmic: a door calling its own service is not an outbound call and must stay unreported
  test("a door calling its own service is not an undeclared call", () => {
    const files = { "apps/a/pragma.ts": svc("a", "Plane") };
    expect(lint(files, graph([doorCall("a", "srn:door:a/other", "binding")]))).toEqual([]);
  });
});
