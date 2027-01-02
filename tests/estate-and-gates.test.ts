import { describe, expect, test } from "bun:test";
import type { V1CallEdge, V1Observations } from "../src/contracts/index";
import { assembleV1Graph } from "../src/core/graph/index";
import { parseV1Sources, type ServiceInfraFacts, type SourceFileInput } from "../src/core/parse/index";
import { diffV1Graphs, verifyV1 } from "../src/core/verify/index";
import { parseV1InfraConfigText } from "../src/io/index";

/** Build a clean multi-service TS estate: sync BFF + modular clients + webhook/queue + open beacon + multi-exposure Worker. */
function buildCleanEstate(): { files: SourceFileInput[]; infra: Map<string, ServiceInfraFacts> } {
  const files: SourceFileInput[] = [
    {
      path: "packages/contracts/src/session.ts",
      service: "contracts",
      lang: "ts",
      source: `
        export const SessionObj = defineObject({
          id: "srn:obj:acme-accounts/Session",
          states: {
            raw: "entry",
            verified: { kind: "minted", owner: "acme-accounts" },
            revoked: { kind: "minted", owner: "acme-accounts", terminal: true },
          },
          order: ["raw", "verified", "revoked"],
          alias: "User Session",
        });

        /** @pragma:obj srn:obj:acme-accounts/Session#raw (entry) */
        export interface RawCredentials { token: string; }

        /** @pragma:obj srn:obj:acme-accounts/Session#verified (minted: acme-accounts) */
        export interface Session { userId: string; orgId: string; }

        /** @pragma:obj srn:obj:acme-product/OrderReceipt#issued (minted: acme-product, terminal) */
        export interface OrderReceipt { orderId: string; }

        /** @pragma:wire srn:wire:acme-gateway/ApiResult@1 */
        export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string };
      `,
    },
    {
      path: "packages/contracts/src/index.ts",
      service: "contracts",
      lang: "ts",
      source: `export { RawCredentials, Session, OrderReceipt, ApiResult } from "./session";`,
    },
    {
      path: "packages/other-pkg/src/index.ts",
      service: "other-pkg",
      lang: "ts",
      source: `
        /** @pragma:obj srn:obj:acme-other/Session#raw (entry) */
        export interface Session { unrelated: boolean; }
      `,
    },
    {
      path: "apps/acme-web/src/client.ts",
      service: "acme-web",
      lang: "ts",
      source: `
        import type { RawCredentials, Session, ApiResult } from "../../../packages/contracts/src/index";
        export const bff = bffClient({
          from: "srn:door:acme-web/app",
          to: "srn:door:acme-gateway/bff",
          via: "https",
          calls: {
            login: async (creds: RawCredentials): Promise<ApiResult<Session>> => ({ ok: true, data: { userId: "1", orgId: "1" } }),
          },
        });
      `,
    },
    {
      path: "apps/acme-site/src/beacon.ts",
      service: "acme-site",
      lang: "ts",
      source: `
        /** @pragma:obj srn:obj:acme-site/BeaconEvent#raw (entry) */
        export interface BeaconEvent { page: string; }
        export const beaconClient = defineClient({
          to: "srn:door:acme-gateway/bff-public",
          via: "https",
          guards: [],
          open: { because: "anonymous landing page telemetry" },
          calls: {
            ping: async (ev: BeaconEvent): Promise<void> => {},
          },
        });
      `,
    },
    {
      path: "apps/acme-gateway/src/doors.ts",
      service: "acme-gateway",
      lang: "ts",
      source: `
        import type { RawCredentials, Session, OrderReceipt, ApiResult } from "../../../packages/contracts/src/index";

        export const bffDoor = defineDoor({
          door: "srn:door:acme-gateway/bff",
          accepts: ["srn:obj:acme-accounts/Session#raw"],
          returns: ["srn:obj:acme-accounts/Session#verified"],
          envelope: "srn:wire:acme-gateway/ApiResult@1",
          guards: ["srn:flag:acme-gateway/BFF_ENABLED"],
        });

        export const bffPublicDoor = defineDoor({
          door: "srn:door:acme-gateway/bff-public",
          accepts: ["srn:obj:acme-site/BeaconEvent#raw"],
          guards: [],
          open: { because: "anonymous landing page telemetry" },
        });

        export const internalBindingDoor = defineDoor({
          door: "srn:door:acme-gateway/internal-rpc",
          exposure: "binding",
          accepts: ["srn:obj:acme-accounts/Session#verified"],
          returns: ["srn:obj:acme-product/OrderReceipt#issued"],
          envelope: "srn:wire:acme-gateway/ApiResult@1",
        });

        export const accountsRpc = rpcBoundary({
          to: "srn:door:acme-accounts/verify",
          calls: {
            verify: async (creds: RawCredentials): Promise<ApiResult<Session>> => {
              const r = await env.ACCOUNTS.fetch("https://internal.example/verify");
              return r.json();
            },
          },
        });

        export const productReadClient = defineClient({
          to: "srn:door:acme-product/orders",
          guards: ["srn:flag:acme-gateway/ORDERS_READ"],
          calls: {
            getOrder: async (session: Session): Promise<ApiResult<OrderReceipt>> => ({ ok: true, data: { orderId: "1" } }),
          },
        });
        export const productWriteClient = defineClient({
          to: "srn:door:acme-product/orders",
          guards: ["srn:flag:acme-gateway/ORDERS_WRITE"],
          calls: {
            createOrder: async (session: Session): Promise<ApiResult<OrderReceipt>> => ({ ok: true, data: { orderId: "2" } }),
          },
        });
      `,
    },
    {
      path: "apps/acme-accounts/src/verify.ts",
      service: "acme-accounts",
      lang: "ts",
      source: `
        export type Env = {
          /** @pragma:key srn:secret:acme-accounts/SESSION_HMAC_KEY */
          SESSION_HMAC_KEY: string;
        };

        export const verifySession = verifier(
          {
            name: "verify-session-hmac",
            from: "srn:obj:acme-accounts/Session#raw",
            to: "srn:obj:acme-accounts/Session#verified",
            anchor: { srn: "srn:secret:acme-accounts/SESSION_HMAC_KEY" },
          },
          async () => ({}),
        );

        export const verifyDoor = defineDoor({
          door: "srn:door:acme-accounts/verify",
          accepts: ["srn:obj:acme-accounts/Session#raw"],
          returns: ["srn:obj:acme-accounts/Session#verified"],
          envelope: "srn:wire:acme-gateway/ApiResult@1",
        });
      `,
    },
    {
      path: "apps/acme-product/src/orders.ts",
      service: "acme-product",
      lang: "ts",
      source: `
        export const ordersDoor = defineDoor({
          door: "srn:door:acme-product/orders",
          accepts: ["srn:obj:acme-accounts/Session#verified"],
          returns: ["srn:obj:acme-product/OrderReceipt#issued"],
          envelope: "srn:wire:acme-gateway/ApiResult@1",
          guards: ["srn:flag:acme-product/ORDERS_ENABLED"],
        });
      `,
    },
    {
      path: "apps/acme-ingest/src/webhook.ts",
      service: "acme-ingest",
      lang: "ts",
      source: `
        export type Env = {
          /** @pragma:key srn:secret:acme-ingest/WEBHOOK_HMAC_SECRET */
          WEBHOOK_HMAC_SECRET: string;
        };

        export const WebhookObj = defineObject({
          id: "srn:obj:acme-ingest/WebhookEvent",
          states: {
            raw: "entry",
            verified: { kind: "minted", owner: "acme-ingest" },
          },
          order: ["raw", "verified"],
        });

        export const webhookDoor = defineDoor({
          door: "srn:door:acme-ingest/webhook",
          exposure: "webhook",
          accepts: ["srn:obj:acme-ingest/WebhookEvent#raw"],
        });

        export const verifyWebhook = verifier(
          {
            name: "verify-webhook-hmac",
            from: "srn:obj:acme-ingest/WebhookEvent#raw",
            to: "srn:obj:acme-ingest/WebhookEvent#verified",
            anchor: { srn: "srn:secret:acme-ingest/WEBHOOK_HMAC_SECRET" },
          },
          async () => ({}),
        );

        export const eventsQueue = queueClient({
          to: "srn:res:cloudflare/queue/events",
          in: ["srn:obj:acme-ingest/WebhookEvent#verified"],
          envelope: "srn:wire:acme-events/QueueEnvelope@1",
        });
      `,
    },
    {
      path: "apps/acme-events/src/consumer.ts",
      service: "acme-events",
      lang: "ts",
      source: `
        export const eventsConsumer = queueDoor({
          door: "srn:door:acme-events/ingest",
          from: "srn:res:cloudflare/queue/events",
          accepts: ["srn:obj:acme-ingest/WebhookEvent#verified"],
          envelope: "srn:wire:acme-events/QueueEnvelope@1",
        });
      `,
    },
  ];

  const infra = new Map<string, ServiceInfraFacts>([
    [
      "acme-gateway",
      parseV1InfraConfigText(
        "acme-gateway",
        "apps/acme-gateway/cloudflare.config.ts",
        `export default {
          worker: {
            name: "acme-gateway",
            workersDev: false,
            previewUrls: false,
            domains: ["api.example.com"],
            env: {
              ACCOUNTS: { type: "worker", worker: "acme-accounts" },
              PRODUCT: { type: "worker", worker: "acme-product" },
            },
          },
        };`,
      ),
    ],
    [
      "acme-accounts",
      parseV1InfraConfigText(
        "acme-accounts",
        "apps/acme-accounts/wrangler.jsonc",
        `{ "name": "acme-accounts", "workers_dev": false, "preview_urls": false }`,
      ),
    ],
    [
      "acme-product",
      parseV1InfraConfigText(
        "acme-product",
        "apps/acme-product/wrangler.jsonc",
        `{ "name": "acme-product", "workers_dev": false, "preview_urls": false }`,
      ),
    ],
    [
      "acme-ingest",
      parseV1InfraConfigText(
        "acme-ingest",
        "apps/acme-ingest/wrangler.jsonc",
        `{
          "name": "acme-ingest",
          "workers_dev": false,
          "preview_urls": false,
          "routes": [{ "pattern": "hooks.example.com/*" }],
          "queues": { "producers": [{ "binding": "EVENTS_Q", "queue": "events" }] }
        }`,
      ),
    ],
    [
      "acme-events",
      parseV1InfraConfigText(
        "acme-events",
        "apps/acme-events/wrangler.jsonc",
        `{
          "name": "acme-events",
          "workers_dev": false,
          "preview_urls": false,
          "queues": { "consumers": [{ "queue": "events" }] }
        }`,
      ),
    ],
  ]);

  return { files, infra };
}

describe("multi-service TS estate fixture (positive end-to-end)", () => {
  // admits: integration: proves full multi-service TS estate (sync BFF out[] propagation, modular client merge, multi-exposure Worker, webhook->queue->consumer, open beacon, srn:wire envelopes) assembles cleanly with 0 errors
  test("assembles clean estate with derived exposure/via, merged modular clients, queue trust propagation, and 0 errors", () => {
    const { files, infra } = buildCleanEstate();
    const ws = parseV1Sources(files, { source: "acme-estate", infraByService: infra });
    const assembled = assembleV1Graph(ws);
    const verified = verifyV1(ws, assembled);

    expect(verified.errors).toEqual([]);

    const { graph } = assembled;
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const callById = new Map(graph.edges.filter((e): e is V1CallEdge => e.type === "calls").map((e) => [e.id, e]));

    expect(nodeById.get("srn:door:acme-gateway/bff")?.exposure).toBe("public");
    expect(nodeById.get("srn:door:acme-gateway/internal-rpc")?.exposure).toBe("binding");
    expect(nodeById.get("srn:door:acme-accounts/verify")?.exposure).toBe("binding");
    expect(nodeById.get("srn:wire:acme-gateway/ApiResult@1")?.kind).toBe("wire");

    // BFF out[] return-proof propagation
    const bffEdge = callById.get("calls:srn:door:acme-web/app->srn:door:acme-gateway/bff");
    expect(bffEdge?.trust_anchors).toEqual({ srn: "srn:secret:acme-accounts/SESSION_HMAC_KEY" });

    // Infra-derived via + merged modular clients on ONE calls edge
    const productEdge = callById.get("calls:srn:svc:acme-gateway->srn:door:acme-product/orders");
    expect(productEdge?.via).toBe("binding");
    expect(productEdge?.declarations.length).toBe(2);
    expect(productEdge?.guards).toEqual(["srn:flag:acme-gateway/ORDERS_READ", "srn:flag:acme-gateway/ORDERS_WRITE"]);
    expect(productEdge?.in).toEqual(["srn:obj:acme-accounts/Session#verified"]);
    expect(productEdge?.out).toEqual(["srn:obj:acme-product/OrderReceipt#issued"]);
    expect(productEdge?.envelope).toBe("srn:wire:acme-gateway/ApiResult@1");
    expect(productEdge?.trust_anchors).toEqual({ srn: "srn:secret:acme-accounts/SESSION_HMAC_KEY" });

    // Queue forward edges + trust propagation (ingest -> queue -> events/ingest)
    const pushEdge = callById.get("calls:srn:svc:acme-ingest->srn:res:cloudflare/queue/events");
    const pullEdge = callById.get("calls:srn:res:cloudflare/queue/events->srn:door:acme-events/ingest");
    expect(pushEdge?.via).toBe("queue:push");
    expect(pushEdge?.trust_anchors).toEqual({ srn: "srn:secret:acme-ingest/WEBHOOK_HMAC_SECRET" });
    expect(pullEdge?.via).toBe("queue:pull");
    expect(pullEdge?.trust_anchors).toEqual({ srn: "srn:secret:acme-ingest/WEBHOOK_HMAC_SECRET" });

    // Open beacon preserves explicit empty guards: []
    const beaconEdge = callById.get("calls:srn:svc:acme-site->srn:door:acme-gateway/bff-public");
    expect(beaconEdge?.guards).toEqual([]);
    expect(beaconEdge?.open?.because).toBe("anonymous landing page telemetry");
  });
});

describe("all 6 enforcement gates negative cases and regressions", () => {
  // admits: integration: verifies G-Boundary fires boundary-raw-transport, boundary-type-missing, obj-type-unresolvable (including cycle), and via-config-mismatch across real TS parse + verify flow
  test("G-Boundary catches raw transport, untyped boundary methods, unresolvable/cyclic types, and infra mismatch", () => {
    const files: SourceFileInput[] = [
      { path: "packages/cyc/a.ts", service: "cyc", lang: "ts", source: `export * from "./b";` },
      { path: "packages/cyc/b.ts", service: "cyc", lang: "ts", source: `export * from "./a";` },
      {
        path: "apps/acme-api/src/bad.ts",
        service: "acme-api",
        lang: "ts",
        source: `
          import type { CyclicObj } from "../../../packages/cyc/a";

          export async function handler(env: { ACCOUNTS: Fetcher; EVENTS_Q: Queue }) {
            await env.ACCOUNTS.fetch("https://internal.example/bypass");
            await env.EVENTS_Q.send({ raw: true });
          }

          export const badDoor = defineDoor({
            door: "srn:door:acme-api/internal",
            exposure: "binding",
            accepts: ["srn:obj:acme-api/Req#raw"],
          });

          export const badClient = defineClient({
            to: "srn:door:acme-other/rpc",
            via: "binding",
            calls: {
              untyped: async (req): Promise<Response> => new Response(),
              cyclic: async (x: CyclicObj): Promise<void> => {},
            },
          });
        `,
      },
    ];
    const infra = new Map<string, ServiceInfraFacts>([
      [
        "acme-api",
        parseV1InfraConfigText("acme-api", "apps/acme-api/wrangler.jsonc", `{ "name": "acme-api", "workers_dev": true }`),
      ],
    ]);
    const ws = parseV1Sources(files, { infraByService: infra });
    const assembled = assembleV1Graph(ws);
    const slugs = verifyV1(ws, assembled).findings.map((f) => f.slug);

    expect(slugs).toContain("boundary-raw-transport");
    expect(slugs).toContain("boundary-type-missing");
    expect(slugs).toContain("obj-type-unresolvable");
    expect(slugs).toContain("via-config-mismatch");
  });

  // admits: integration: verifies G-Mint catches mint-owner-violation, mint-unanchored, and anchor-unprobed on external srn:res anchors
  test("G-Mint catches owner violation, unanchored mint, and unprobed external srn:res anchor", () => {
    const files: SourceFileInput[] = [
      {
        path: "apps/acme-gateway/src/bad-mint.ts",
        service: "acme-gateway",
        lang: "ts",
        source: `
          export const SessionObj = defineObject({
            id: "srn:obj:acme-accounts/Session",
            states: { raw: "entry", verified: { kind: "minted", owner: "acme-accounts" } },
          });

          export const illegalMint = defineTransition({
            name: "forged-session",
            from: "srn:obj:acme-accounts/Session#raw",
            to: "srn:obj:acme-accounts/Session#verified",
            anchor: null,
          });
        `,
      },
      {
        path: "apps/acme-vault/src/unprobed.ts",
        service: "acme-vault",
        lang: "ts",
        source: `
          export const DepositObj = defineObject({
            id: "srn:obj:acme-vault/Deposit",
            states: { pending: "entry", settled: { kind: "minted", owner: "acme-vault", terminal: true } },
          });

          export const settle = verifier(
            {
              name: "settle-onchain",
              from: "srn:obj:acme-vault/Deposit#pending",
              to: "srn:obj:acme-vault/Deposit#settled",
              anchor: { srn: "srn:res:evm-1329/contract/vault" },
            },
            async () => ({}),
          );
        `,
      },
    ];
    const ws = parseV1Sources(files);
    const assembled = assembleV1Graph(ws);
    const slugs = verifyV1(ws, assembled).findings.map((f) => f.slug);

    expect(slugs).toContain("mint-owner-violation");
    expect(slugs).toContain("mint-unanchored");
    expect(slugs).toContain("anchor-unprobed");
  });

  // admits: integration: verifies G-Trust catches unanchored external path, unobserved anchor, and self-forgeable anyOf while passing allOf
  test("G-Trust catches unanchored path, unobserved anchor, and 1-of-2 threshold self-forgery while passing allOf", () => {
    const buildVaultFixture = (formulaCode: string): SourceFileInput[] => [
      {
        path: "apps/acme-vault/src/approval.ts",
        service: "acme-vault",
        lang: "ts",
        source: `
          export type Env = {
            /** @pragma:key srn:secret:acme-vault/AGENT_KEY */
            AGENT_KEY: string;
          };

          export const ApprovalObj = defineObject({
            id: "srn:obj:acme-vault/UserApproval",
            states: {
              pending: "entry",
              approved: { kind: "minted", owner: "acme-vault", independent: true },
            },
            order: ["pending", "approved"],
          });

          export const approve = verifier(
            {
              name: "verify-user-approval",
              from: "srn:obj:acme-vault/UserApproval#pending",
              to: "srn:obj:acme-vault/UserApproval#approved",
              anchor: ${formulaCode},
            },
            async () => ({}),
          );

          export const executeDoor = defineDoor({
            door: "srn:door:acme-vault/execute",
            exposure: "binding",
            accepts: ["srn:obj:acme-vault/UserApproval#approved"],
          });
        `,
      },
    ];

    const badWs = parseV1Sources(
      buildVaultFixture(
        `{ anyOf: [{ srn: "srn:secret:acme-vault/AGENT_KEY" }, { srn: "srn:res:idp/user-eoa", probe: "eth_call:base:0x1111111111111111111111111111111111111111:0x1626ba7e" }] }`,
      ),
    );
    expect(verifyV1(badWs, assembleV1Graph(badWs)).findings.map((f) => f.slug)).toContain("trust-self-forgeable");

    const goodWs = parseV1Sources(
      buildVaultFixture(`{ allOf: [{ srn: "srn:res:idp/user-eoa", probe: "eth_call:base:0x1111111111111111111111111111111111111111:0x1626ba7e" }] }`),
    );
    expect(verifyV1(goodWs, assembleV1Graph(goodWs)).errors).toEqual([]);

    const obs: V1Observations = {
      anchors: [{ srn: "srn:res:idp/user-eoa", observed: false }],
      service_envs: {},
    };
    const unobsAssembled = assembleV1Graph(goodWs, { observations: obs });
    expect(verifyV1(goodWs, unobsAssembled, { observations: obs }).findings.map((f) => f.slug)).toContain(
      "trust-anchor-unobserved",
    );

    const unanchoredWs = parseV1Sources([
      {
        path: "apps/acme-edge/src/edge.ts",
        service: "acme-edge",
        lang: "ts",
        source: `
          export const pub = defineDoor({ door: "srn:door:acme-edge/public", exposure: "public", accepts: ["srn:obj:acme-edge/Req#raw"] });
          export const toBilling = defineClient({ to: "srn:door:acme-billing/payout", via: "https", in: ["srn:obj:acme-edge/Req#raw"] });
        `,
      },
      {
        path: "apps/acme-billing/src/payout.ts",
        service: "acme-billing",
        lang: "ts",
        source: `
          export const payout = defineDoor({ door: "srn:door:acme-billing/payout", exposure: "binding", accepts: ["srn:obj:acme-edge/Req#raw"] });
        `,
      },
    ]);
    expect(verifyV1(unanchoredWs, assembleV1Graph(unanchoredWs)).findings.map((f) => f.slug)).toContain(
      "trust-unanchored-path",
    );
  });

  // admits: integration: verifies G-Contract catches all 5 contract slugs across both sync RPC and async producer->queue->consumer hops
  test("G-Contract catches missing target, in/out mismatch, @1 vs @2 version mismatch, and wire envelope mismatch", () => {
    const files: SourceFileInput[] = [
      {
        path: "apps/acme-caller/src/clients.ts",
        service: "acme-caller",
        lang: "ts",
        source: `
          export const missingTarget = defineClient({ to: "srn:door:acme-billing/does-not-exist", via: "https", in: ["srn:obj:acme-caller/Req#raw"] });
          export const badSync = defineClient({
            to: "srn:door:acme-target/rpc",
            via: "https",
            in: ["srn:obj:acme-target/Cmd#verified@1"],
            out: ["srn:obj:acme-target/WrongOut#done"],
            envelope: "srn:wire:acme-target/WrongEnv@1",
          });
          export const badQueuePush = queueClient({
            to: "srn:res:cloudflare/queue/jobs",
            in: ["srn:obj:acme-caller/WrongJob#raw"],
            envelope: "srn:wire:acme-jobs/Envelope@1",
          });
        `,
      },
      {
        path: "apps/acme-target/src/doors.ts",
        service: "acme-target",
        lang: "ts",
        source: `
          export const rpcDoor = defineDoor({
            door: "srn:door:acme-target/rpc",
            exposure: "binding",
            accepts: ["srn:obj:acme-target/Cmd#verified@2"],
            returns: ["srn:obj:acme-target/Result#done"],
            envelope: "srn:wire:acme-target/RpcEnv@1",
          });
          export const jobsConsumer = queueDoor({
            door: "srn:door:acme-target/jobs",
            from: "srn:res:cloudflare/queue/jobs",
            accepts: ["srn:obj:acme-target/Job#verified"],
            envelope: "srn:wire:acme-jobs/Envelope@2",
          });
        `,
      },
    ];
    const ws = parseV1Sources(files);
    const slugs = verifyV1(ws, assembleV1Graph(ws)).findings.map((f) => f.slug);

    expect(slugs).toContain("contract-target-missing");
    expect(slugs).toContain("contract-version-mismatch");
    expect(slugs).toContain("contract-in-mismatch");
    expect(slugs).toContain("contract-out-mismatch");
    expect(slugs).toContain("contract-envelope-mismatch");
  });

  // admits: algorithmic: verifies G-Posture diffV1Graphs detects trust lost, state widened (order + minted->entry), guard removed, new unanchored path, and advisory exposure widened
  test("G-Posture detects all 5 posture regressions with posture-exposure-widened as non-blocking warn", () => {
    const baseFiles: SourceFileInput[] = [
      {
        path: "apps/acme-core/src/index.ts",
        service: "acme-core",
        lang: "ts",
        source: `
          export const OrderObj = defineObject({
            id: "srn:obj:acme-core/Order",
            states: { raw: "entry", verified: { kind: "minted", owner: "acme-core" }, approved: { kind: "minted", owner: "acme-core" } },
            order: ["raw", "verified", "approved"],
          });
          export const v1 = verifier({ name: "v-order", from: "srn:obj:acme-core/Order#raw", to: "srn:obj:acme-core/Order#approved", anchor: { allOf: [{ srn: "srn:secret:acme-core/K" }, { srn: "srn:res:idp/user-eoa", probe: "eth_call:base:0x1111111111111111111111111111111111111111:0x1626ba7e" }] } }, async () => ({}));
          export const pub = defineDoor({ door: "srn:door:acme-core/api", exposure: "public", accepts: ["srn:obj:acme-core/Order#raw"], guards: ["srn:flag:acme-core/RATE_LIMIT"] });
          export const settle = defineDoor({ door: "srn:door:acme-core/settle", exposure: "binding", accepts: ["srn:obj:acme-core/Order#approved"], guards: ["srn:flag:acme-core/SETTLE_GUARD"] });
          export const callSettle = defineClient({ to: "srn:door:acme-core/settle", via: "https", in: ["srn:obj:acme-core/Order#approved"] });
        `,
      },
    ];
    const headFiles: SourceFileInput[] = [
      {
        path: "apps/acme-core/src/index.ts",
        service: "acme-core",
        lang: "ts",
        source: `
          export const OrderObj = defineObject({
            id: "srn:obj:acme-core/Order",
            states: { raw: "entry", verified: { kind: "minted", owner: "acme-core" }, approved: { kind: "minted", owner: "acme-core" } },
            order: ["raw", "verified", "approved"],
          });
          export const v1 = verifier({ name: "v-order", from: "srn:obj:acme-core/Order#raw", to: "srn:obj:acme-core/Order#approved", anchor: { anyOf: [{ srn: "srn:secret:acme-core/K" }, { srn: "srn:res:idp/user-eoa", probe: "eth_call:base:0x1111111111111111111111111111111111111111:0x1626ba7e" }] } }, async () => ({}));
          export const pub = defineDoor({ door: "srn:door:acme-core/api", exposure: "public", accepts: ["srn:obj:acme-core/Order#raw"], guards: [] });
          export const settle = defineDoor({ door: "srn:door:acme-core/settle", exposure: "public", accepts: ["srn:obj:acme-core/Order#verified"], guards: [] });
          export const callSettle = defineClient({ to: "srn:door:acme-core/settle", via: "https", in: ["srn:obj:acme-core/Order#approved"] });
          export const internalDoor = defineDoor({ door: "srn:door:acme-core/admin", exposure: "binding", accepts: ["srn:obj:acme-core/Order#raw"] });
          export const unanchoredCall = defineClient({ to: "srn:door:acme-core/admin", via: "https", in: ["srn:obj:acme-core/Order#raw"] });
        `,
      },
    ];

    const baseGraph = assembleV1Graph(parseV1Sources(baseFiles)).graph;
    const headGraph = assembleV1Graph(parseV1Sources(headFiles)).graph;
    const diff = diffV1Graphs(baseGraph, headGraph);

    const bySlug = new Map(diff.findings.map((f) => [f.slug, f]));
    expect(bySlug.get("posture-trust-lost")?.tier).toBe("error");
    expect(bySlug.get("posture-state-widened")?.tier).toBe("error");
    expect(bySlug.get("posture-guard-removed")?.tier).toBe("error");
    expect(bySlug.get("posture-new-unanchored-path")?.tier).toBe("error");
    expect(bySlug.get("posture-exposure-widened")?.tier).toBe("warn");
  });

  // admits: integration: verifies G-Coherence catches orphaned minted state (honoring terminal: true), missing derived_from read, and dev->prod anchor splice
  test("G-Coherence catches orphaned minted state, missing derived_from read, and dev->prod anchor splice", () => {
    const files: SourceFileInput[] = [
      {
        path: "apps/acme-vault/src/vault.ts",
        service: "acme-vault",
        lang: "ts",
        source: `
          export const QuoteObj = defineObject({
            id: "srn:obj:acme-vault/Quote",
            states: {
              raw: "entry",
              signed: { kind: "minted", owner: "acme-vault" },
              archived: { kind: "minted", owner: "acme-vault", terminal: true },
            },
            derived_from: ["srn:config:acme-vault/CHAIN_ID"],
          });

          export const signQuote = verifier(
            {
              name: "sign-quote",
              from: "srn:obj:acme-vault/Quote#raw",
              to: "srn:obj:acme-vault/Quote#signed",
              env: "prod",
              anchor: { srn: "srn:res:evm-1329/contract/quoter", probe: "eth_call:base:0x1111111111111111111111111111111111111111:0x3644e515" },
            },
            async () => ({}),
          );
        `,
      },
    ];
    const obs: V1Observations = {
      anchors: [{ srn: "srn:res:evm-1329/contract/quoter", observed: true, env: "dev" }],
      service_envs: { "acme-vault": "prod" },
    };
    const ws = parseV1Sources(files);
    const assembled = assembleV1Graph(ws, { observations: obs });
    const findings = verifyV1(ws, assembled, { observations: obs }).findings;
    const slugs = findings.map((f) => f.slug);

    expect(slugs).toContain("obj-state-orphaned");
    expect(slugs).toContain("derived-param-missing");
    expect(slugs).toContain("env-anchor-mismatch");
    expect(findings.some((f) => f.slug === "obj-state-orphaned" && f.message.includes("#archived"))).toBe(false);
  });

  // admits: integration: verifies qualified primitives, Effect.Effect return extraction, ObjConst.state refs, redundant infra warn, and minted->entry widening without explicit order
  test("supports qualified calls, Effect.Effect return annotations, ObjConst.state refs, and minted->entry widening", () => {
    const files: SourceFileInput[] = [
      {
        path: "packages/sdk-types/index.ts",
        service: "sdk-types",
        lang: "ts",
        source: `
          export const TicketObj = SdkV1.defineObject({
            id: "srn:obj:acme-auth/Ticket",
            states: { raw: "entry", verified: { kind: "minted", owner: "acme-auth" } },
          });
          /** @pragma:obj srn:obj:acme-auth/Ticket#raw (entry) */
          export interface RawTicket { tok: string; }
          /** @pragma:obj srn:obj:acme-auth/Ticket#verified (minted: acme-auth) */
          export interface VerifiedTicket { sub: string; }
          /** @pragma:wire srn:wire:acme-auth/EffectEnv@1 */
          export type EffectEnv<T> = { value: T };
        `,
      },
      {
        path: "apps/acme-auth/src/index.ts",
        service: "acme-auth",
        lang: "ts",
        source: `
          import { TicketObj, type RawTicket, type VerifiedTicket, type EffectEnv } from "../../../packages/sdk-types/index";

          export const verifyDoor = SdkV1.defineDoor({
            door: "srn:door:acme-auth/verify",
            exposure: "binding",
            accepts: [TicketObj.raw],
            returns: [TicketObj.states.verified],
            envelope: "srn:wire:acme-auth/EffectEnv@1",
            mints: [{ to: TicketObj.verified, from: [TicketObj.raw], anchor: { srn: "srn:secret:acme-auth/TICKET_KEY" } }],
          });

          export const consumeDoor = SdkV1.defineDoor({
            door: "srn:door:acme-auth/use",
            accepts: [TicketObj.verified],
            returns: [TicketObj.verified],
            envelope: "srn:wire:acme-auth/EffectEnv@1",
          });

          export const effClient = SdkV1.defineClient({
            to: "srn:door:acme-auth/use",
            calls: {
              run: (t: VerifiedTicket): Effect.Effect<EffectEnv<VerifiedTicket>, Error> => ({}) as never,
            },
          });
        `,
      },
    ];
    const infra = new Map<string, ServiceInfraFacts>([
      [
        "acme-auth",
        parseV1InfraConfigText("acme-auth", "apps/acme-auth/wrangler.jsonc", `{ "name": "acme-auth", "workers_dev": false, "preview_urls": false }`),
      ],
    ]);
    const ws = parseV1Sources(files, { infraByService: infra });
    const assembled = assembleV1Graph(ws);
    const verified = verifyV1(ws, assembled);

    expect(verified.errors).toEqual([]);
    expect(verified.warnings.some((w) => w.slug === "via-config-mismatch")).toBe(true);

    const useEdge = assembled.graph.edges.find(
      (e): e is V1CallEdge => e.type === "calls" && e.id === "calls:srn:svc:acme-auth->srn:door:acme-auth/use",
    );
    expect(useEdge?.in).toEqual(["srn:obj:acme-auth/Ticket#verified"]);
    expect(useEdge?.out).toEqual(["srn:obj:acme-auth/Ticket#verified"]);
    expect(useEdge?.envelope).toBe("srn:wire:acme-auth/EffectEnv@1");
    expect(useEdge?.trust_anchors).toEqual({ srn: "srn:secret:acme-auth/TICKET_KEY" });

    const widenedHead = {
      ...assembled.graph,
      nodes: assembled.graph.nodes.map((n) =>
        n.id === "srn:door:acme-auth/use" ? { ...n, accepts: ["srn:obj:acme-auth/Ticket#raw"] } : n,
      ),
    };
    const diff = diffV1Graphs(assembled.graph, widenedHead);
    expect(diff.findings.some((f) => f.slug === "posture-state-widened" && f.tier === "error")).toBe(true);
  });

  // admits: boundary-io: exercises lexTs, readExpr, and parseOpenReason across all TS open escape shapes (empty/whitespace/escaped-whitespace/bool/null/dynamic/template/as-op/spread/computed/duplicate) and valid open/non-open controls
  test("fails_closed_on_ts_unjustified_open_declarations", () => {
    const files: SourceFileInput[] = [
      {
        path: "apps/acme-edge/src/open-escapes.ts",
        service: "acme-edge",
        lang: "ts",
        source: `
          const reason = "dynamic";
          const extra = { because: "" };
          const open = { because: "shorthand" };

          export const emptyObj = defineDoor({ door: "srn:door:acme-edge/empty-obj", exposure: "public", open: {} });
          export const emptyStr = defineDoor({ door: "srn:door:acme-edge/empty-str", exposure: "public", open: { because: "" } });
          export const blankStr = defineDoor({ door: "srn:door:acme-edge/blank-str", exposure: "public", open: { because: "   \\t  " } });
          export const escapedBlank = defineDoor({ door: "srn:door:acme-edge/escaped-blank", exposure: "public", open: { because: "\\u0020\\x20\\u{20}" } });
          export const tplEscapedBlank = defineDoor({ door: "srn:door:acme-edge/tpl-escaped-blank", exposure: "public", open: { because: \`\\u0020\` } });
          export const boolTrue = defineDoor({ door: "srn:door:acme-edge/bool-true", exposure: "public", open: true });
          export const boolFalse = defineDoor({ door: "srn:door:acme-edge/bool-false", exposure: "public", open: false });
          export const nullOpen = defineDoor({ door: "srn:door:acme-edge/null-open", exposure: "public", open: null });
          export const varBecause = defineDoor({ door: "srn:door:acme-edge/var-because", exposure: "public", open: { because: reason } });
          export const tplBecause = defineDoor({ door: "srn:door:acme-edge/tpl-because", exposure: "public", open: { because: \`for \${reason}\` } });
          export const concatBecause = defineDoor({ door: "srn:door:acme-edge/concat-because", exposure: "public", open: { because: "ok" + reason } });
          export const asOpBecause = defineDoor({ door: "srn:door:acme-edge/as-op-because", exposure: "public", open: { because: "ok" as string + reason } });
          export const spreadOpen = defineDoor({ door: "srn:door:acme-edge/spread-open", exposure: "public", open: { because: "ok", ...extra } });
          export const shorthandOpen = defineDoor({ door: "srn:door:acme-edge/shorthand-open", exposure: "public", open });
          export const computedOpen = defineDoor({ door: "srn:door:acme-edge/computed-open", exposure: "public", ["open"]: {} });
          export const computedBecause = defineDoor({ door: "srn:door:acme-edge/computed-because", exposure: "public", open: { ["because"]: "" } });
          export const dupBecause = defineDoor({ door: "srn:door:acme-edge/dup-because", exposure: "public", open: { because: "ok", because: "" } });
          export const clientEmpty = defineClient({ to: "srn:door:acme-edge/valid-open", via: "https", open: {} });
          export const clientBlank = defineClient({ to: "srn:door:acme-edge/valid-open", via: "https", open: { because: "" } });
          export const clientBool = defineClient({ to: "srn:door:acme-edge/valid-open", via: "https", open: true });

          // Valid controls (must not trigger posture-open-unjustified)
          export const validOpen = defineDoor({ door: "srn:door:acme-edge/valid-open", exposure: "public", open: { because: "public healthcheck" } as const });
          export const validBacktick = defineDoor({ door: "srn:door:acme-edge/valid-backtick", exposure: "public", open: { because: \`static webhook ingress\` } });
          export const nonOpenDoor = defineDoor({ door: "srn:door:acme-edge/non-open", exposure: "public", accepts: ["srn:obj:acme-edge/Req#raw"] });
        `,
      },
    ];

    const ws = parseV1Sources(files);
    const assembled = assembleV1Graph(ws);
    const verified = verifyV1(ws, assembled);
    const openFindings = verified.errors.filter((f) => f.slug === "posture-open-unjustified");
    const flaggedSymbols = openFindings.map((f) => f.symbol);

    const expectedFlagged = [
      "emptyObj", "emptyStr", "blankStr", "escapedBlank", "tplEscapedBlank", "boolTrue", "boolFalse", "nullOpen",
      "varBecause", "tplBecause", "concatBecause", "asOpBecause", "spreadOpen", "shorthandOpen",
      "computedOpen", "computedBecause", "dupBecause", "clientEmpty", "clientBlank", "clientBool",
    ];
    for (const sym of expectedFlagged) {
      expect(flaggedSymbols, `expected ${sym} to fail closed`).toContain(sym);
    }
    expect(flaggedSymbols).not.toContain("validOpen");
    expect(flaggedSymbols).not.toContain("validBacktick");
    expect(flaggedSymbols).not.toContain("nonOpenDoor");

    // Diff against itself must surface posture-open-unjustified without duplication
    const diff = diffV1Graphs(assembled.graph, assembled.graph, ws.parseFindings);
    const diffOpen = diff.findings.filter((f) => f.slug === "posture-open-unjustified" && f.tier === "error");
    expect(diffOpen.length).toBe(expectedFlagged.length);

    // verifyV1 with baseGraph must not duplicate posture-open-unjustified findings
    const combined = verifyV1(ws, assembled, { baseGraph: assembled.graph });
    expect(combined.errors.filter((f) => f.slug === "posture-open-unjustified").length).toBe(expectedFlagged.length);
  });

  // admits: algorithmic: pins cross-object minted->entry, dropped-minted, stateless replacement, deleted-base-object, single-report Step1+Step2 interaction, and zero-FP additive entry payload / minted consolidation / minted swap cases on doors and edges
  test("fails_closed_on_cross_object_minted_to_entry_state_widening", () => {
    const sharedObjects = `
      export const OrgObj = defineObject({
        id: "srn:obj:acme/org",
        states: {
          raw: "entry",
          "ctx-member": { kind: "minted", owner: "acme" },
          "ctx-operator": { kind: "minted", owner: "acme" },
          "ctx-admin": { kind: "minted", owner: "acme" },
        },
        order: ["raw", "ctx-member", "ctx-operator", "ctx-admin"],
      });
      export const SessionObj = defineObject({
        id: "srn:obj:acme/session",
        states: { cookie: "entry" },
      });
      export const TenantObj = defineObject({
        id: "srn:obj:acme/tenant",
        states: { verified: { kind: "minted", owner: "acme" } },
      });
      export const BillingObj = defineObject({
        id: "srn:obj:acme/billing",
        states: { admin: { kind: "minted", owner: "acme" } },
      });
      export const ReqObj = defineObject({
        id: "srn:obj:acme/req",
        states: { raw: "entry" },
      });
    `;

    const buildGraph = (body: string, includeOrg = true) => {
      const objects = includeOrg
        ? sharedObjects
        : sharedObjects.replace(/export const OrgObj = defineObject\([\s\S]*?\}\);/, "");
      const ws = parseV1Sources([{ path: "apps/acme/src/index.ts", service: "acme", lang: "ts", source: `${objects}\n${body}` }]);
      return assembleV1Graph(ws).graph;
    };

    const baseGraph = buildGraph(`
      export const standaloneDoor = defineDoor({ door: "srn:door:acme/standalone", exposure: "public", accepts: ["srn:obj:acme/org#ctx-admin@1"] });
      export const doorWithBody = defineDoor({ door: "srn:door:acme/with-body", exposure: "public", accepts: ["srn:obj:acme/org#ctx-admin@1", "srn:obj:acme/req#raw@1"] });
      export const doorDropToBody = defineDoor({ door: "srn:door:acme/drop-to-body", exposure: "public", accepts: ["srn:obj:acme/org#ctx-admin@1", "srn:obj:acme/req#raw@1"] });
      export const doorDropAll = defineDoor({ door: "srn:door:acme/drop-all", exposure: "public", accepts: ["srn:obj:acme/org#ctx-admin@1"] });
      export const doorTwoMinted = defineDoor({ door: "srn:door:acme/two-minted", exposure: "public", accepts: ["srn:obj:acme/org#ctx-admin@1", "srn:obj:acme/tenant#verified@1"] });
      export const doorStateless = defineDoor({ door: "srn:door:acme/stateless", exposure: "public", accepts: ["srn:obj:acme/org#ctx-admin@1"] });
      export const doorSameAndCross = defineDoor({ door: "srn:door:acme/same-and-cross", exposure: "public", accepts: ["srn:obj:acme/org#ctx-admin@1"] });
      export const edgeTarget = defineDoor({ door: "srn:door:acme/edge-target", exposure: "binding", accepts: ["srn:obj:acme/org#ctx-admin@1"] });
      export const edgeClient = defineClient({ to: "srn:door:acme/edge-target", via: "https", in: ["srn:obj:acme/org#ctx-admin@1"] });

      // Non-widening control doors
      export const doorAddPayload = defineDoor({ door: "srn:door:acme/add-payload", exposure: "public", accepts: ["srn:obj:acme/org#ctx-admin@1"] });
      export const doorConsolidate = defineDoor({ door: "srn:door:acme/consolidate", exposure: "public", accepts: ["srn:obj:acme/org#ctx-member@1", "srn:obj:acme/org#ctx-operator@1"] });
      export const doorSwapMinted = defineDoor({ door: "srn:door:acme/swap-minted", exposure: "public", accepts: ["srn:obj:acme/org#ctx-admin@1"] });
    `);

    const headGraph = buildGraph(`
      export const standaloneDoor = defineDoor({ door: "srn:door:acme/standalone", exposure: "public", accepts: ["srn:obj:acme/session#cookie@1"] });
      export const doorWithBody = defineDoor({ door: "srn:door:acme/with-body", exposure: "public", accepts: ["srn:obj:acme/session#cookie@1", "srn:obj:acme/req#raw@1"] });
      export const doorDropToBody = defineDoor({ door: "srn:door:acme/drop-to-body", exposure: "public", accepts: ["srn:obj:acme/req#raw@1"] });
      export const doorDropAll = defineDoor({ door: "srn:door:acme/drop-all", exposure: "public", accepts: [] });
      export const doorTwoMinted = defineDoor({ door: "srn:door:acme/two-minted", exposure: "public", accepts: ["srn:obj:acme/tenant#verified@1", "srn:obj:acme/session#cookie@1"] });
      export const doorStateless = defineDoor({ door: "srn:door:acme/stateless", exposure: "public", accepts: ["srn:obj:acme/session@1"] });
      export const doorSameAndCross = defineDoor({ door: "srn:door:acme/same-and-cross", exposure: "public", accepts: ["srn:obj:acme/org#raw@1", "srn:obj:acme/req#raw@1"] });
      export const edgeTarget = defineDoor({ door: "srn:door:acme/edge-target", exposure: "binding", accepts: ["srn:obj:acme/org#ctx-admin@1"] });
      export const edgeClient = defineClient({ to: "srn:door:acme/edge-target", via: "https", in: ["srn:obj:acme/session#cookie@1"] });

      // Non-widening controls (must NOT fire posture-state-widened)
      export const doorAddPayload = defineDoor({ door: "srn:door:acme/add-payload", exposure: "public", accepts: ["srn:obj:acme/org#ctx-admin@1", "srn:obj:acme/req#raw@1"] });
      export const doorConsolidate = defineDoor({ door: "srn:door:acme/consolidate", exposure: "public", accepts: ["srn:obj:acme/org#ctx-admin@1", "srn:obj:acme/req#raw@1"] });
      export const doorSwapMinted = defineDoor({ door: "srn:door:acme/swap-minted", exposure: "public", accepts: ["srn:obj:acme/billing#admin@1", "srn:obj:acme/req#raw@1"] });
    `);

    const diff = diffV1Graphs(baseGraph, headGraph);
    const widened = diff.findings.filter((f) => f.slug === "posture-state-widened" && f.tier === "error");
    const widenedSyms = widened.map((f) => f.symbol);

    expect(widenedSyms).toContain("srn:door:acme/standalone");
    expect(widenedSyms).toContain("srn:door:acme/with-body");
    expect(widenedSyms).toContain("srn:door:acme/drop-to-body");
    expect(widenedSyms).toContain("srn:door:acme/drop-all");
    expect(widenedSyms).toContain("srn:door:acme/two-minted");
    expect(widenedSyms).toContain("srn:door:acme/stateless");
    expect(widenedSyms).toContain("calls:srn:svc:acme->srn:door:acme/edge-target");
    // Same-object widening + additive entry payload reports exactly once (no Step 1 + Step 2 duplicate)
    expect(widened.filter((f) => f.symbol === "srn:door:acme/same-and-cross").length).toBe(1);
    // Zero false positives on additive payload, same-base minted consolidation, and cross-base minted swap
    expect(widenedSyms).not.toContain("srn:door:acme/add-payload");
    expect(widenedSyms).not.toContain("srn:door:acme/consolidate");
    expect(widenedSyms).not.toContain("srn:door:acme/swap-minted");

    // Deleted base object (org only defined in baseNodes, session only in headNodes) still fails closed
    const headWithoutOrg = buildGraph(
      `export const standaloneDoor = defineDoor({ door: "srn:door:acme/standalone", exposure: "public", accepts: ["srn:obj:acme/session#cookie@1"] });`,
      false,
    );
    const delDiff = diffV1Graphs(baseGraph, headWithoutOrg);
    expect(delDiff.findings.some((f) => f.slug === "posture-state-widened" && f.symbol === "srn:door:acme/standalone")).toBe(true);
  });
});
