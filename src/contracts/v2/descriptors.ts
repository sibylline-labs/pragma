/**
 * Descriptor types for directory-level `pragma.ts` files. The static reader in
 * `src/core/v2/` accepts exactly these fields: a field it does not know is refused, so
 * a declared rule is never silently ignored.
 */

import type { DstEvidenceSpec, DstObligationKind } from "./obligation";

/** `warn-and-log` lets `// @pragma-allow` downgrade a finding; `deny` refuses it. */
export type OverrideMode = "warn-and-log" | "deny";
export type CustodyTag = "pci" | "secret" | "cookie" | "pii";
export type Jurisdiction = "us" | "eu" | "global";

export type VendorRule = "none" | { readonly max: number } | { readonly allow: readonly string[] };

export type OwnershipRule =
  | "none"
  | {
      readonly maxDomains?: number;
      readonly allowDomains?: readonly string[];
      readonly tenant?: "required" | "optional" | "forbidden";
      readonly durableObjects?: "owned-only" | "forbidden";
    };

export interface KeyRules {
  readonly allowCategories?: readonly KeyCategory[];
  readonly forbidPrefixes?: readonly string[];
}

export interface CallRules {
  readonly allowArchetypes?: readonly string[];
  readonly forbidArchetypes?: readonly string[];
  readonly allowServices?: readonly string[];
}

export interface CustodyRules {
  readonly forbidTags?: readonly CustodyTag[];
  readonly allowTags?: readonly CustodyTag[];
}

export interface MoneyDoorRules {
  readonly requireMandate?: boolean;
  readonly forbidOpen?: boolean;
}

export interface ArchetypeGraphRules {
  readonly vendors?: VendorRule;
  readonly owns?: OwnershipRule;
  readonly keys?: KeyRules;
  readonly mustTerminateOn?: "queue";
  readonly calls?: CallRules;
  readonly custody?: CustodyRules;
  readonly moneyDoor?: MoneyDoorRules;
}

/** A member call on an owned Durable Object binding must go through `via(...)`. */
export interface WrapperRule {
  /** Member name, for example `get`. */
  readonly memberCall: string;
  readonly via: string;
  readonly message: string;
}

/** Every call to `target` must follow a call to `before` in the same or an enclosing block. */
export interface PrecedeRule {
  readonly before: string;
  readonly target: string;
  readonly message: string;
}

/**
 * Every call to `call` may be handed only values rooted in a binding annotated `brand<...>`, and no
 * `as brand<...>` or `<brand<...>>` cast may exist in the service's files.
 */
export interface MintedArgRule {
  readonly call: string;
  readonly brand: string;
  readonly message: string;
}

/** None of the identifiers in `fields` may appear in the arguments of a call on `sinks`. */
export interface SinkRule {
  readonly fields: readonly string[];
  readonly sinks: readonly string[];
  readonly message: string;
}

export interface ArchetypeAstRules {
  readonly forbidImports?: readonly string[];
  readonly requireWrapper?: readonly WrapperRule[];
  readonly mustPrecede?: readonly PrecedeRule[];
  readonly forbidSinkTags?: readonly SinkRule[];
  readonly mintedArgs?: readonly MintedArgRule[];
  /**
   * Opt-in purity rule. Files under these paths (relative to the service directory, whole
   * segments) may not call `Date.now`, `Math.random`, `fetch`, `crypto.randomUUID` or `Effect.run*`,
   * read `process.env`, or import `fs` / `node:fs`.
   */
  readonly purePaths?: readonly string[];
  /** Further call chains refused in `purePaths` files; a trailing `*` on the last segment matches a prefix. */
  readonly forbidImpureCalls?: readonly string[];
  /**
   * ast-grep rule files run over the service's directory. A path starting
   * `@sibylline-labs/pragma/` names a rule shipped with this package; any other is relative to
   * the repository root.
   */
  readonly astGrepRules?: readonly string[];
}

export interface OverridePolicy {
  readonly mode: OverrideMode;
}

export interface ArchetypeSpec<TName extends string = string> {
  readonly _tag: "PragmaArchetype";
  readonly name: TName;
  readonly summary: string;
  readonly graph?: ArchetypeGraphRules;
  readonly ast?: ArchetypeAstRules;
  /** Obligations every service of this archetype owes, one per owned object. */
  readonly dst?: readonly DstObligationKind[];
  /** Once declared, every kind in `dst` needs at least one negative mutant. */
  readonly dstEvidence?: Readonly<Partial<Record<DstObligationKind, DstEvidenceSpec>>>;
  readonly overrides?: OverridePolicy;
}

export interface ZoneArchetypeSpec<TName extends string = string> {
  readonly _tag: "PragmaZoneArchetype";
  readonly name: TName;
  readonly summary: string;
  readonly kind: "liquid" | "pci" | "isolated";
  readonly mayEmit?: readonly string[];
  readonly forbidMinting?: boolean;
  readonly forbidImports?: readonly string[];
  readonly forbidClients?: boolean;
  readonly dst?: readonly DstObligationKind[];
  /** Zones refuse overrides unless this says otherwise. */
  readonly overrides?: OverridePolicy;
}

export interface TenantSpec<TName extends string = string> {
  readonly _tag: "PragmaTenant";
  readonly name: TName;
  readonly keyPattern: string;
  readonly jurisdiction: Jurisdiction;
  readonly wrapper: string;
}

export interface ObjectSpec<TId extends string = string> {
  readonly _tag: "PragmaObject";
  readonly id: TId;
  readonly domain: string;
  readonly states: Readonly<Record<string, "entry" | "minted">>;
  readonly custody?: readonly CustodyTag[];
  /** Fields a caller must not be able to infer through filters, sorts or pagination. */
  readonly privateFields?: readonly string[];
}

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
  readonly exposure?: "public" | "webhook" | "binding" | "queue" | "cron";
  readonly accepts: readonly string[];
  readonly returns?: readonly string[];
  /** Services allowed to bind this door. Absent means unrestricted. */
  readonly allowedCallers?: readonly string[];
  readonly guards?: readonly string[];
  readonly open?: OpenSpec;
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

export type KeyCategory = "auth" | "routing" | "domain" | "vendor" | "pci" | "signing";

export interface KeySpec {
  readonly _tag: "PragmaKey";
  readonly name: string;
  readonly category: KeyCategory;
  readonly custody?: readonly CustodyTag[];
}

/** `TBinding` defaults to `string`, so a bare `DurableObjectSpec` means any Durable Object. */
export interface DurableObjectSpec<TBinding extends string = string> {
  readonly _tag: "PragmaDurableObject";
  readonly binding: TBinding;
  readonly className: string;
  readonly jurisdiction: Jurisdiction;
  readonly pci?: boolean;
}

export interface OwnsSpec {
  readonly objects?: readonly ObjectSpec[];
  readonly durableObjects?: readonly DurableObjectSpec[];
}

export interface ServiceSpec<
  TName extends string = string,
  TDoors extends Record<string, DoorSpec> = Record<string, DoorSpec>,
  TClients extends Record<string, ClientSpec> = Record<string, ClientSpec>,
  TOwns extends OwnsSpec = OwnsSpec,
> {
  readonly _tag: "PragmaService";
  readonly name: TName;
  readonly archetype: ArchetypeSpec;
  readonly tenant?: TenantSpec;
  readonly owns?: TOwns;
  readonly keys?: readonly KeySpec[];
  readonly vendors?: readonly string[];
  readonly doors?: TDoors;
  readonly clients?: TClients;
  readonly isolatedFrom?: readonly string[];
  readonly planned?: string;
}

export interface ZoneSpec {
  readonly _tag: "PragmaZone";
  readonly name: string;
  readonly archetype: ZoneArchetypeSpec;
  /** Narrows the archetype's `mayEmit`; it cannot widen it. */
  readonly mayEmit?: readonly string[];
}

export interface HalCandidateSpec {
  readonly rel: string;
  readonly door: string;
  readonly requiredGuards: readonly string[];
}

/** `TCandidates` defaults to any candidate list, so a bare `HalHydratorSpec` means any hydrator. */
export interface HalHydratorSpec<TCandidates extends readonly HalCandidateSpec[] = readonly HalCandidateSpec[]> {
  readonly _tag: "PragmaHalHydrator";
  readonly name: string;
  readonly candidates: TCandidates;
}

export interface PropertyPackSpec {
  readonly _tag: "PragmaPropertyPack";
  readonly name: string;
  readonly archetypes?: readonly ArchetypeSpec[];
  readonly zoneArchetypes?: readonly ZoneArchetypeSpec[];
  readonly tenants?: readonly TenantSpec[];
}

export interface EstateSpec {
  readonly _tag: "PragmaEstate";
  readonly name: string;
  readonly packs?: readonly PropertyPackSpec[];
  readonly tenants?: readonly TenantSpec[];
  readonly archetypes?: readonly ArchetypeSpec[];
  readonly zoneArchetypes?: readonly ZoneArchetypeSpec[];
}
