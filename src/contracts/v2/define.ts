/**
 * `define*` constructors for `pragma.ts` files: pure identity functions that tag and
 * freeze a descriptor. They give an author type checking and completion; the linter
 * reads the same call statically and never runs it.
 */

import type {
  ArchetypeSpec, ClientSpec, DoorSpec, DurableObjectSpec, EstateSpec, HalCandidateSpec, HalHydratorSpec, KeySpec,
  ObjectSpec, OwnsSpec, PropertyPackSpec, ServiceSpec, TenantSpec, ZoneArchetypeSpec, ZoneSpec,
} from "./descriptors";

type Body<T, K extends string = never> = Omit<T, "_tag" | K>;

export const defineEstate = (spec: Body<EstateSpec>): EstateSpec =>
  Object.freeze({ _tag: "PragmaEstate", ...spec });

export const definePropertyPack = (spec: Body<PropertyPackSpec>): PropertyPackSpec =>
  Object.freeze({ _tag: "PragmaPropertyPack", ...spec });

export const defineArchetype = <TName extends string>(
  name: TName,
  spec: Body<ArchetypeSpec<TName>, "name">,
): ArchetypeSpec<TName> => Object.freeze({ _tag: "PragmaArchetype", name, ...spec });

export const defineZoneArchetype = <TName extends string>(
  name: TName,
  spec: Body<ZoneArchetypeSpec<TName>, "name">,
): ZoneArchetypeSpec<TName> => Object.freeze({ _tag: "PragmaZoneArchetype", name, ...spec });

export const defineTenant = <TName extends string>(
  name: TName,
  spec: Body<TenantSpec<TName>, "name">,
): TenantSpec<TName> => Object.freeze({ _tag: "PragmaTenant", name, ...spec });

export const defineObject = <TId extends string>(spec: Body<ObjectSpec<TId>>): ObjectSpec<TId> =>
  Object.freeze({ _tag: "PragmaObject", ...spec });

/** The `const` parameter keeps literal `exposure`, `guards`, `money`, `mandateScope` and `queryObject` in the returned type. */
export const defineDoor = <const TSpec extends Body<DoorSpec>>(
  spec: TSpec,
): Readonly<TSpec> & { readonly _tag: "PragmaDoor" } => Object.freeze({ _tag: "PragmaDoor" as const, ...spec });

/** The `const` parameter keeps literal `to`, `paymentRail`, `maxRetries` and `amountFrom` in the returned type. */
export const defineClient = <const TSpec extends Body<ClientSpec>>(
  spec: TSpec,
): Readonly<TSpec> & { readonly _tag: "PragmaClient" } => Object.freeze({ _tag: "PragmaClient" as const, ...spec });

export const defineKey = (spec: Body<KeySpec>): KeySpec => Object.freeze({ _tag: "PragmaKey", ...spec });

/** The `const` parameter keeps the literal `binding` name in the returned type. */
export const defineDurableObject = <const TBinding extends string>(
  spec: Body<DurableObjectSpec<TBinding>>,
): DurableObjectSpec<TBinding> => Object.freeze({ _tag: "PragmaDurableObject", ...spec });

/**
 * Overloads keep whether `tenant` is declared: required, absent, or (when the input type only
 * may hold one) optional. The general signature stays last, so `Parameters<>` reads it.
 * A value already annotated without `tenant` hides one from the type, as any TypeScript
 * object type can.
 */
export function defineService<
  TName extends string,
  const TTenant extends TenantSpec,
  const TDoors extends Record<string, DoorSpec> = Record<string, DoorSpec>,
  const TClients extends Record<string, ClientSpec> = Record<string, ClientSpec>,
  const TOwns extends OwnsSpec = OwnsSpec,
>(
  name: TName,
  spec: Body<ServiceSpec<TName, TDoors, TClients, TOwns, never>, "name"> & { readonly tenant: TTenant },
): ServiceSpec<TName, TDoors, TClients, TOwns, TTenant>;
export function defineService<
  TName extends string,
  const TDoors extends Record<string, DoorSpec> = Record<string, DoorSpec>,
  const TClients extends Record<string, ClientSpec> = Record<string, ClientSpec>,
  const TOwns extends OwnsSpec = OwnsSpec,
>(
  name: TName,
  spec: Body<ServiceSpec<TName, TDoors, TClients, TOwns, never>, "name"> & { readonly tenant?: never },
): ServiceSpec<TName, TDoors, TClients, TOwns, never>;
export function defineService<
  TName extends string,
  const TDoors extends Record<string, DoorSpec> = Record<string, DoorSpec>,
  const TClients extends Record<string, ClientSpec> = Record<string, ClientSpec>,
  const TOwns extends OwnsSpec = OwnsSpec,
>(
  name: TName,
  spec: Body<ServiceSpec<TName, TDoors, TClients, TOwns>, "name">,
): ServiceSpec<TName, TDoors, TClients, TOwns>;
export function defineService(name: string, spec: Body<ServiceSpec, "name">): ServiceSpec {
  return Object.freeze({ _tag: "PragmaService", name, ...spec });
}

export const defineZone = (spec: Body<ZoneSpec>): ZoneSpec => Object.freeze({ _tag: "PragmaZone", ...spec });

/** The `const` parameter keeps each candidate's literal `rel` and guard names in the returned type. */
export const defineHalHydrator = <const TCandidates extends readonly HalCandidateSpec[]>(
  spec: Body<HalHydratorSpec<TCandidates>>,
): HalHydratorSpec<TCandidates> => Object.freeze({ _tag: "PragmaHalHydrator", ...spec });
