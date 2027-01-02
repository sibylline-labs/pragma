/**
 * Reads a `cloudflare.config.ts` as the wrangler document the binding and exposure facts come from:
 * the default mode at the top level, each other mode as a scope of its own, and a reachability-only
 * scope for a mode it does not name. The module is read
 * as text and never executed, so linting a pull request cannot run its code. Pure (zero I/O).
 */

import { ConfigUnreadable, ModeRefused, OTHER_MODE } from "./ast";
import { Evaluator, isRecord, MISSING_MODE, OPAQUE } from "./evaluate";
import { parseConfigModule } from "./parse";

export { ConfigUnreadable, OTHER_MODE } from "./ast";
export const CLOUDFLARE_CONFIG_FILENAME = "cloudflare.config.ts";

const MAX_MODES = 64;

export interface CloudflareMode {
  /** Empty string for the default mode. */
  readonly mode: string;
  /** True for synthetic modes (`(other)`, preview probes) that must not enter `envKeys`. */
  readonly synthetic?: boolean;
  /** The mode's Worker in wrangler's shape (`workers_dev`, `routes`, `services`, …). */
  readonly doc: Record<string, unknown>;
}

/** Reads one mode's fields, refusing any it needs whose value is not static. */
class WorkerReader {
  constructor(
    private readonly ev: Evaluator,
    private readonly mode: string | undefined,
    private readonly isPreview = false,
  ) {}

  private refuse(path: string): never {
    const named = this.mode === OTHER_MODE ? "a mode it does not name" : `mode "${this.mode}"`;
    const where = this.mode === undefined ? "the default mode" : named;
    throw new ConfigUnreadable(`${path} is not a static value in ${this.isPreview ? `${where} (preview)` : where}`);
  }

  private missingMode(path: string): never {
    throw new ModeRefused(`${path} has no entry for a mode the config does not name`);
  }

  private templated(s: string | undefined): boolean {
    return this.mode === OTHER_MODE && s !== undefined && s.includes(OTHER_MODE);
  }

  private record(v: unknown, path: string): Record<string, unknown> {
    if (v === MISSING_MODE) return this.missingMode(path);
    return isRecord(v) && !this.ev.isPartial(v) ? v : this.refuse(path);
  }

  private list(v: unknown, path: string): unknown[] {
    if (v === undefined || v === MISSING_MODE) return [];
    return Array.isArray(v) && !this.ev.isPartial(v) ? v : this.refuse(path);
  }

  private optional<T extends "string" | "boolean">(rec: Record<string, unknown>, key: string, type: T, path: string) {
    const raw = Object.hasOwn(rec, key) ? rec[key] : this.ev.isPartial(rec) ? OPAQUE : undefined;
    const v = raw === MISSING_MODE ? undefined : raw;
    if (v !== undefined && typeof v !== type) return this.refuse(`${path}.${key}`);
    return v as (T extends "string" ? string : boolean) | undefined;
  }

  private required(rec: Record<string, unknown>, key: string, path: string): string {
    if (Object.hasOwn(rec, key) && rec[key] === MISSING_MODE) return this.missingMode(`${path}.${key}`);
    return this.optional(rec, key, "string", path) ?? this.refuse(`${path}.${key}`);
  }

  private worker(): Record<string, unknown> {
    const config = this.ev.config(this.mode, this.isPreview);
    if (config === MISSING_MODE) return this.missingMode("the config");
    if (!isRecord(config)) return this.refuse("the config");
    const value = Object.hasOwn(config, "worker") || !this.ev.isPartial(config) ? config.worker : OPAQUE;
    return this.record(this.ev.resolve(value, this.mode, this.isPreview), "worker");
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
      if (t === MISSING_MODE) return this.missingMode(path);
      if (!isRecord(t) || typeof t.type !== "string") return this.refuse(path);
      return { t, path };
    });
  }

  read(): Record<string, unknown> {
    const worker = this.worker();
    const consumers: object[] = [];
    this.triggers(worker).forEach(({ t, path }) => {
      if (t.type === "queue") {
        const queue = this.required(t, "name", path);
        const dlq = this.optional(t, "deadLetterQueue", "string", path);
        if (this.templated(queue)) return;
        consumers.push({ queue, ...(dlq && !this.templated(dlq) ? { dead_letter_queue: dlq } : {}) });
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
    if (v === undefined || v === MISSING_MODE) return {};
    if (!isRecord(v) || this.ev.isPartial(v)) return { durable_exports_unknown: true };
    const entries = Object.entries(v).filter(([k]) => !this.templated(k));
    const known = entries.every(([, e]) => isRecord(e) && !this.ev.isPartial(e) && typeof e.type === "string");
    return known ? { exports: Object.fromEntries(entries) } : { durable_exports_unknown: true };
  }

  private bindings(worker: Record<string, unknown>, consumers: object[]): Record<string, unknown> {
    const services: object[] = [];
    const r2_buckets: object[] = [];
    const kv_namespaces: object[] = [];
    const d1_databases: object[] = [];
    const durable: object[] = [];
    const producers: object[] = [];
    const env = worker.env === undefined || worker.env === MISSING_MODE ? {} : this.record(worker.env, "worker.env");
    for (const [binding, b] of Object.entries(env)) {
      if (b === undefined || b === null || b === false || b === MISSING_MODE || this.templated(binding)) continue;
      const path = `worker.env.${binding}`;
      if (!isRecord(b) || typeof b.type !== "string") return this.refuse(path);
      const name = () => this.optional(b, "name", "string", path);
      if (b.type === "worker") {
        const service = this.required(b, "worker", path);
        const entrypoint = this.optional(b, "exportName", "string", path);
        if (!this.templated(service) && !this.templated(entrypoint)) {
          services.push({ binding, service, ...(entrypoint ? { entrypoint } : {}) });
        }
      } else if (b.type === "queue") {
        const queue = name();
        if (!this.templated(queue)) producers.push({ binding, queue });
      } else if (b.type === "r2") {
        const bucket = name();
        if (!this.templated(bucket)) r2_buckets.push({ binding, bucket_name: bucket });
      } else if (b.type === "kv") kv_namespaces.push({ binding });
      else if (b.type === "d1") {
        const db = name();
        if (!this.templated(db)) d1_databases.push({ binding, database_name: db });
      } else if (b.type === "durable-object") {
        const script = this.optional(b, "worker", "string", path);
        const className = this.required(b, "exportName", path);
        // A binding to the Worker's own class: wrangler leaves `script_name` out of it.
        const foreign = script !== undefined && script !== worker.name;
        if (!this.templated(className) && !(foreign && this.templated(script))) {
          durable.push({ name: binding, class_name: className, ...(foreign ? { script_name: script } : {}) });
        }
      }
    }
    return { services, r2_buckets, kv_namespaces, d1_databases, durable_objects: { bindings: durable }, queues: { producers, consumers } };
  }
}

function probePreview(
  ev: Evaluator,
  mode: string | undefined,
  seen: ReadonlySet<string>,
): CloudflareMode[] {
  const prev = ev.probing;
  ev.probing = mode === OTHER_MODE;
  try {
    const doc = new WorkerReader(ev, mode, true).read();
    if (seen.has(JSON.stringify(doc))) return [];
    return [{ mode: mode === undefined ? "preview" : `${mode} (preview)`, synthetic: true, doc }];
  } catch (err) {
    if (err instanceof ModeRefused) return [];
    throw err;
  } finally {
    ev.probing = prev;
  }
}

/**
 * What a mode the config does not name produces, when it differs from the default. Templated binding
 * names containing `OTHER_MODE` are skipped so they do not invent resources; non-static values fail
 * with `ConfigUnreadable`. A config that rejects unnamed modes (or has no table entry) has none.
 */
function otherMode(ev: Evaluator, baseJson: string, defaultPreviewJson: string | undefined): CloudflareMode[] {
  ev.probing = true;
  try {
    const doc = new WorkerReader(ev, OTHER_MODE).read();
    const json = JSON.stringify(doc);
    const out: CloudflareMode[] = json === baseJson ? [] : [{ mode: OTHER_MODE, synthetic: true, doc }];
    const seen = new Set([baseJson, json, ...(defaultPreviewJson ? [defaultPreviewJson] : [])]);
    return [...out, ...probePreview(ev, OTHER_MODE, seen)];
  } catch (err) {
    if (err instanceof ModeRefused) return [];
    throw err;
  } finally {
    ev.probing = false;
  }
}

/** Every mode of a `cloudflare.config.ts`. Throws `ConfigUnreadable` when a needed field is not static. */
export function readCloudflareConfig(source: string): CloudflareMode[] {
  const ev = new Evaluator(parseConfigModule(source));
  const base = new WorkerReader(ev, undefined).read();
  const baseJson = JSON.stringify(base);
  const defaultPreview = probePreview(ev, undefined, new Set([baseJson]));
  const defaultPreviewJson = defaultPreview[0] ? JSON.stringify(defaultPreview[0].doc) : undefined;
  const out: CloudflareMode[] = [{ mode: "", doc: base }, ...defaultPreview];
  const other = otherMode(ev, baseJson, defaultPreviewJson);
  // `literals` grows as modes are read. One that reads like the default mode is not a mode of its own.
  for (const mode of ev.literals) {
    if (mode === "") continue;
    if (ev.literals.size > MAX_MODES) throw new ConfigUnreadable(`the config names more than ${MAX_MODES} modes`);
    const doc = new WorkerReader(ev, mode).read();
    const json = JSON.stringify(doc);
    if (json !== baseJson) out.push({ mode, doc });
    const seen = new Set([baseJson, json, ...(defaultPreviewJson ? [defaultPreviewJson] : [])]);
    out.push(...probePreview(ev, mode, seen));
  }
  return [...out, ...other];
}
