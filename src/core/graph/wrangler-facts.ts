/**
 * Pure wrangler binding normalization and logical-name matching for queues,
 * storage bindings (object storage, KV, SQL databases, Durable Objects), and
 * service bindings.
 */

import { queueSrn } from "../../contracts/srn";

export interface WranglerQueueProducer {
  readonly binding: string;
  readonly queue: string;
}

export interface WranglerQueueConsumer {
  readonly queue: string;
  readonly dead_letter_queue?: string;
}

/** What a scope says about public reachability. Absent booleans were not stated. */
export interface WranglerReach {
  /** Count of `routes` entries plus a `route`, custom domains included. */
  readonly routes: number;
  readonly workers_dev?: boolean;
  readonly preview_urls?: boolean;
  /** A `cloudflare.config.ts` mode states its whole config, so it inherits nothing from the default one. */
  readonly standalone?: boolean;
}

export interface WranglerScopeBindings {
  /** Empty string for top-level, else the env name under `env.<e>`. */
  readonly scope: string;
  /** Absent on configs built before exposure was read; treated as the top-level defaults. */
  readonly reach?: WranglerReach;
  readonly services: readonly { binding: string; service: string }[];
  readonly r2_buckets: readonly { binding: string; bucket_name: string }[];
  readonly kv_namespaces: readonly { binding: string }[];
  readonly d1_databases: readonly { binding: string; database_name: string }[];
  readonly durable_objects: readonly { name: string; class_name: string; script_name?: string }[];
  readonly queue_producers: readonly WranglerQueueProducer[];
  readonly queue_consumers: readonly WranglerQueueConsumer[];
}

export interface ServiceWranglerConfig {
  readonly service: string;
  readonly file: string;
  readonly envKeys: readonly string[];
  readonly scopes: readonly WranglerScopeBindings[];
}

/** Strip a trailing `-<env>` suffix ONLY when `<env>` is an env key declared on that config. */
export function logicalWranglerName(raw: string, envKeys: readonly string[]): string {
  const sorted = [...envKeys].sort((a, b) => b.length - a.length);
  for (const env of sorted) {
    const suffix = `-${env}`;
    if (raw.endsWith(suffix) && raw.length > suffix.length) {
      return raw.slice(0, -suffix.length);
    }
  }
  return raw;
}

export interface QueueBindingSummary {
  readonly producers: ReadonlySet<string>;
  readonly consumers: ReadonlySet<string>;
  readonly dlqs: ReadonlySet<string>;
}

/** Extract logical Cloudflare Queue SRNs bound as producers, consumers, and DLQs. */
export function summarizeQueueBindings(cfg: ServiceWranglerConfig): QueueBindingSummary {
  const producers = new Set<string>();
  const consumers = new Set<string>();
  const dlqs = new Set<string>();
  for (const s of cfg.scopes) {
    for (const p of s.queue_producers) {
      producers.add(queueSrn(logicalWranglerName(p.queue, cfg.envKeys)));
    }
    for (const c of s.queue_consumers) {
      consumers.add(queueSrn(logicalWranglerName(c.queue, cfg.envKeys)));
      if (c.dead_letter_queue) {
        dlqs.add(queueSrn(logicalWranglerName(c.dead_letter_queue, cfg.envKeys)));
      }
    }
  }
  return { producers, consumers, dlqs };
}

/** A Worker's reachability: `public` from the internet, or `binding` (other Workers only). */
export type WranglerExposure = "public" | "binding";

export interface ServiceExposure {
  readonly exposure: WranglerExposure;
  /** The wrangler config the exposure was read from. */
  readonly file: string;
  /** Why, for a finding's message: the first scope and key that made it public. */
  readonly because: string;
}

/**
 * Derive a Worker's exposure from its config. A scope is public when it has a route or custom
 * domain, `workers_dev: true`, `preview_urls: true`, or no `workers_dev` and no route (wrangler
 * then deploys to its account subdomain). An env scope inherits the top-level keys it does not set; a
 * `cloudflare.config.ts` mode does not. The Worker is public when any scope is.
 */
export function serviceExposure(cfg: ServiceWranglerConfig): ServiceExposure {
  const shared: WranglerReach = cfg.scopes.find((s) => s.scope === "")?.reach ?? { routes: 0 };
  for (const s of cfg.scopes) {
    const own: WranglerReach = s.reach ?? { routes: 0 };
    const top: WranglerReach = own.standalone ? { routes: 0 } : shared;
    const routes = s.scope === "" || own.routes > 0 ? own.routes : top.routes;
    const workersDev = own.workers_dev ?? top.workers_dev ?? routes === 0;
    const previews = own.preview_urls ?? top.preview_urls ?? workersDev;
    const where = s.scope === "" ? cfg.file : `${cfg.file} ${own.standalone ? "mode " : "env."}${s.scope}`;
    if (routes > 0) return { exposure: "public", file: cfg.file, because: `${where} declares ${routes} route(s)` };
    if (workersDev) {
      const stated = own.workers_dev !== undefined || top.workers_dev !== undefined;
      return { exposure: "public", file: cfg.file, because: stated ? `${where} sets workers_dev: true` : `${where} has no route and no workers_dev, so it deploys to its account subdomain` };
    }
    if (previews) return { exposure: "public", file: cfg.file, because: `${where} sets preview_urls: true` };
  }
  return { exposure: "binding", file: cfg.file, because: `${cfg.file} has no route, workers_dev: false and no preview URLs` };
}
