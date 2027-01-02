import { describe, expect, test } from "bun:test";
import type { GraphV1 } from "../src/contracts/index";
import { verifyVirtualRepo } from "../src/core/browser";

const ARCH = `
export const Strict = defineArchetype("Strict", { summary: "Denies overrides.", graph: {}, overrides: { mode: "deny" } });
export const Relaxed = defineArchetype("Relaxed", { summary: "Logs overrides.", graph: {}, overrides: { mode: "warn-and-log" } });
`;

const SVC = (body = "", archetype = "Strict") =>
  `export default defineService("a", { archetype: ${archetype}, isolatedFrom: ["vault"], clients: {
  ledger: defineClient({ to: "srn:svc:acme-ledger" }),
  billing: defineClient({ to: "srn:svc:acme-billing" }),
}${body} });`;

const WRANGLER = JSON.stringify({
  name: "a",
  services: [
    { binding: "LEDGER", service: "acme-ledger" },
    { binding: "BILLING", service: "acme-billing" },
    { binding: "VAULT", service: "vault" },
    { binding: "SELF", service: "a" },
  ],
});

const edge = (to: string, provenance = "declared") => ({
  id: `calls:srn:svc:a->${to}`,
  type: "calls",
  from: "srn:svc:a",
  to,
  via: "binding",
  provenance,
  declarations: [{ path: "apps/a/pragma.ts", line: 1 }],
});

const DECLARED = [edge("srn:svc:acme-ledger"), edge("srn:svc:acme-billing")];
const BOTH = "ctx.clients.ledger.ok(ctx.clients.billing.ok(input))";

function verify(source: string, opts: { config?: string | null; svc?: string; extra?: Record<string, string>; edges?: readonly unknown[] } = {}) {
  const graph = {
    schema_version: "1.0.0-alpha1",
    source: "t",
    generated_at: "1970-01-01T00:00:00.000Z",
    nodes: [],
    edges: opts.edges ?? DECLARED,
    transitions: [],
  } as unknown as GraphV1;
  const files: Record<string, string> = {
    "pragma.ts": ARCH,
    "apps/a/pragma.ts": opts.svc ?? SVC(),
    "apps/a/src/index.ts": source,
    ...(opts.config === null ? {} : { "apps/a/wrangler.json": opts.config ?? WRANGLER }),
    ...(opts.extra ?? {}),
  };
  return verifyVirtualRepo(files, { graph });
}

const worker = (clientsBody: string, prefix = "") =>
  `${prefix}export default Hera.createWorker<Env>()(service, { rpc: (ctx, input) => ${BOTH} }, { clients: ${clientsBody} });\n`;

describe("createWorker client factory bindings match declared targets", () => {
  // admits: algorithmic: undeclaredOf only checked set membership in declaredReach, so swapped declared bindings passed with zero findings
  test("swapped declared client bindings fail with factory key and actual vs declared target (with Worker config)", () => {
    const res = verify(worker(`{ ledger: (env: Env) => Hera.rpcClient(env.BILLING), billing: (env: Env) => Hera.rpcClient(env.LEDGER) }`));
    expect(res.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual([
      "arch-client-binding-mismatch|billing",
      "arch-client-binding-mismatch|ledger",
    ]);
    const ledger = res.errors.find((f) => f.symbol === "ledger")!;
    expect(ledger.message).toContain("ledger");
    expect(ledger.message).toContain("srn:svc:acme-billing");
    expect(ledger.message).toContain("srn:svc:acme-ledger");
    const billing = res.errors.find((f) => f.symbol === "billing")!;
    expect(billing.message).toContain("billing");
    expect(billing.message).toContain("srn:svc:acme-ledger");
    expect(billing.message).toContain("srn:svc:acme-billing");
  });

  // admits: algorithmic: without a Worker config, wiredClientsOf blindly trusted the factory key's declared client even when env.BILLING disagreed with ledger
  test("swapped declared client bindings fail without a Worker config", () => {
    const res = verify(
      worker(`{ ledger: (env: Env) => Hera.rpcClient(env.BILLING), billing: (env: Env) => Hera.rpcClient(env.LEDGER) }`),
      { config: null },
    );
    expect(res.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual([
      "arch-client-binding-mismatch|billing",
      "arch-client-binding-mismatch|ledger",
    ]);
  });

  // admits: algorithmic: wiring read only top-level tokens, so an rpcClient call inside a template substitution was never reconciled
  test("an rpcClient call inside a template substitution is reconciled", () => {
    const factories = `{ ledger: (env: Env) => Hera.rpcClient(env.LEDGER), billing: (env: Env) => Hera.rpcClient(env.BILLING) }`;
    const res = verify(worker(factories, "export const peek = (env: Env) => `${Hera.rpcClient(env.OTHER)}`;\n"), { config: null });
    expect(res.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual(["arch-declaration-missing|env.OTHER"]);
  });

  // admits: algorithmic: reading substitutions took a variable inside a computed binding name for the binding itself
  test("a template that computes a binding name does not turn its variables into bindings", () => {
    const factories = `{ ledger: (env: Env) => Hera.rpcClient(env.LEDGER), billing: (env: Env) => Hera.rpcClient(env.BILLING) }`;
    const prefix = "export const a = (env: Env) => Hera.rpcClient(env[`SVC_${env.REGION}`]);\nexport const b = (env: Env) => { const svc = env[`SVC_${env.ZONE}`]; return Hera.rpcClient(svc); };\n";
    expect(verify(worker(factories, prefix), { config: null }).errors).toEqual([]);
  });

  // admits: algorithmic: without a Worker config, an arbitrary binding name inside a factory fell back to declared.to and passed silently
  test("mismatched or unverified binding name inside a factory fails closed without a Worker config", () => {
    const res = verify(
      worker(`{ ledger: (env: Env) => Hera.rpcClient(env.OTHER), billing: (env: Env) => Hera.rpcClient(env.BILLING) }`),
      { config: null },
    );
    expect(res.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual([
      "arch-client-binding-mismatch|ledger",
      "arch-declaration-missing|env.OTHER",
    ]);
    const mismatch = res.errors.find((f) => f.slug === "arch-client-binding-mismatch")!;
    expect(mismatch.message).toContain("ledger");
    expect(mismatch.message).toContain("env.OTHER");
    expect(mismatch.message).toContain("srn:svc:acme-ledger");
  });

  // admits: algorithmic: a binding omitted from Worker config inside a factory silently inherited declared.to
  test("binding absent from Worker config inside a factory fails closed", () => {
    const res = verify(worker(`{ ledger: (env: Env) => Hera.rpcClient(env.ROGUE), billing: (env: Env) => Hera.rpcClient(env.BILLING) }`));
    expect(res.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual([
      "arch-client-binding-mismatch|ledger",
      "arch-declaration-missing|env.ROGUE",
    ]);
  });

  // admits: algorithmic: undeclared bound service inside a factory must report mismatch alongside missing declaration and isolation
  test("undeclared bound service inside a factory reports mismatch, missing declaration, and isolation", () => {
    const res = verify(worker(`{ ledger: (env: Env) => Hera.rpcClient(env.LEDGER), billing: (env: Env) => Hera.rpcClient(env.VAULT) }`));
    expect(res.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual([
      "arch-client-binding-mismatch|billing",
      "arch-declaration-missing|srn:svc:vault",
      "arch-isolated-call|srn:svc:vault",
    ]);
  });

  // admits: algorithmic: duplicate binding on two declared keys and misconfigured Worker target must flag only the miswired factory
  test("duplicate binding across two keys and misconfigured Worker binding target flag the miswired key", () => {
    const dup = verify(worker(`{ ledger: (env: Env) => Hera.rpcClient(env.LEDGER), billing: (env: Env) => Hera.rpcClient(env.LEDGER) }`));
    expect(dup.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual(["arch-client-binding-mismatch|billing"]);

    const misboundCfg = JSON.stringify({
      name: "a",
      services: [
        { binding: "LEDGER", service: "acme-billing" },
        { binding: "BILLING", service: "acme-billing" },
      ],
    });
    const cfgErr = verify(
      worker(`{ ledger: (env: Env) => Hera.rpcClient(env.LEDGER), billing: (env: Env) => Hera.rpcClient(env.BILLING) }`),
      { config: misboundCfg },
    );
    expect(cfgErr.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual(["arch-client-binding-mismatch|ledger"]);
  });

  const indirections: readonly (readonly [string, string, string])[] = [
    ["lazy arrow", "", `(env: Env) => Hera.rpcClient(() => env.BILLING)`],
    ["indexed binding", "", `(env: Env) => Hera.rpcClient(env["BILLING"])`],
    ["const binding", "", `(env: Env) => { const b = env.BILLING; return Hera.rpcClient(b); }`],
    ["let binding", "", `(env: Env) => { let b = env.BILLING; return Hera.rpcClient(b); }`],
    ["destructured param", "", `({ BILLING }: Env) => Hera.rpcClient(BILLING)`],
    ["lazy destructured param", "", `({ BILLING }: Env) => Hera.rpcClient(() => BILLING)`],
    ["block-return lazy destructured param", "", `({ BILLING }: Env) => Hera.rpcClient(() => { return BILLING; })`],
    ["non-null destructured param", "", `({ BILLING }: Env) => Hera.rpcClient(BILLING!)`],
    ["cast destructured param", "", `({ BILLING }: Env) => Hera.rpcClient(BILLING as Fetcher)`],
    ["parenthesized destructured param", "", `({ BILLING }: Env) => Hera.rpcClient((BILLING))`],
    ["fallback binding", "", `(env: Env) => Hera.rpcClient(env.LEDGER ?? env.BILLING)`],
    ["ternary binding", "", `(env: Env) => Hera.rpcClient(flag ? env.BILLING : env.LEDGER)`],
    ["httpRpcClient", "", `(env: Env) => Hera.httpRpcClient(env.BILLING)`],
    ["aliased rpcClient import", `import { httpRpcClient as rpc } from "@sibylline-labs/hera/rpc";\n`, `(env: Env) => rpc(env.BILLING)`],
  ];
  // admits: algorithmic: static token extraction must unwrap indirection, casts, arrows, and aliased imports inside factories
  test.each(indirections)("catches swapped factory written with %s", (_label, prefix, ledgerFactory) => {
    const res = verify(worker(`{ ledger: ${ledgerFactory}, billing: (env: Env) => Hera.rpcClient(env.BILLING) }`, prefix));
    expect(res.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual(["arch-client-binding-mismatch|ledger"]);
  });

  const bagShapes: readonly (readonly [string, string])[] = [
    [
      "extracted const factory",
      `const mkBilling = (env: Env) => Hera.rpcClient(env.BILLING);\n` +
        worker(`{ ledger: mkBilling, billing: (env: Env) => Hera.rpcClient(env.BILLING) }`),
    ],
    [
      "function declaration factory",
      `function mkBilling(env: Env): { ok: true } { return Hera.rpcClient(env.BILLING); }\n` +
        worker(`{ ledger: mkBilling, billing: (env: Env) => Hera.rpcClient(env.BILLING) }`),
    ],
    [
      "shorthand factory key",
      `const ledger = (env: Env) => Hera.rpcClient(env.BILLING);\n` +
        worker(`{ ledger, billing: (env: Env) => Hera.rpcClient(env.BILLING) }`),
    ],
    [
      "shared factory reused across two keys",
      `const mk = (env: Env) => Hera.rpcClient(env.BILLING);\n` + worker(`{ ledger: mk, billing: mk }`),
    ],
    [
      "named bag variable",
      `const bag = { ledger: (env: Env) => Hera.rpcClient(env.BILLING), billing: (env: Env) => Hera.rpcClient(env.BILLING) };\n` +
        worker(`bag`),
    ],
    [
      "typed const clients bag",
      `const clients: Record<string, unknown> = { ledger: (env: Env) => Hera.rpcClient(env.BILLING), billing: (env: Env) => Hera.rpcClient(env.BILLING) };\n` +
        `export default Hera.createWorker<Env>()(service, { rpc: (ctx, input) => ${BOTH} }, { clients });\n`,
    ],
    [
      "computed string key",
      worker(`{ ["ledger"]: (env: Env) => Hera.rpcClient(env.BILLING), billing: (env: Env) => Hera.rpcClient(env.BILLING) }`),
    ],
    [
      "spread property in clients bag",
      `const extra = { ledger: (env: Env) => Hera.rpcClient(env.BILLING) };\n` +
        worker(`{ ...extra, billing: (env: Env) => Hera.rpcClient(env.BILLING) }`),
    ],
    [
      "parenthesized clients bag",
      worker(`({ ledger: (env: Env) => Hera.rpcClient(env.BILLING), billing: (env: Env) => Hera.rpcClient(env.BILLING) })`),
    ],
    [
      "aliased createWorker import",
      `import { createWorker as makeWorker } from "@sibylline-labs/hera";\n` +
        `export default makeWorker<Env>()(service, { rpc: (ctx, input) => ${BOTH} }, { clients: { ledger: (env: Env) => Hera.rpcClient(env.BILLING), billing: (env: Env) => Hera.rpcClient(env.BILLING) } });\n`,
    ],
  ];
  // admits: algorithmic: factory discovery must follow const/function refs, shorthand keys, spreads, computed keys, typed/named/parenthesized bags, and aliased createWorker
  test.each(bagShapes)("catches miswired factory in %s", (_label, src) => {
    const res = verify(src);
    expect(res.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual(["arch-client-binding-mismatch|ledger"]);
  });

  // admits: algorithmic: a createWorker service whose clients bag lives in a sibling file must still be checked
  test("catches miswired factory defined in a sibling module of a createWorker service", () => {
    const res = verify(
      `import { clients } from "./clients";\nexport default Hera.createWorker<Env>()(service, { rpc: (ctx, input) => ${BOTH} }, { clients });\n`,
      {
        extra: {
          "apps/a/src/clients.ts": `export const clients = { ledger: (env: Env) => Hera.rpcClient(env.BILLING), billing: (env: Env) => Hera.rpcClient(env.BILLING) };\n`,
        },
      },
    );
    expect(res.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual(["arch-client-binding-mismatch|ledger"]);
  });

  // admits: algorithmic: multi-scope Worker config misbinding, self-binding in a peer factory, and ambiguous binding names without config must all fail closed
  test("catches multi-scope config misbinding, self-binding in peer factory, and ambiguous name without config", () => {
    const multiScope = JSON.stringify({
      name: "a",
      services: [
        { binding: "LEDGER", service: "acme-ledger" },
        { binding: "BILLING", service: "acme-billing" },
      ],
      env: {
        staging: {
          services: [
            { binding: "LEDGER", service: "acme-billing-staging" },
            { binding: "BILLING", service: "acme-billing-staging" },
          ],
        },
      },
    });
    const scopeRes = verify(
      worker(`{ ledger: (env: Env) => Hera.rpcClient(env.LEDGER), billing: (env: Env) => Hera.rpcClient(env.BILLING) }`),
      { config: multiScope },
    );
    expect(scopeRes.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual(["arch-client-binding-mismatch|ledger"]);

    const selfRes = verify(
      worker(`{ ledger: (env: Env) => Hera.rpcClient(env.SELF), billing: (env: Env) => Hera.rpcClient(env.BILLING) }`),
    );
    expect(selfRes.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual(["arch-client-binding-mismatch|ledger"]);

    const ambiguousSvc = `export default defineService("a", { archetype: Strict, clients: {
      foo: defineClient({ to: "srn:svc:bar" }),
      bar: defineClient({ to: "srn:svc:baz" }),
    } });`;
    const ambigRes = verify(
      `export default Hera.createWorker<Env>()(service, { rpc: (ctx, input) => ctx.clients.foo.ok(ctx.clients.bar.ok(input)) }, { clients: { foo: (env: Env) => Hera.rpcClient(env.BAR), bar: (env: Env) => Hera.rpcClient(env.BAZ) } });\n`,
      { config: null, svc: ambiguousSvc, edges: [edge("srn:svc:bar"), edge("srn:svc:baz")] },
    );
    expect(ambigRes.errors.map((f) => `${f.slug}|${f.symbol}`)).toContain("arch-client-binding-mismatch|foo");
  });

  // admits: algorithmic: valid wiring with and without Worker config, custom bindings, door SRN targets, UpperCamelCase enum constants, DO stubs, and planned services must stay clean
  test("valid wiring with and without Worker config remains clean", () => {
    expect(
      verify(worker(`{ ledger: (env: Env) => Hera.rpcClient(env.LEDGER), billing: (env: Env) => Hera.rpcClient(env.BILLING) }`)).errors,
    ).toEqual([]);

    // Custom binding name confirmed by cloudflare.config.ts + srn:door target normalized by reachKey
    const doorSvc = `export default defineService("a", { archetype: Strict, clients: {
      ledger: defineClient({ to: "srn:door:acme-ledger/post" }),
      billing: defineClient({ to: "srn:svc:acme-billing" }),
    } });`;
    const cfConfig = `import { bindings, defineConfig } from "cf/config";
export default defineConfig({
  worker: {
    name: "a",
    env: {
      CUSTOM_LEDGER_RPC: bindings.worker({ worker: "acme-ledger", exportName: "LedgerEntrypoint" }),
      BILLING: bindings.worker({ worker: "acme-billing", exportName: "BillingEntrypoint" }),
    },
  },
});\n`;
    expect(
      verify(
        worker(`{ ledger: (env: Env) => Hera.rpcClient(env.CUSTOM_LEDGER_RPC), billing: (env: Env) => Hera.rpcClient(env.BILLING) }`),
        {
          config: null,
          svc: doorSvc,
          edges: [edge("srn:door:acme-ledger/post"), edge("srn:svc:acme-billing")],
          extra: { "apps/a/cloudflare.config.ts": cfConfig },
        },
      ).errors,
    ).toEqual([]);
    expect(
      verify(
        worker(`{ ledger: (env: Env) => Hera.rpcClient(env.BILLING), billing: (env: Env) => Hera.rpcClient(env.CUSTOM_LEDGER_RPC) }`),
        {
          config: null,
          svc: doorSvc,
          edges: [edge("srn:door:acme-ledger/post"), edge("srn:svc:acme-billing")],
          extra: { "apps/a/cloudflare.config.ts": cfConfig },
        },
      ).errors.map((f) => `${f.slug}|${f.symbol}`),
    ).toEqual(["arch-client-binding-mismatch|billing", "arch-client-binding-mismatch|ledger"]);

    // Valid wiring without Worker config: by client key and by target service name
    expect(
      verify(worker(`{ ledger: (env: Env) => Hera.rpcClient(env.LEDGER), billing: (env: Env) => Hera.rpcClient(env.ACME_BILLING) }`), {
        config: null,
      }).errors,
    ).toEqual([]);

    // UpperCamelCase enum constant in a first-arg helper call is not misread as a binding
    expect(
      verify(
        worker(`{ ledger: (env: Env) => Hera.rpcClient(pickFetcher(env.LEDGER, Mode.STRICT)), billing: (env: Env) => Hera.rpcClient(env.BILLING) }`),
        { config: null },
      ).errors,
    ).toEqual([]);

    // Planned service is skipped
    expect(
      verify(worker(`{ ledger: (env: Env) => Hera.rpcClient(env.BILLING), billing: (env: Env) => Hera.rpcClient(env.LEDGER) }`), {
        svc: SVC(`, planned: "later"`),
      }).errors,
    ).toEqual([]);
  });

  // admits: integration: inline @pragma-allow on arch-client-binding-mismatch obeys archetype override mode (warn-and-log vs deny)
  test("pragma-allow downgrades mismatch under warn-and-log and is refused under deny", () => {
    const allowedSrc = `export default Hera.createWorker<Env>()(service, { rpc: (ctx, input) => ${BOTH} }, {
  clients: {
    // @pragma-allow arch-client-binding-mismatch: temporary cutover alias
    ledger: (env: Env) => Hera.rpcClient(env.BILLING),
    billing: (env: Env) => Hera.rpcClient(env.BILLING),
  },
});\n`;
    const relaxed = verify(allowedSrc, { svc: SVC("", "Relaxed") });
    expect(relaxed.errors).toEqual([]);
    expect(relaxed.warnings.map((f) => `${f.slug}|${f.symbol}`)).toEqual(["arch-client-binding-mismatch|ledger"]);
    expect(relaxed.overrides).toHaveLength(1);
    expect(relaxed.overrides[0]!.honoured).toBe(true);

    const strict = verify(allowedSrc, { svc: SVC("", "Strict") });
    expect(strict.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual(["arch-client-binding-mismatch|ledger"]);
    expect(strict.overrides).toHaveLength(1);
    expect(strict.overrides[0]!.honoured).toBe(false);
  });
});
