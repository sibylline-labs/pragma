/**
 * Reads a `cloudflare.config.ts` as the wrangler document the binding and exposure facts come from:
 * the default mode at the top level, each other mode as a scope of its own, and a reachability-only
 * scope for a mode it does not name. The module is read
 * as text and never executed, so linting a pull request cannot run its code. Pure (zero I/O).
 */

import { ConfigUnreadable, ModeRefused, OTHER_MODE } from "./ast";
import { Evaluator, isRecord, OPAQUE } from "./evaluate";
import { parseConfigModule } from "./parse";

export { ConfigUnreadable, OTHER_MODE } from "./ast";
export const CLOUDFLARE_CONFIG_FILENAME = "cloudflare.config.ts";

const MAX_MODES = 64;

export interface CloudflareMode {
  /** Empty string for the default mode. */
  readonly mode: string;
  /** The mode's Worker in wrangler's shape (`workers_dev`, `routes`, `services`, …). */
  readonly doc: Record<string, unknown>;
}

/** Reads one mode's fields, refusing any it needs whose value is not static. */
class WorkerReader {
  constructor(private readonly ev: Evaluator, private readonly mode: string | undefined) {}

  private refuse(path: string): never {
    const named = this.mode === OTHER_MODE ? "a mode it does not name" : `mode "${this.mode}"`;
    const where = this.mode === undefined ? "the default mode" : named;
    throw new ConfigUnreadable(`${path} is not a static value in ${where}`);
  }

  private record(v: unknown, path: string): Record<string, unknown> {
    return isRecord(v) && !this.ev.isPartial(v) ? v : this.refuse(path);
  }

  private list(v: unknown, path: string): unknown[] {
    if (v === undefined) return [];
    return Array.isArray(v) && !this.ev.isPartial(v) ? v : this.refuse(path);
  }

  private optional<T extends "string" | "boolean">(rec: Record<string, unknown>, key: string, type: T, path: string) {
    const v = Object.hasOwn(rec, key) ? rec[key] : this.ev.isPartial(rec) ? OPAQUE : undefined;
    if (v !== undefined && typeof v !== type) return this.refuse(`${path}.${key}`);
    return v as (T extends "string" ? string : boolean) | undefined;
  }

  private required(rec: Record<string, unknown>, key: string, path: string): string {
    return this.optional(rec, key, "string", path) ?? this.refuse(`${path}.${key}`);
  }

  private worker(): Record<string, unknown> {
    const config = this.ev.config(this.mode);
    if (!isRecord(config)) return this.refuse("the config");
    const value = Object.hasOwn(config, "worker") || !this.ev.isPartial(config) ? config.worker : OPAQUE;
    return this.record(this.ev.resolve(value, this.mode), "worker");
  }

  /** The fields that say how the Worker is reached from outside. */
  reach(worker = this.worker()) {
    const workersDev = this.optional(worker, "workersDev", "boolean", "worker");
    const previewUrls = this.optional(worker, "previewUrls", "boolean", "worker");

    const routes = this.list(worker.domains, "worker.domains").map(() => ({ custom_domain: true }) as object);
    this.triggers(worker).forEach(({ t }) => {
      if (t.type === "fetch") routes.push({});
    });
    return {
      ...(workersDev !== undefined ? { workers_dev: workersDev } : {}),
      ...(previewUrls !== undefined ? { preview_urls: previewUrls } : {}),
      routes,
    };
  }

  private triggers(worker: Record<string, unknown>) {
    return this.list(worker.triggers, "worker.triggers").map((t, i) => {
      const path = `worker.triggers[${i}]`;
      if (!isRecord(t) || typeof t.type !== "string") return this.refuse(path);
      return { t, path };
    });
  }

  read(): Record<string, unknown> {
    const worker = this.worker();
    const consumers: object[] = [];
    this.triggers(worker).forEach(({ t, path }) => {
      if (t.type === "queue") {
        const dlq = this.optional(t, "deadLetterQueue", "string", path);
        consumers.push({ queue: this.required(t, "name", path), ...(dlq ? { dead_letter_queue: dlq } : {}) });
      }
    });
    return {
      ...this.reach(worker),
      ...this.bindings(worker, consumers),
      ...this.exportsOf(worker.exports),
    };
  }

  /** Never refuses: only the Durable Object comparison reads `exports`, and it allows for an unknown one. */
  private exportsOf(v: unknown): Record<string, unknown> {
    if (v === undefined) return {};
    const known = isRecord(v) && !this.ev.isPartial(v) &&
      Object.values(v).every((e) => isRecord(e) && !this.ev.isPartial(e) && typeof e.type === "string");
    return known ? { exports: v } : { durable_exports_unknown: true };
  }

  private bindings(worker: Record<string, unknown>, consumers: object[]): Record<string, unknown> {
    const services: object[] = [];
    const r2_buckets: object[] = [];
    const kv_namespaces: object[] = [];
    const d1_databases: object[] = [];
    const durable: object[] = [];
    const producers: object[] = [];
    const env = worker.env === undefined ? {} : this.record(worker.env, "worker.env");
    for (const [binding, b] of Object.entries(env)) {
      if (b === undefined || b === null || b === false) continue;
      const path = `worker.env.${binding}`;
      if (!isRecord(b) || typeof b.type !== "string") return this.refuse(path);
      const name = () => this.optional(b, "name", "string", path);
      if (b.type === "worker") {
        const entrypoint = this.optional(b, "exportName", "string", path);
        services.push({ binding, service: this.required(b, "worker", path), ...(entrypoint ? { entrypoint } : {}) });
      } else if (b.type === "queue") producers.push({ binding, queue: name() });
      else if (b.type === "r2") r2_buckets.push({ binding, bucket_name: name() });
      else if (b.type === "kv") kv_namespaces.push({ binding });
      else if (b.type === "d1") d1_databases.push({ binding, database_name: name() });
      else if (b.type === "durable-object") {
        const script = this.optional(b, "worker", "string", path);
        // A binding to the Worker's own class: wrangler leaves `script_name` out of it.
        const foreign = script !== undefined && script !== worker.name;
        durable.push({ name: binding, class_name: this.required(b, "exportName", path), ...(foreign ? { script_name: script } : {}) });
      }
    }
    return { services, r2_buckets, kv_namespaces, d1_databases, durable_objects: { bindings: durable }, queues: { producers, consumers } };
  }
}

/**
 * How a mode the config does not name is reached, when that differs from the default. Bindings are
 * left out: a templated name would invent a resource. A config that rejects such a mode has none.
 */
function otherMode(ev: Evaluator): CloudflareMode[] {
  const base = new WorkerReader(ev, undefined).reach();
  ev.probing = true;
  ev.missedMode = false;
  try {
    const doc = new WorkerReader(ev, OTHER_MODE).reach();
    return JSON.stringify(doc) === JSON.stringify(base) ? [] : [{ mode: OTHER_MODE, doc }];
  } catch (err) {
    if (err instanceof ModeRefused || (err instanceof ConfigUnreadable && ev.missedMode)) return [];
    throw err;
  } finally {
    ev.probing = false;
  }
}

/** Every mode of a `cloudflare.config.ts`. Throws `ConfigUnreadable` when a needed field is not static. */
export function readCloudflareConfig(source: string): CloudflareMode[] {
  const ev = new Evaluator(parseConfigModule(source));
  const base = new WorkerReader(ev, undefined).read();
  const out: CloudflareMode[] = [{ mode: "", doc: base }];
  const other = otherMode(ev);
  // `literals` grows as modes are read. One that reads like the default mode is not a mode of its own.
  for (const mode of ev.literals) {
    if (mode === "") continue;
    if (ev.literals.size > MAX_MODES) throw new ConfigUnreadable(`the config names more than ${MAX_MODES} modes`);
    const doc = new WorkerReader(ev, mode).read();
    if (JSON.stringify(doc) !== JSON.stringify(base)) out.push({ mode, doc });
  }
  return [...out, ...other];
}
