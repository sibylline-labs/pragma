/**
 * Typed identity helper for the door descriptor convention. Calling it is optional (any
 * function named `defineEntrypoint` is read the same way); it exists so a TypeScript codebase
 * gets the vocabularies as literal types. It does nothing at run time.
 */

import type { DoorAuthKind, DoorExposure, DoorImpactFloor, DoorPrincipal } from "./types";

export interface EntrypointDescriptor {
  /** The door's name: `srn:entrypoint:<host-service>/<door>`. */
  readonly door: string;
  /** Omit on a Worker whose wrangler config derives it. */
  readonly exposure?: DoorExposure;
  readonly auth: readonly {
    readonly kind: DoorAuthKind;
    readonly gate?: string;
    readonly verified_by?: string;
    readonly because?: string;
  }[];
  readonly principals: readonly DoorPrincipal[];
  readonly impact_floor?: DoorImpactFloor;
  /** Services or SRNs the door hands requests to. */
  readonly calls?: readonly string[];
}

export function defineEntrypoint<const D extends EntrypointDescriptor>(d: D): D {
  return d;
}
