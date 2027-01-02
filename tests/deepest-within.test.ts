import { expect, test } from "bun:test";
import { deepestWithin } from "../src/core/v2/paths";

// admits: algorithmic: a shallower or non-containing dir would own a nested file; every owning-service lookup shares this choice
test("deepestWithin takes the longest containing dir", () => {
  const dirs = ["apps/api", "", "apps/api/worker", "apps/web"];
  const owner = (path: string) => deepestWithin(dirs, path, (d) => d);
  expect(owner("apps/api/worker/index.ts")).toBe("apps/api/worker");
  expect(owner("apps/api/index.ts")).toBe("apps/api");
  expect(owner("README.md")).toBe("");
  expect(deepestWithin(["apps/web"], "README.md", (d) => d)).toBeNull();
});
