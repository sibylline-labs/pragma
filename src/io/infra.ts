/**
 * Bounded infrastructure config I/O adapters for pragma 1.0.0-alpha1.
 * Bridges `cloudflare.config.ts` and `wrangler.{json,jsonc,toml}` readers
 * into pure `ServiceInfraFacts`.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PragmaCliError } from "../contracts/errors";
import { buildServiceInfraFacts, type InfraProblem, type ServiceInfraFacts } from "../core/parse/infra";
import { parseInfraConfigText } from "../core/parse/wrangler-doc";

const INFRA_CONFIG_FILES = ["cloudflare.config.ts", "wrangler.json", "wrangler.jsonc", "wrangler.toml"] as const;

/** Parse a `cloudflare.config.ts` or `wrangler.*` text string into pure `ServiceInfraFacts`. */
export function parseV1InfraConfigText(service: string, relFile: string, text: string): ServiceInfraFacts {
  return buildServiceInfraFacts(parseInfraConfigText(service, relFile, text, Bun.TOML.parse));
}

/**
 * Discover and parse `cloudflare.config.ts` / `wrangler.*` for a service directory on disk. Null means
 * no config, or one that cannot be read: `onProblem` is told about the second.
 */
export function loadV1ServiceInfraFromDir(
  rootDir: string,
  serviceDirRel: string,
  service: string,
  onProblem?: (problem: InfraProblem) => void,
): ServiceInfraFacts | null {
  const absDir = resolve(rootDir, serviceDirRel || ".");
  for (const name of INFRA_CONFIG_FILES) {
    const absFile = join(absDir, name);
    if (!existsSync(absFile)) continue;
    const relFile = serviceDirRel ? `${serviceDirRel.replace(/\/$/, "")}/${name}` : name;
    const text = readFileSync(absFile, "utf8");
    try {
      return parseV1InfraConfigText(service, relFile, text);
    } catch (err) {
      if (onProblem) {
        if (!(err instanceof PragmaCliError)) throw err;
        onProblem({ service, file: relFile, what: err.message });
      }
      return null;
    }
  }
  return null;
}
