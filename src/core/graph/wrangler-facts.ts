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

export interface WranglerScopeBindings {
  /** Empty string for top-level, else the env name under `env.<e>`. */
  readonly scope: string;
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
