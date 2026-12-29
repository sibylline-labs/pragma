import { expect, test } from "bun:test";
import { defineDurableObject, defineService, type DurableObjectSpec } from "../src/core/browser";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <_T extends true>() => undefined;

// admits: a regression to `string` widening fails `bun run typecheck`, the only gate that sees types; no runtime rung can.
test("defineService keeps owned Durable Object binding literals; a bare DurableObjectSpec stays any binding", () => {
  const room = defineDurableObject({ binding: "ROOM", className: "Room", jurisdiction: "eu" });
  const svc = defineService("chat", {
    archetype: { _tag: "PragmaArchetype", name: "worker" } as never,
    owns: { durableObjects: [room, defineDurableObject({ binding: "LOBBY", className: "Lobby", jurisdiction: "eu" })] },
  });
  assertType<Equal<typeof room.binding, "ROOM">>();
  assertType<Equal<NonNullable<(typeof svc)["owns"]>["durableObjects"][number]["binding"], "ROOM" | "LOBBY">>();
  const anyDo: DurableObjectSpec = room;
  expect(anyDo.binding).toBe("ROOM");
});
