/** Parsed workspace of the `pragma.ts` kernel. */

import type {
  ArchetypeSpec, ClientSpec, DoorSpec, DurableObjectSpec, HalCandidateSpec, KeySpec, ObjectSpec, PropertyPackSpec,
  TenantSpec, ZoneArchetypeSpec,
} from "../../contracts/v2/descriptors";
import type { LexTok } from "../parse/lex";
import type { ServiceWranglerConfig } from "../parse/wrangler-facts";

export interface Located {
  readonly file: string;
  readonly line: number;
}

/** A symbol (`Article`) or string literal naming another declaration. */
export interface Ref {
  readonly kind: "symbol" | "literal";
  readonly name: string;
  readonly line: number;
}

type Parsed<T, TRefs extends keyof T = never> = Omit<T, "_tag" | TRefs> & Located;

export type ParsedObject = Parsed<ObjectSpec> & { readonly symbol: string };
export type ParsedDoor = Parsed<DoorSpec, "queryObject"> & { readonly key: string; readonly queryObject?: Ref };
export type ParsedClient = Parsed<ClientSpec> & { readonly key: string };
export type ParsedKey = Parsed<KeySpec>;
export type ParsedDurableObject = Parsed<DurableObjectSpec>;
export type ParsedArchetype = Parsed<ArchetypeSpec> & { readonly symbol: string };
export type ParsedZoneArchetype = Parsed<ZoneArchetypeSpec> & { readonly symbol: string };
export type ParsedTenant = Parsed<TenantSpec> & { readonly symbol: string };
export type ParsedPack = Located & { readonly symbol: string; readonly name: string };

export interface ParsedService extends Located {
  readonly name: string;
  readonly dir: string;
  readonly archetypeRef: Ref | null;
  readonly tenantRef: Ref | null;
  readonly objectRefs: readonly Ref[];
  readonly durableObjects: readonly ParsedDurableObject[];
  readonly keys: readonly ParsedKey[];
  readonly vendors: readonly string[];
  readonly doors: readonly ParsedDoor[];
  readonly clients: readonly ParsedClient[];
  readonly isolatedFrom: readonly string[];
  /** Set while the service has no source to compare its declarations with. */
  readonly planned?: string;
}

export interface ParsedZone extends Located {
  readonly name: string;
  readonly dir: string;
  readonly archetypeRef: Ref | null;
  readonly mayEmit?: readonly string[];
}

export interface ParsedHydrator extends Located {
  readonly name: string;
  readonly candidates: readonly (HalCandidateSpec & { readonly line: number })[];
}

export interface AllowComment extends Located {
  readonly slug: string;
  readonly reason: string;
}

/** A part of a descriptor the static reader could not take at face value. */
export interface ReadProblem extends Located {
  readonly symbol: string;
  readonly what: string;
}

export interface ParsedEstate extends Located {
  readonly name: string;
  readonly packRefs: readonly Ref[];
}

/** Everything one `pragma.ts` declares. */
export interface PragmaFile {
  readonly path: string;
  readonly dir: string;
  readonly estates: readonly ParsedEstate[];
  readonly archetypes: readonly ParsedArchetype[];
  readonly zoneArchetypes: readonly ParsedZoneArchetype[];
  readonly tenants: readonly ParsedTenant[];
  readonly packs: readonly ParsedPack[];
  readonly objects: readonly ParsedObject[];
  readonly services: readonly ParsedService[];
  readonly zones: readonly ParsedZone[];
  readonly hydrators: readonly ParsedHydrator[];
  readonly problems: readonly ReadProblem[];
}

export interface SourceUnit {
  readonly path: string;
  /** Null when the file cannot be lexed. */
  readonly toks: readonly LexTok[] | null;
  readonly service: ParsedService | null;
  /** Every zone the file sits in, outermost first. All of them apply. */
  readonly zones: readonly ParsedZone[];
  readonly hydrators: readonly ParsedHydrator[];
}

/** One deployed Worker config. `service` is null when no `defineService` covers its directory. */
export interface InfraUnit {
  readonly service: ParsedService | null;
  readonly caller: string;
  readonly config: ServiceWranglerConfig;
}

export interface V2Workspace {
  readonly yamlManifests: readonly string[];
  readonly pragmaFiles: readonly PragmaFile[];
  readonly problems: readonly ReadProblem[];
  readonly services: readonly ParsedService[];
  readonly zones: readonly ParsedZone[];
  readonly sources: readonly SourceUnit[];
  readonly infra: readonly InfraUnit[];
  readonly infraProblems: readonly (ReadProblem & { readonly service: string })[];
  readonly allows: readonly AllowComment[];
  readonly packs: Readonly<Record<string, PropertyPackSpec>>;
}
