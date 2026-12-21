import { describe, expect, test } from "bun:test";
import type { V1CallEdge, V1PinCache } from "../../src/contracts/v1/index";
import { assembleV1Graph } from "../../src/core/v1/graph/index";
import { parseV1Sources, type SourceFileInput } from "../../src/core/v1/parse/index";
import { verifyV1 } from "../../src/core/v1/verify/index";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

describe("v1 kernel hardening: object-scoped pins, cron/ws doors, refusals, and SSRF public-web", () => {
  // admits: algorithmic: verifies object-scoped unchanged-at-pin vs unmeasured degradation locally and strict fail-closed enforcement in CI
  test("handles cross-repo pins across reachable, unchanged-at-pin, unmeasured, and --strict modes", () => {
    const files: SourceFileInput[] = [
      {
        path: "apps/acme-edge/src/remote.ts",
        service: "acme-edge",
        lang: "ts",
        source: `
          export const remoteClient = defineClient({
            to: "srn:door:ext-billing/charge",
            via: "https",
            pin: "v2-deadbeef",
            in: ["srn:obj:ext-billing/ChargeReq#authorized@1"],
            out: ["srn:obj:ext-billing/ChargeRes#settled@1"],
            envelope: "srn:wire:ext-billing/BillingEnvelope@1",
          });
        `,
      },
    ];
    const ws = parseV1Sources(files);
    const assembled = assembleV1Graph(ws);

    // 1. Degraded with no cache -> warn + unmeasured locally (0 errors), error under --strict
    const localUnmeasured = verifyV1(ws, assembled);
    expect(localUnmeasured.errors).toEqual([]);
    expect(localUnmeasured.warnings.map((w) => w.slug)).toContain("contract-pin-unmeasured");
    expect(localUnmeasured.pinStatuses[0]?.status).toBe("unmeasured");

    const strictUnmeasured = verifyV1(ws, assembled, { strict: true });
    expect(strictUnmeasured.errors.map((e) => e.slug)).toContain("contract-pin-unmeasured");

    // 2. Degraded with matching cached object digests -> unchanged-at-pin locally (0 errors, 0 warns), error under --strict
    const unchangedCache: V1PinCache = {
      entries: [
        {
          door: "srn:door:ext-billing/charge",
          pin: "v2-deadbeef",
          reachable: false,
          objects: {
            "srn:obj:ext-billing/ChargeReq#authorized@1": { sha256: SHA_A, pinned_sha256: SHA_A },
            "srn:obj:ext-billing/ChargeRes#settled@1": { sha256: SHA_B, pinned_sha256: SHA_B },
          },
        },
      ],
    };
    const localUnchanged = verifyV1(ws, assembled, { pinCache: unchangedCache });
    expect(localUnchanged.errors).toEqual([]);
    expect(localUnchanged.warnings).toEqual([]);
    expect(localUnchanged.pinStatuses[0]?.status).toBe("unchanged-at-pin");

    const strictUnchanged = verifyV1(ws, assembled, { pinCache: unchangedCache, strict: true });
    expect(strictUnchanged.errors.map((e) => e.slug)).toContain("contract-pin-unmeasured");

    // 3. Reachable remote pin with mismatched version -> fails G-Contract even locally
    const reachableMismatch: V1PinCache = {
      entries: [
        {
          door: "srn:door:ext-billing/charge",
          pin: "v2-deadbeef",
          reachable: true,
          accepts: ["srn:obj:ext-billing/ChargeReq#authorized@2"],
          returns: ["srn:obj:ext-billing/ChargeRes#settled@1"],
          envelope: "srn:wire:ext-billing/BillingEnvelope@1",
          objects: {},
        },
      ],
    };
    const pinnedRes = verifyV1(ws, assembled, { pinCache: reachableMismatch, strict: true });
    expect(pinnedRes.pinStatuses[0]?.status).toBe("pinned");
    expect(pinnedRes.errors.map((e) => e.slug)).toContain("contract-version-mismatch");
  });

  // admits: integration: verifies defineEnvelope refusals, cron/ws doors, forward cron anchor propagation, and SSRF public-web unanchored path rejection
  test("extracts defineEnvelope refusals, models cron and ws doors, and fails closed on unanchored public-web SSRF", () => {
    const files: SourceFileInput[] = [
      {
        path: "apps/acme-bus/src/index.ts",
        service: "acme-bus",
        lang: "ts",
        source: `
          export const BusEnv = defineEnvelope({
            id: "srn:wire:acme-bus/FrameEnvelope@1",
            refusals: [
              { code: "unauthorized", retryable: false },
              { code: "rate_limited", retryable: true },
            ],
          });

          export const LeaseObj = defineObject({
            id: "srn:obj:acme-bus/WsLease",
            states: { raw: "entry", verified: { kind: "minted", owner: "acme-bus" } },
          });

          export const TickObj = defineObject({
            id: "srn:obj:acme-bus/CronTick",
            states: { platform: "entry" },
          });

          export const SweepObj = defineObject({
            id: "srn:obj:acme-bus/SweepReport",
            states: { done: { kind: "minted", owner: "acme-bus", terminal: true } },
          });

          export const connectDoor = defineDoor({
            door: "connect",
            exposure: "public",
            via: "https",
            accepts: ["srn:obj:acme-bus/WsLease#raw@1"],
            returns: ["srn:obj:acme-bus/WsLease#verified@1"],
            mints: [{ to: "srn:obj:acme-bus/WsLease#verified@1", anchor: { srn: "srn:secret:acme-bus/WS_KEY" } }],
          });

          export const streamDoor = defineDoor({
            door: "stream",
            exposure: "public",
            via: "ws",
            accepts: ["srn:obj:acme-bus/WsLease#verified@1"],
            envelope: BusEnv,
          });

          export const sweepDoor = defineDoor({
            door: "sweep",
            exposure: "cron",
            via: "cron",
            from: "srn:res:cloudflare/cron/nightly-sweep",
            accepts: ["srn:obj:acme-bus/CronTick#platform@1"],
            mints: [{
              to: "srn:obj:acme-bus/SweepReport#done@1",
              anchor: { srn: "srn:res:cloudflare/cron/nightly-sweep", probe: "infra:cron-bound", observed: true },
            }],
          });
        `,
      },
    ];
    const ws = parseV1Sources(files);
    const assembled = assembleV1Graph(ws);
    const verified = verifyV1(ws, assembled);
    expect(verified.errors).toEqual([]);

    const envNode = assembled.graph.nodes.find((n) => n.id === "srn:wire:acme-bus/FrameEnvelope@1");
    expect(envNode?.kind).toBe("wire");
    expect(envNode?.refusals).toEqual([
      { code: "rate_limited", retryable: true },
      { code: "unauthorized", retryable: false },
    ]);

    const cronEdge = assembled.graph.edges.find(
      (e): e is V1CallEdge => e.type === "calls" && e.id === "calls:srn:res:cloudflare/cron/nightly-sweep->srn:door:acme-bus/sweep",
    );
    expect(cronEdge?.via).toBe("cron");
    expect(cronEdge?.trust_anchors).toEqual({
      srn: "srn:res:cloudflare/cron/nightly-sweep",
      probe: "infra:cron-bound",
      observed: true,
    });

    const streamNode = assembled.graph.nodes.find((n) => n.id === "srn:door:acme-bus/stream");
    expect(streamNode?.via).toBe("ws");
    expect(streamNode?.envelope).toBe("srn:wire:acme-bus/FrameEnvelope@1");

    // Unanchored public-web SSRF target must fail closed with trust-unanchored-path
    const ssrfWs = parseV1Sources([
      {
        path: "apps/acme-fetcher/src/fetch.ts",
        service: "acme-fetcher",
        lang: "ts",
        source: `
          export const fetchDoor = defineDoor({
            door: "preview",
            exposure: "public",
            accepts: ["srn:obj:acme-fetcher/Url#raw@1"],
          });
          export const outbound = defineClient({
            to: "srn:res:public-web/http/link-preview",
            via: "https",
            in: ["srn:obj:acme-fetcher/Url#raw@1"],
          });
        `,
      },
    ]);
    expect(verifyV1(ssrfWs, assembleV1Graph(ssrfWs)).findings.map((f) => f.slug)).toContain("trust-unanchored-path");
  });
});
