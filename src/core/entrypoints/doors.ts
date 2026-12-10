/**
 * Resolves authored door sites into doors: the host service that owns the file, the door's
 * SRN, and its effective exposure (authored, else derived from the host's wrangler config).
 * Pure (zero I/O).
 */

import { serviceSrn } from "../../contracts/srn";
import { serviceExposure, type ServiceExposure, type ServiceWranglerConfig } from "../graph/wrangler-facts";
import type { DoorExposure, DoorSite } from "./types";

export interface Door extends DoorSite {
  readonly host: string;
  readonly id: string;
  /** Authored when stated, else the host's derived exposure; absent when neither exists. */
  readonly effective_exposure?: DoorExposure;
}

export interface ResolvedDoors {
  readonly doors: Door[];
  /** Sites whose file no service's discover scope owns. */
  readonly unhosted: DoorSite[];
  /** Exposure per service that has a wrangler config. */
  readonly exposure: ReadonlyMap<string, ServiceExposure>;
}

export const entrypointSrn = (service: string, door: string): string => `srn:entrypoint:${service}/${door}`;

export function wranglerExposures(wranglers: readonly ServiceWranglerConfig[]): Map<string, ServiceExposure> {
  const out = new Map<string, ServiceExposure>();
  for (const cfg of wranglers) {
    const e = serviceExposure(cfg);
    const prev = out.get(cfg.service);
    if (!prev || (prev.exposure === "binding" && e.exposure === "public")) out.set(cfg.service, e);
  }
  return out;
}

export function resolveDoors(
  sites: readonly DoorSite[],
  owningService: (file: string) => string | null | undefined,
  wranglers: readonly ServiceWranglerConfig[],
): ResolvedDoors {
  const exposure = wranglerExposures(wranglers);
  const doors: Door[] = [];
  const unhosted: DoorSite[] = [];
  for (const s of sites) {
    const host = owningService(s.file);
    if (!host) {
      unhosted.push(s);
      continue;
    }
    const derived = exposure.get(host)?.exposure;
    const effective = s.exposure ?? derived;
    doors.push({ ...s, host, id: entrypointSrn(host, s.door), ...(effective ? { effective_exposure: effective } : {}) });
  }
  return { doors, unhosted, exposure };
}

/** Services that terminate auth themselves: some door whose auth is concrete (not delegated, not none). */
export function concreteVerifiers(doors: readonly Door[]): Set<string> {
  const out = new Set<string>();
  for (const d of doors) {
    if ((d.auth ?? []).some((a) => a.kind !== "delegated" && a.kind !== "none")) out.add(serviceSrn(d.host));
  }
  return out;
}
