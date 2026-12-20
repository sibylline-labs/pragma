/**
 * Reads the `cloudflare.config.ts` or `wrangler.{json,jsonc,toml}` configuration of each
 * service manifest into structured `ServiceWranglerConfig` facts. Strips UTF-8 BOM,
 * JSONC comments, and trailing commas without leaking values in parse errors.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PragmaCliError } from "../contracts/errors";
import type { LoadedManifest } from "../contracts/manifest-schema";
import { CLOUDFLARE_CONFIG_FILENAME, ConfigUnreadable, readCloudflareConfig } from "../core/graph/cf-config/index";
import { canonPath } from "../core/graph/read-scope";
import type { ServiceWranglerConfig, WranglerScopeBindings } from "../core/graph/wrangler-facts";

/** In order: a `cloudflare.config.ts` is the live config when a migrated wrangler file sits beside it. */
const CONFIG_FILENAMES = [CLOUDFLARE_CONFIG_FILENAME, "wrangler.json", "wrangler.jsonc", "wrangler.toml"] as const;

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

function parseScope(scope: string, raw: Record<string, unknown>): WranglerScopeBindings {
  const services = asArr(raw.services).flatMap((x) => {
    const binding = str(x.binding);
    const service = str(x.service);
    return binding && service ? [{ binding, service }] : [];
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
    queue_producers,
    queue_consumers,
  };
}

export function parseWranglerText(
  service: string,
  relFile: string,
  text: string,
): ServiceWranglerConfig {
  let raw: unknown;
  try {
    if (relFile.endsWith(".toml")) {
      const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
      raw = Bun.TOML.parse(cleaned);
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
    return { service, file: relFile, envKeys: modes.flatMap((m) => m.mode || []).sort(), scopes };
  } catch (err) {
    // A nesting deep enough to exhaust the stack is unreadable too, never a crash.
    if (!(err instanceof ConfigUnreadable) && !(err instanceof RangeError)) throw err;
    throw new PragmaCliError({
      slug: "wrangler-invalid",
      what: `cannot read ${relFile} without running it: ${err instanceof ConfigUnreadable ? err.message : "it nests too deeply"}`,
      fix: `write the value as a literal, or pass ${service}'s evaluated config with --wrangler-json`,
    });
  }
}

/** A `--wrangler-json` file: each service's evaluated wrangler config, read instead of its file. */
export function readWranglerOverrides(absFile: string, label: string): ReadonlyMap<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(absFile, "utf8"));
  } catch {
    raw = null;
  }
  const byService = asObj(raw);
  if (!byService) {
    throw new PragmaCliError({
      slug: "wrangler-invalid",
      what: `--wrangler-json ${label} is not a readable JSON object`,
      fix: 'pass { "<service>": { <wrangler config> } }, keyed by manifest service name',
    });
  }
  return new Map(Object.entries(byService));
}

function findWranglerFile(absRoot: string, manifest: LoadedManifest): string | null {
  const dirAbs = resolve(absRoot, manifest.dir || ".");
  for (const envCfg of Object.values(manifest.manifest.envs ?? {})) {
    if (envCfg.wrangler_config) {
      const candidate = resolve(dirAbs, envCfg.wrangler_config);
      if (existsSync(candidate)) {
        return canonPath(join(manifest.dir, envCfg.wrangler_config));
      }
    }
  }
  for (const name of CONFIG_FILENAMES) {
    const candidate = join(dirAbs, name);
    if (existsSync(candidate)) {
      return canonPath(manifest.dir ? `${manifest.dir}/${name}` : name);
    }
  }
  return null;
}

export function loadWranglerConfigs(
  rootDir: string,
  manifests: readonly LoadedManifest[],
  overrides: ReadonlyMap<string, unknown> = new Map(),
): ServiceWranglerConfig[] {
  const absRoot = resolve(rootDir);
  const unknown = [...overrides.keys()].filter((s) => !manifests.some((m) => !m.isRoot && m.manifest.service === s));
  if (unknown.length > 0) {
    throw new PragmaCliError({
      slug: "wrangler-invalid",
      what: `--wrangler-json names no service of this estate: ${unknown.join(", ")}`,
      fix: "key each config by the `service:` of a service manifest",
    });
  }
  const out: ServiceWranglerConfig[] = [];
  for (const m of manifests) {
    if (m.isRoot) continue;
    const { service } = m.manifest;
    const rel = findWranglerFile(absRoot, m);
    if (overrides.has(service)) {
      out.push(wranglerConfigFromDoc(service, rel ?? m.file, overrides.get(service)));
      continue;
    }
    if (!rel) continue;
    const text = readFileSync(resolve(absRoot, rel), "utf8");
    out.push(/\.[cm]?ts$/.test(rel) ? parseCloudflareConfigText(service, rel, text) : parseWranglerText(service, rel, text));
  }
  return out;
}
