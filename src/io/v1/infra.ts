/**
 * Bounded infrastructure config I/O adapters for pragma 1.0.0-alpha1.
 * Bridges `cloudflare.config.ts` and `wrangler.{json,jsonc,toml}` readers
 * into pure `ServiceInfraFacts`.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildServiceInfraFacts, type ServiceInfraFacts } from "../../core/v1/parse/infra";
import { parseCloudflareConfigText, parseWranglerText } from "../wrangler";

const INFRA_CONFIG_FILES = ["cloudflare.config.ts", "wrangler.json", "wrangler.jsonc", "wrangler.toml"] as const;

/** Parse a `cloudflare.config.ts` or `wrangler.*` text string into pure `ServiceInfraFacts`. */
export function parseV1InfraConfigText(service: string, relFile: string, text: string): ServiceInfraFacts {
  const cfg = /\.[cm]?ts$/.test(relFile)
    ? parseCloudflareConfigText(service, relFile, text)
    : parseWranglerText(service, relFile, text);
  return buildServiceInfraFacts(cfg);
}

/** Discover and parse `cloudflare.config.ts` / `wrangler.*` for a service directory on disk. */
export function loadV1ServiceInfraFromDir(
  rootDir: string,
  serviceDirRel: string,
  service: string,
): ServiceInfraFacts | null {
  const absDir = resolve(rootDir, serviceDirRel || ".");
  for (const name of INFRA_CONFIG_FILES) {
    const absFile = join(absDir, name);
    if (!existsSync(absFile)) continue;
    const relFile = serviceDirRel ? `${serviceDirRel.replace(/\/$/, "")}/${name}` : name;
    const text = readFileSync(absFile, "utf8");
    try {
      return parseV1InfraConfigText(service, relFile, text);
    } catch {
      return null;
    }
  }
  return null;
}
