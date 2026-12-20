import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lintEstate } from "../src/core/lint/checks";
import { liftAllPragmas } from "../src/core/pragma/index";
import { createFileSource, scanPragmas } from "../src/io/ast-grep";
import { loadManifests } from "../src/io/manifest";
import { loadWranglerConfigs } from "../src/io/wrangler";

const scratchBase = join(import.meta.dir, "../data/scratch");
mkdirSync(scratchBase, { recursive: true });
const tempRoots: string[] = [];

function makeTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(scratchBase, "pragma-lift-"));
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

describe("pragma lifting across TS, TSX, and Python", () => {
  // admits: boundary-io: exercises real ast-grep binary over .ts/.tsx/.py files verifying canonical @pragma:* and back-compat eris:* without cross-pool false unlifted errors
  test("lifts @pragma:calls, @pragma:seam, and back-compat eris:seam across TS, TSX, and Python", () => {
    const dir = makeTempRepo({
      "services/api/handler.ts": `
/**
 * @pragma:calls
 *   calls: srn:service:billing
 *   via: https
 *   gated_by: srn:flag:api/billing_v2
 * @pragma:uses
 *   uses: srn:flag:api/billing_v2
 */
export function chargeCustomer() {}

/**
 * eris:seam
 *   calls: srn:service:ledger
 *   via: grpc
 *   contract: srn:contract:ledger/post
 */
export const recordEntry = () => {};
`,
      "services/web/Checkout.tsx": `
/**
 * @pragma:calls
 *   calls: srn:service:api
 *   via: https
 */
export function Checkout() {
  return <button>Pay</button>;
}
`,
      "services/worker/jobs.py": `
class BillingWorker:
    def charge(self):
        """
        @pragma:calls
          calls: srn:service:billing
          via: https
        """
        return True

def legacy_sync():
    """
    eris:seam
      calls: srn:service:ledger
      via: queue
    """
    return True
`,
    });

    const matches = scanPragmas({ cwd: dir, paths: ["services"] });
    const lifted = liftAllPragmas(matches, { source: createFileSource(dir) });

    expect(lifted.seam_errors).toEqual([]);
    expect(lifted.uses_errors).toEqual([]);
    expect(lifted.seams.map((s) => `${s.file}:${s.symbol}->${s.calls}`)).toEqual([
      "services/api/handler.ts:chargeCustomer->srn:service:billing",
      "services/api/handler.ts:recordEntry->srn:service:ledger",
      "services/web/Checkout.tsx:Checkout->srn:service:api",
      "services/worker/jobs.py:BillingWorker.charge->srn:service:billing",
      "services/worker/jobs.py:legacy_sync->srn:service:ledger",
    ]);
    expect(lifted.uses.map((u) => `${u.symbol}:${u.uses.join(",")}`)).toEqual([
      "chargeCustomer:srn:flag:api/billing_v2",
    ]);
  });

  // admits: boundary-io: pins tree-sitter-python hoisted comment rules, source-file # comment reassembly, validation_alias, and computed-alias rejection
  test("lifts @pragma:key and eris:key including hoisted docstring-less Python settings class and rejects computed aliases", () => {
    const dir = makeTempRepo({
      "services/py/settings.py": `
class AppSettings(BaseSettings):
    # @pragma:key
    #   type: secret
    #   owner: payments
    #   srn: srn:resource:stripe/service/stripe
    stripe_key: str = Field(alias="STRIPE_SECRET_KEY")

    # eris:key
    #   type: plain
    #   owner: payments
    db_url: str = Field(validation_alias="DATABASE_URL")

    # @pragma:key
    #   type: plain
    #   owner: payments
    bad_key: str = Field(alias=f"PREFIX_{ENV}")
`,
      "services/ts/env.ts": `
export interface WorkerEnv {
  /**
   * @pragma:key
   *   type: secret
   *   owner: billing
   *   srn: srn:resource:stripe/service/stripe
   */
  STRIPE_KEY: string;
  UNTRACKED_MODE: "prod" | "staging";
  BRANDED_SECRET: string & { __brand: "secret" };
  JOBS: Queue<string>;
  CACHE: KVNamespace;
}
`,
    });

    const matches = scanPragmas({ cwd: dir, paths: ["services"] });
    const lifted = liftAllPragmas(matches, { source: createFileSource(dir) });

    expect(lifted.keys.map((k) => `${k.key}:${k.type}:${k.symbol}`)).toEqual([
      "STRIPE_SECRET_KEY:secret:AppSettings.stripe_key",
      "DATABASE_URL:plain:AppSettings.db_url",
      "STRIPE_KEY:secret:WorkerEnv.STRIPE_KEY",
    ]);
    expect(lifted.key_errors.map((e) => e.slug)).toEqual(["key-alias-computed"]);
    expect(lifted.key_sites.map((s) => s.key)).toEqual([
      "STRIPE_SECRET_KEY",
      "DATABASE_URL",
      "STRIPE_KEY",
      "UNTRACKED_MODE",
      "BRANDED_SECRET",
    ]);
  });

  // admits: algorithmic: verifies block extraction, duplicate-key scan, line-comment refusal, single-star /* rejection, and same-family alias duplicate detection
  test("reconciles unlifted markers, // line comments, single-star /*, duplicate YAML keys, and same-family alias duplicates", () => {
    const dir = makeTempRepo({
      "services/api/bad.ts": `
// @pragma:calls
//   calls: srn:service:a
export function viaLineComment() {}

/* @pragma:calls
 *   calls: srn:service:hidden
 */
export function viaSingleStar() {}

/**
 * @pragma:calls
 *   calls: srn:service:a
 * eris:seam
 *   calls: srn:service:b
 */
export function duplicateAliasInOneBlock() {}

/**
 * @pragma:calls
 *   calls: srn:service:a
 *   calls: srn:service:b
 */
export function duplicateKey() {}

export const note = "@pragma:calls parked in string";
`,
    });

    const matches = scanPragmas({ cwd: dir, paths: ["services"] });
    const lifted = liftAllPragmas(matches, { source: createFileSource(dir) });

    expect(lifted.seams).toEqual([]);
    expect(lifted.seam_errors.map((e) => e.slug).sort()).toEqual([
      "seam-duplicate-key",
      "seam-duplicate-marker",
      "seam-line-comment",
      "seam-marker-unlifted",
    ]);
  });

  // admits: boundary-io: marker rules count a marker only as the start of a comment line, through the real ast-grep pack; prose, backticks and strings are not markers
  test("ignores markers named mid-sentence, in backticks or in strings, and still reports a misplaced one", () => {
    const dir = makeTempRepo({
      "services/api/prose.ts": `
/**
 * The \`@pragma:acts\` / eris:acts family, and @pragma:calls mid-sentence.
 */
export const a = "no @pragma:calls marker line found";
export const b = \`@pragma:calls\`;

// misplaced:
// @pragma:calls
//   calls: srn:service:a
const unattached = 1;
`,
      "services/api/prose.py": `# the @pragma:calls marker, named in prose\nx = "@pragma:calls"\n`,
    });
    const lifted = liftAllPragmas(scanPragmas({ cwd: dir, paths: ["services"] }), { source: createFileSource(dir) });
    expect(lifted.seam_errors.map((e) => `${e.file}:${e.slug}`)).toEqual(["services/api/prose.ts:seam-line-comment"]);
  });

  // admits: algorithmic: verifies queue transport discrimination, @pragma:queue consumer/DLQ lifting, @pragma:acts resolution, and wrangler queue cross-checks
  test("lifts @pragma:queue, @pragma:emits, @pragma:acts and runs estate wrangler queue cross-checks", () => {
    const dir = makeTempRepo({
      "pragma.yaml": `
service: acme
kind: root
`,
      "services/orders/pragma.yaml": `
service: orders
discover:
  paths: [src]
  events: events.ts
  objects:
    - name: Order
      fail_floor: closed
`,
      "services/orders/wrangler.jsonc": `
{
  // Orders worker queue bindings
  "workers_dev": false,
  "queues": {
    "producers": [
      { "binding": "JOBS", "queue": "orders-jobs-prod" },
      { "binding": "EXTRA", "queue": "undeclared-queue-prod" }
    ],
    "consumers": [
      { "queue": "orders-jobs-prod", "dead_letter_queue": "orders-dlq-prod" }
    ]
  },
  "env": {
    "prod": {}
  }
}
`,
      "services/orders/src/index.ts": `
/**
 * @pragma:emits
 *   queue: orders-jobs
 *   emits:
 *     - order.created@1
 */
export function enqueueOrder() {}

/**
 * @pragma:emits
 *   emits:
 *     - orders.order.created
 */
export function saveOrder() {}

/**
 * @pragma:queue
 *   queue: orders-jobs
 *   role: consumer
 *   dead_letter_queue: orders-dlq
 */
export function handleQueue() {}

/**
 * @pragma:acts
 *   object: Order
 *   fail: open
 *   because: legacy fallback during rollout
 */
export function approveOrder() {}
`,
    });

    const manifests = loadManifests(dir);
    const wranglers = loadWranglerConfigs(dir, manifests);
    const matches = scanPragmas({ cwd: dir, paths: ["services/orders/src"] });
    const lifted = liftAllPragmas(matches, {
      source: createFileSource(dir),
      eventOwner: "orders",
      objects: [{ owner: "orders", name: "Order" }],
    });

    expect(lifted.emits).toHaveLength(2);
    expect(lifted.queues).toHaveLength(1);
    expect(lifted.acts).toHaveLength(1);
    expect(lifted.acts[0]!.object).toBe("srn:contract:orders/object/Order");

    const findings = lintEstate({ manifests, lifted, wranglers });
    expect(findings.map((f) => f.slug)).toEqual(["queue-producer-undeclared"]);
  });

  // admits: boundary-io: verifies manifest-ambiguous fail-closed refusal when pragma.yaml and eris.yaml coexist
  test("fails closed when both pragma.yaml and eris.yaml exist in the same directory", () => {
    const dir = makeTempRepo({
      "services/api/pragma.yaml": "service: api\n",
      "services/api/eris.yaml": "service: api\n",
    });

    expect(() => loadManifests(dir)).toThrow(/both pragma\.yaml and eris\.yaml/);
  });
});
