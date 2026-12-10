/**
 * The external-door model shared by `@pragma:entry` and `defineEntrypoint` descriptors: who
 * can reach a door, how it checks its caller, who may call it, and what it calls. The
 * vocabularies are the graph contract's. Pure (zero I/O).
 */

import { EntrypointAuthKind, EntrypointExposure, EntrypointPrincipal, ImpactFloor } from "../../contracts/graph-schema";

export const EXPOSURES = EntrypointExposure.options;
export const AUTH_KINDS = EntrypointAuthKind.options;
export const PRINCIPALS = EntrypointPrincipal.options;
export const IMPACT_FLOORS = ImpactFloor.options;

export type DoorExposure = (typeof EXPOSURES)[number];
export type DoorAuthKind = (typeof AUTH_KINDS)[number];
export type DoorPrincipal = (typeof PRINCIPALS)[number];
export type DoorImpactFloor = (typeof IMPACT_FLOORS)[number];

export interface DoorAuth {
  readonly kind: DoorAuthKind;
  readonly gate?: string;
  readonly verified_by?: string;
  readonly because?: string;
}

/** What a door states. Absent `auth` / `principals` means not stated, never `none`. */
export interface DoorFields {
  readonly door: string;
  readonly exposure?: DoorExposure;
  readonly auth?: readonly DoorAuth[];
  readonly principals?: readonly DoorPrincipal[];
  readonly impact_floor?: DoorImpactFloor;
  readonly calls?: readonly string[];
}

/** One door as authored in code, before its host service is resolved. */
export interface DoorSite extends DoorFields {
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly source: "descriptor" | "pragma";
}
