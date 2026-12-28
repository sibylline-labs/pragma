import * as fsNs from "node:fs";
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const VANISHING = "vanishing";
// Snapshot the real functions before mocking: the namespace binding is live.
const realFs = { ...fsNs };
const realReaddir = fsNs.readdirSync as (...a: unknown[]) => unknown;
const realRm = fsNs.rmSync;

// Simulates a concurrent process deleting a directory after the parent listed it:
// the first read of `vanishing/` removes it first, exactly as the race does.
mock.module("node:fs", () => ({
  ...realFs,
  readdirSync: ((path: fsNs.PathLike, ...rest: unknown[]) => {
    if (String(path).endsWith(`/${VANISHING}`)) realRm(String(path), { recursive: true, force: true });
    return realReaddir(path, ...rest);
  }) as typeof fsNs.readdirSync,
}));

afterAll(() => {
  mock.module("node:fs", () => realFs);
});

describe("loadV1Workspace walk", () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "ws-walk-"));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  // admits: a directory removed between being listed and being read crashed the walk with ENOENT (a parallel build cache cleanup); a missing root must still fail
  test("tolerates a child directory that vanishes mid-walk; a missing root still throws", async () => {
    const { loadV1Workspace } = await import("../src/io/workspace");
    mkdirSync(join(root, VANISHING), { recursive: true });
    mkdirSync(join(root, "keep"), { recursive: true });
    writeFileSync(join(root, "keep", "a.ts"), "export const a = 1;\n");

    expect(() => loadV1Workspace(root)).not.toThrow();
    expect(() => loadV1Workspace(join(root, "does-not-exist"))).toThrow(/ENOENT/);
  });
});
