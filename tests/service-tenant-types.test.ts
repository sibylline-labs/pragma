import { expect, test } from "bun:test";
import { defineService, defineTenant, type ServiceSpec, type TenantSpec } from "../src/core/browser";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <_T extends true>() => undefined;

const archetype = { _tag: "PragmaArchetype", name: "worker" } as never;
const org = defineTenant("org", { keyPattern: "org:*", jurisdiction: "eu", wrapper: "withOrg" });

// admits: boundary-io: consumers compile against these types; `tenant` widening back to optional is visible only to `bun run typecheck`.
test("defineService keeps whether a service declares a tenant", () => {
  const without = defineService("single", { archetype });
  const withTenant = defineService("multi", { archetype, tenant: org });
  assertType<Equal<"tenant" extends keyof typeof without ? true : false, false>>();
  assertType<Equal<"tenant" extends keyof typeof withTenant ? true : false, true>>();
  assertType<Equal<typeof withTenant.tenant, typeof org>>();

  // A tenant the input type only may hold stays optional.
  const wide: { archetype: typeof archetype; tenant?: TenantSpec } = { archetype, tenant: org };
  const fromWide = defineService("wide", wide);
  const spread = defineService("spread", { archetype, ...(Math.random() > 2 ? { tenant: org } : {}) });
  assertType<Equal<typeof fromWide.tenant, TenantSpec | undefined>>();
  assertType<Equal<typeof spread.tenant, TenantSpec | undefined>>();

  // Bare and shorter `ServiceSpec<...>` keep `tenant?` and accept both.
  const all: ReadonlyArray<ServiceSpec> = [without, withTenant, fromWide];
  const named: ServiceSpec<"single"> = without;
  assertType<Equal<ServiceSpec["tenant"], TenantSpec | undefined>>();
  expect(all.map((s) => s.tenant?.name)).toEqual([undefined, "org", "org"]);
  expect(named.name).toBe("single");
});
