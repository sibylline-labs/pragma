/**
 * Bounded JSON file readers for pragma 1.0.0-alpha1 graphs, observations, and
 * object-scoped pin caches.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  GraphV1Schema,
  V1ObservationsSchema,
  V1PinCacheSchema,
  type GraphV1,
  type V1Observations,
  type V1PinCache,
} from "../../contracts/v1/index";

export function loadV1GraphFile(filePath: string): GraphV1 {
  const abs = resolve(filePath);
  if (!existsSync(abs)) throw new Error(`Graph file not found: ${filePath}`);
  const raw: unknown = JSON.parse(readFileSync(abs, "utf8"));
  return GraphV1Schema.parse(raw);
}

export function loadV1Observations(filePath: string | undefined, dir: string): V1Observations | undefined {
  const candidate = filePath ? resolve(filePath) : resolve(dir, "pragma.observations.json");
  if (!existsSync(candidate)) {
    if (filePath) throw new Error(`Observations file not found: ${filePath}`);
    return undefined;
  }
  const raw: unknown = JSON.parse(readFileSync(candidate, "utf8"));
  return V1ObservationsSchema.parse(raw);
}

export function loadV1PinCache(filePath: string | undefined, dir: string): V1PinCache | undefined {
  const candidate = filePath ? resolve(filePath) : resolve(dir, "pragma.pins.json");
  if (!existsSync(candidate)) {
    if (filePath) throw new Error(`Pin cache file not found: ${filePath}`);
    return undefined;
  }
  const raw: unknown = JSON.parse(readFileSync(candidate, "utf8"));
  return V1PinCacheSchema.parse(raw);
}
