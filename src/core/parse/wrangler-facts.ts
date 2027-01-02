/**
 * Pure wrangler binding normalization and logical-name matching for queues,
 * storage bindings (object storage, KV, SQL databases, Durable Objects), and
 * service bindings.
 */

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
  /** The scope states `routes` or `route`, so an env does not inherit them, even when empty. */
  readonly routes_stated?: boolean;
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
  readonly services: readonly { binding: string; service: string; entrypoint?: string }[];
  readonly r2_buckets: readonly { binding: string; bucket_name: string }[];
  readonly kv_namespaces: readonly { binding: string }[];
  readonly d1_databases: readonly { binding: string; database_name: string }[];
  readonly durable_objects: readonly { name: string; class_name: string; script_name?: string }[];
  /** Classes the config exports as Durable Objects, bound or not. */
  readonly durable_exports?: readonly string[];
  /** Classes a wrangler migration creates. They may be reached with no binding. */
  readonly durable_migrated?: readonly string[];
  /** The config builds `exports` at run time, so what it exports is unknown. */
  readonly durable_exports_unknown?: boolean;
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

/** A Worker's reachability: `public` from the internet, or `binding` (other Workers only). */
export type WranglerExposure = "public" | "binding";

/** A config flag as a scope ends up with it, after inheritance. */
export type StatedFlag = "true" | "false" | "omitted";

export interface ScopeIngress {
  /** The config file, plus `env.<name>` or `mode <name>` off the top level. */
  readonly where: string;
  readonly routes: number;
  readonly workersDev: StatedFlag;
  readonly previewUrls: StatedFlag;
}

export interface ServiceExposure {
  readonly exposure: WranglerExposure;
  /** The wrangler config the exposure was read from. */
  readonly file: string;
  /** Why, for a finding's message: the first scope and key that made it public. */
  readonly because: string;
  /** Every scope's reachability facets, whether or not it made the Worker public. */
  readonly ingress: readonly ScopeIngress[];
}

const stated = (flag: boolean | undefined): StatedFlag => (flag === undefined ? "omitted" : flag ? "true" : "false");

function scopeIngress(cfg: ServiceWranglerConfig): ScopeIngress[] {
  const shared: WranglerReach = cfg.scopes.find((s) => s.scope === "")?.reach ?? { routes: 0 };
  return cfg.scopes.map((s) => {
    const own: WranglerReach = s.reach ?? { routes: 0 };
    const top: WranglerReach = own.standalone ? { routes: 0 } : shared;
    return {
      where: s.scope === "" ? cfg.file : `${cfg.file} ${own.standalone ? "mode " : "env."}${s.scope}`,
      routes: s.scope === "" || own.routes_stated ? own.routes : top.routes,
      workersDev: stated(own.workers_dev ?? top.workers_dev),
      previewUrls: stated(own.preview_urls ?? top.preview_urls),
    };
  });
}

/**
 * Derive a Worker's exposure from its config. A scope is public when it has a route or custom
 * domain, `workers_dev: true`, `preview_urls: true`, or no `workers_dev` and no route (wrangler
 * then deploys to its account subdomain). An env scope inherits the top-level keys it does not set; a
 * `cloudflare.config.ts` mode does not. The Worker is public when any scope is.
 */
export function serviceExposure(cfg: ServiceWranglerConfig): ServiceExposure {
  const ingress = scopeIngress(cfg);
  const open = (because: string): ServiceExposure => ({ exposure: "public", file: cfg.file, because, ingress });
  for (const { where, routes, workersDev, previewUrls } of ingress) {
    if (routes > 0) return open(`${where} declares ${routes} route(s)`);
    if (workersDev === "true") return open(`${where} sets workers_dev: true`);
    if (workersDev === "omitted") return open(`${where} has no route and no workers_dev, so it deploys to its account subdomain`);
    if (previewUrls === "true") return open(`${where} sets preview_urls: true`);
  }
  return { exposure: "binding", file: cfg.file, because: `${cfg.file} has no route, workers_dev: false and no preview URLs`, ingress };
}
