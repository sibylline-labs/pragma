/**
 * Bounded git detached-worktree base-graph loader for pragma 1.0.0-alpha1.
 * Checks out `baseRef` inside `.git/` (never `/tmp`), assembles `GraphV1`,
 * and removes the detached worktree in `finally`.
 */

import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { SCHEMA_VERSION_V1, type GraphV1, type V1Observations } from "../../contracts/v1/index";
import { assembleV1Graph } from "../../core/v1/graph/assemble";
import { loadV1Workspace, type LoadV1WorkspaceOptions } from "./workspace";

export function emptyV1Graph(source = "empty-base"): GraphV1 {
  return {
    schema_version: SCHEMA_VERSION_V1,
    source,
    generated_at: "1970-01-01T00:00:00.000Z",
    nodes: [],
    edges: [],
    transitions: [],
  };
}

const git = (cwd: string, args: readonly string[]) =>
  spawnSync("git", args, { cwd, encoding: "utf8", timeout: 15_000, maxBuffer: 16 * 1024 * 1024 });

/** Assemble `GraphV1` for a git ref, or return null when the ref cannot be resolved. */
export function assembleV1BaseGraph(
  cwd: string,
  baseRef: string,
  opts: LoadV1WorkspaceOptions & { readonly observations?: V1Observations } = {},
): GraphV1 | null {
  const gitDir = git(cwd, ["rev-parse", "--absolute-git-dir"]);
  const prefix = git(cwd, ["rev-parse", "--show-prefix"]);
  const verify = git(cwd, ["rev-parse", "--verify", `${baseRef}^{commit}`]);
  if (gitDir.status !== 0 || prefix.status !== 0 || verify.status !== 0) return null;

  const wtDir = join(gitDir.stdout.trim(), `pragma-v1-base-${process.pid}-${Date.now()}`);
  if (git(cwd, ["worktree", "add", "--detach", wtDir, verify.stdout.trim()]).status !== 0) return null;
  try {
    const ws = loadV1Workspace(join(wtDir, prefix.stdout.trim()), opts);
    return assembleV1Graph(ws, { observations: opts.observations }).graph;
  } catch {
    return null;
  } finally {
    git(cwd, ["worktree", "remove", "--force", wtDir]);
    rmSync(wtDir, { recursive: true, force: true });
  }
}
