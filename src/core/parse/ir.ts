/**
 * Intermediate representation (IR) emitted by pure static parsers and consumed
 * by the v1 graph assembler and all six enforcement verifiers. Zero I/O.
 */

import type {
  TrustAnchorExpr,
  V1DoorExposure,
  V1EnvelopeRefusal,
  V1Finding,
  V1ImpactFloor,
  V1KnownVia,
  V1ObjectStateDef,
  V1OpenReason,
} from "../../contracts/index";
import type { InfraProblem, ServiceInfraFacts } from "./infra";
import type { WorkspaceTypeIndex } from "./type-index";

export interface ParsedObjectDecl {
  readonly id: string;
  readonly service: string;
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly states: Record<string, V1ObjectStateDef>;
  readonly order?: readonly [string, string][];
  readonly alias?: string;
  readonly derived_from?: readonly string[];
  readonly version?: string;
}

export interface ParsedEnvelopeDecl {
  readonly id: string;
  readonly service: string;
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly refusals?: readonly V1EnvelopeRefusal[];
}

export interface ParsedTransitionDecl {
  readonly name: string;
  readonly service: string;
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly from: readonly string[];
  readonly to: string;
  readonly anchor: TrustAnchorExpr | null;
  readonly env?: string;
  readonly primitive: string;
}

export interface ParsedDoorMint {
  readonly to: string;
  readonly from?: readonly string[];
  readonly anchor?: TrustAnchorExpr | null;
  readonly env?: string;
}

export interface ParsedDoorDecl {
  /** Set when a `pragma.ts` declares it and no source primitive does. */
  readonly declared?: true;
  readonly door: string;
  readonly service: string;
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly primitive: string;
  readonly authoredExposure?: V1DoorExposure;
  readonly authoredVia?: V1KnownVia;
  readonly from?: string;
  readonly accepts: readonly string[];
  readonly returns?: readonly string[];
  readonly envelope?: string;
  readonly guards?: readonly string[];
  readonly open?: V1OpenReason;
  readonly impact_floor?: V1ImpactFloor;
  readonly mints?: readonly ParsedDoorMint[];
  /** Declared by a `pragma.ts`; lands on the edge this door draws from its queue or schedule. */
  readonly anchor?: TrustAnchorExpr;
}

export interface ParsedClientDecl {
  /** Set when a `pragma.ts` declares it and no source primitive does. */
  readonly declared?: true;
  readonly from: string;
  readonly to: string;
  readonly service: string;
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly primitive: string;
  readonly authoredVia?: V1KnownVia;
  readonly binding?: string;
  readonly in: readonly string[];
  readonly out: readonly string[];
  readonly envelope?: string;
  readonly guards?: readonly string[];
  readonly open?: V1OpenReason;
  readonly pin?: string;
  /** Declared by a `pragma.ts`. */
  readonly anchor?: TrustAnchorExpr;
}

export interface ParsedReadDecl {
  readonly from: string;
  readonly to: string;
  readonly service: string;
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly required?: boolean;
}

export interface ParsedWorkspaceV1 {
  readonly source: string;
  readonly services: readonly string[];
  readonly objects: readonly ParsedObjectDecl[];
  readonly envelopes: readonly ParsedEnvelopeDecl[];
  readonly transitions: readonly ParsedTransitionDecl[];
  readonly doors: readonly ParsedDoorDecl[];
  readonly clients: readonly ParsedClientDecl[];
  readonly reads: readonly ParsedReadDecl[];
  readonly infraByService: ReadonlyMap<string, ServiceInfraFacts>;
  /** Every Worker config read. Two Workers may share a service name, which the map holds once. */
  readonly infraConfigs?: readonly ServiceInfraFacts[] | undefined;
  readonly infraProblems?: readonly InfraProblem[] | undefined;
  readonly typeIndex: WorkspaceTypeIndex;
  readonly parseFindings: readonly V1Finding[];
}
