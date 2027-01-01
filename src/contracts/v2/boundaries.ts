/** Descriptor types for the two boundaries of a service: `defineDoor` and `defineClient`. */

import type { ObjectSpec } from "./descriptors";

export interface MandateScopeSpec {
  readonly family: string;
  readonly predicates: readonly string[];
  readonly directRootOnly?: boolean;
}

export interface AnchorSpec {
  readonly srn: string;
  readonly probe: string;
  readonly ttlSeconds?: number;
  readonly onStale?: "warn" | "freeze";
}

export interface OpenSpec {
  readonly because: string;
}

export interface DeprecationSpec {
  /** ISO date (`YYYY-MM-DD`) or date-time from which the door must be gone. */
  readonly sunsetBefore: string;
  readonly replacement?: string;
}

export interface DoorSpec {
  readonly _tag: "PragmaDoor";
  readonly door: string;
  /** Named Worker entrypoint a service binding selects with `exportName`. */
  readonly entrypoint?: string;
  /**
   * Public methods a binding holder reaches through this door. Absent, a door with an `entrypoint`
   * stands for the whole class, and any other door for the one method it is named after.
   */
  readonly methods?: readonly string[];
  readonly exposure?: "public" | "webhook" | "binding" | "queue" | "cron";
  /** Set for a WebSocket door; every other transport follows from `exposure`. */
  readonly via?: "https" | "ws";
  /** The queue a `queue` door consumes, or the schedule of a `cron` door (default: one named after the service). */
  readonly from?: string;
  /** Object states. One written without `@<version>` means the only version the repository declares. */
  readonly accepts: readonly string[];
  readonly returns?: readonly string[];
  readonly envelope?: string;
  /** Services allowed to bind this door. Absent means unrestricted. */
  readonly allowedCallers?: readonly string[];
  readonly guards?: readonly string[];
  readonly open?: OpenSpec;
  readonly impactFloor?: "U0" | "U1" | "U2" | "U3";
  readonly money?: boolean;
  /** Requires an explicit `<domain>:<permission>` guard. */
  readonly admin?: boolean;
  readonly deprecated?: DeprecationSpec;
  /** The object this door filters and sorts over. */
  readonly queryObject?: ObjectSpec | string;
  readonly filterableFields?: readonly string[];
  readonly sortableFields?: readonly string[];
  readonly mandateScope?: MandateScopeSpec;
  readonly anchor?: AnchorSpec;
}

export interface ClientSpec {
  readonly _tag: "PragmaClient";
  readonly to: string;
  readonly via?: "binding" | "https" | "queue:push" | "ws";
  /** The door of this service the call is made from. Defaults to the service itself. */
  readonly from?: string;
  /** Object states sent. The target door's `accepts` is checked against them. */
  readonly in?: readonly string[];
  /** Object states expected back. */
  readonly out?: readonly string[];
  readonly envelope?: string;
  readonly guards?: readonly string[];
  readonly open?: OpenSpec;
  /** Commit or tag of the repository that declares a target outside this one. */
  readonly pin?: string;
  readonly entrypoint?: string;
  /** The host comes from user input. */
  readonly dynamicHost?: boolean;
  /** Calls carry this service's own credentials. Never together with `dynamicHost`. */
  readonly serviceIdentity?: boolean;
  readonly paymentRail?: boolean;
  readonly maxRetries?: number;
  readonly amountFrom?: string;
  readonly anchor?: AnchorSpec;
}
