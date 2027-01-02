/**
 * Parses `cloudflare.config.ts` or `wrangler.{json,jsonc,toml}` text into structured
 * `ServiceWranglerConfig` facts. Strips UTF-8 BOM,
 * JSONC comments, and trailing commas without leaking values in parse errors. Zero I/O:
 * the TOML reader is passed in, because no portable one exists in every runtime.
 */

import { PragmaCliError } from "../../contracts/errors";
import { ConfigUnreadable, OTHER_MODE, readCloudflareConfig } from "./cf-config/index";
import type { ServiceWranglerConfig, WranglerScopeBindings } from "./wrangler-facts";

export function stripJsonc(raw: string): string {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  let out = "";
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (inStr) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") i++;
      if (i < text.length) out += "\n";
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") out += "\n";
        i++;
      }
      i++;
    } else {
      out += ch;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asArr(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => asObj(x) !== null) : [];
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
}

/** A `deleted`, `renamed` or `transferred` entry is a tombstone: the Worker no longer has that class. */
const TOMBSTONES = new Set(["deleted", "renamed", "transferred"]);

function liveDurableExports(exports: unknown): string[] {
  return Object.entries(asObj(exports) ?? {}).flatMap(([name, value]) => {
    const e = asObj(value);
    return e?.type === "durable-object" && !TOMBSTONES.has(str(e.state) ?? "") ? [name] : [];
  });
}

function parseScope(scope: string, raw: Record<string, unknown>): WranglerScopeBindings {
  const services = asArr(raw.services).flatMap((x) => {
    const binding = str(x.binding);
    const service = str(x.service);
    const entrypoint = str(x.entrypoint);
    return binding && service ? [{ binding, service, ...(entrypoint ? { entrypoint } : {}) }] : [];
  });
  const r2_buckets = asArr(raw.r2_buckets).flatMap((x) => {
    const binding = str(x.binding);
    const bucket = str(x.bucket_name) ?? binding;
    return binding && bucket ? [{ binding, bucket_name: bucket }] : [];
  });
  const kv_namespaces = asArr(raw.kv_namespaces).flatMap((x) => {
    const binding = str(x.binding);
    return binding ? [{ binding }] : [];
  });
  const d1_databases = asArr(raw.d1_databases).flatMap((x) => {
    const binding = str(x.binding);
    const db = str(x.database_name) ?? binding;
    return binding && db ? [{ binding, database_name: db }] : [];
  });
  const durable_objects = asArr(asObj(raw.durable_objects)?.bindings).flatMap((x) => {
    const name = str(x.name);
    const className = str(x.class_name);
    const scriptName = str(x.script_name);
    return name && className ? [{ name, class_name: className, ...(scriptName ? { script_name: scriptName } : {}) }] : [];
  });
  const durable_exports = liveDurableExports(raw.exports);
  const durable_migrated = asArr(raw.migrations).flatMap((m) => [
    ...[m.new_classes, m.new_sqlite_classes].flatMap((list) => (Array.isArray(list) ? list.filter((c) => typeof c === "string") : [])),
    ...[...asArr(m.renamed_classes), ...asArr(m.transferred_classes)].flatMap((x) => str(x.to) ?? []),
  ]);
  const queues = asObj(raw.queues);
  const queue_producers = asArr(queues?.producers).flatMap((x) => {
    const binding = str(x.binding);
    const queue = str(x.queue);
    return binding && queue ? [{ binding, queue }] : [];
  });
  const queue_consumers = asArr(queues?.consumers).flatMap((x) => {
    const queue = str(x.queue);
    const dlq = str(x.dead_letter_queue);
    return queue ? [{ queue, ...(dlq ? { dead_letter_queue: dlq } : {}) }] : [];
  });

  const routeList = Array.isArray(raw.routes) ? raw.routes : [];
  const routes = routeList.length + (raw.route !== undefined && raw.route !== null && raw.route !== "" ? 1 : 0);
  const reach = {
    routes,
    ...(raw.routes !== undefined || raw.route !== undefined ? { routes_stated: true } : {}),
    ...(typeof raw.workers_dev === "boolean" ? { workers_dev: raw.workers_dev } : {}),
    ...(typeof raw.preview_urls === "boolean" ? { preview_urls: raw.preview_urls } : {}),
  };

  return {
    scope,
    reach,
    services,
    r2_buckets,
    kv_namespaces,
    d1_databases,
    durable_objects,
    durable_exports,
    durable_migrated,
    ...(raw.durable_exports_unknown === true ? { durable_exports_unknown: true } : {}),
    queue_producers,
    queue_consumers,
  };
}

export type TomlParser = (text: string) => unknown;

export function parseWranglerText(
  service: string,
  relFile: string,
  text: string,
  parseToml?: TomlParser,
): ServiceWranglerConfig {
  let raw: unknown;
  if (relFile.endsWith(".toml") && !parseToml) {
    throw new PragmaCliError({
      slug: "wrangler-invalid",
      what: `cannot read ${relFile}: this runtime supplies no TOML parser`,
      fix: "use cloudflare.config.ts or wrangler.jsonc, or pass a TOML parser",
    });
  }
  try {
    if (relFile.endsWith(".toml")) {
      const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
      raw = parseToml!(cleaned);
    } else {
      raw = JSON.parse(stripJsonc(text));
    }
  } catch {
    throw new PragmaCliError({
      slug: "wrangler-invalid",
      what: `failed to parse wrangler config ${relFile}`,
      fix: "verify JSONC/TOML syntax in the wrangler configuration file",
    });
  }
  return wranglerConfigFromDoc(service, relFile, raw);
}

/** A parsed wrangler document's facts: the top level, then each `env.<name>`. */
export function wranglerConfigFromDoc(service: string, relFile: string, raw: unknown): ServiceWranglerConfig {
  const obj = asObj(raw);
  if (!obj) {
    throw new PragmaCliError({
      slug: "wrangler-invalid",
      what: `wrangler config ${relFile} must be a JSON/TOML object`,
    });
  }
  const envsObj = asObj(obj.env) ?? {};
  const envKeys = Object.keys(envsObj).sort();
  const scopes: WranglerScopeBindings[] = [parseScope("", obj)];
  for (const envName of envKeys) {
    const envBlock = asObj(envsObj[envName]);
    if (envBlock) scopes.push(parseScope(envName, envBlock));
  }
  return { service, file: relFile, envKeys, scopes };
}

/** A `cloudflare.config.ts`'s facts, one scope per mode. The file is read as text, never executed. */
export function parseCloudflareConfigText(service: string, relFile: string, text: string): ServiceWranglerConfig {
  try {
    const modes = readCloudflareConfig(text);
    const scopes = modes.map(({ mode, doc }) => {
      const scope = parseScope(mode, doc);
      return { ...scope, reach: { routes: 0, ...scope.reach, standalone: true } };
    });
    return {
      service,
      file: relFile,
      envKeys: modes.flatMap((m) => (m.synthetic || m.mode === OTHER_MODE || !m.mode ? [] : m.mode)).sort(),
      scopes,
    };
  } catch (err) {
    // A nesting deep enough to exhaust the stack is unreadable too, never a crash.
    if (!(err instanceof ConfigUnreadable) && !(err instanceof RangeError)) throw err;
    throw new PragmaCliError({
      slug: "wrangler-invalid",
      what: `cannot read ${relFile} without running it: ${err instanceof ConfigUnreadable ? err.message : "it nests too deeply"}`,
      fix: `write ${service}'s config value as a static literal`,
    });
  }
}

/** Reads any supported infra config by file name. */
export function parseInfraConfigText(
  service: string,
  relFile: string,
  text: string,
  parseToml?: TomlParser,
): ServiceWranglerConfig {
  return /\.[cm]?ts$/.test(relFile)
    ? parseCloudflareConfigText(service, relFile, text)
    : parseWranglerText(service, relFile, text, parseToml);
}
