import { expect, test } from "bun:test";
import { defineHalHydrator, type HalHydratorSpec } from "../src/core/browser";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <_T extends true>() => undefined;

// admits: a regression to `string` widening fails `bun run typecheck`, the only gate that sees types; no runtime rung can.
test("defineHalHydrator keeps literal rel and guard names; a bare HalHydratorSpec stays any hydrator", () => {
  const links = defineHalHydrator({
    name: "Links",
    candidates: [
      { rel: "a", door: "srn:door:svc/a", requiredGuards: ["g1", "g2"] },
      { rel: "b", door: "srn:door:svc/b", requiredGuards: [] },
    ],
  });
  assertType<Equal<(typeof links)["candidates"][number]["rel"], "a" | "b">>();
  assertType<Equal<(typeof links)["candidates"][number]["requiredGuards"][number], "g1" | "g2">>();
  const anyHydrator: HalHydratorSpec = links;
  expect(anyHydrator.candidates.map((c) => c.rel)).toEqual(["a", "b"]);
  expect(Object.isFrozen(links)).toBe(true);
});
