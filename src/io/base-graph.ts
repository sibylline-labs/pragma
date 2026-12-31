/**
 * Bounded git detached-worktree base-graph loader for pragma 1.0.0-alpha1.
 * Resolves `baseRef` via `git merge-base <baseRef> HEAD` (falling back to
 * `git rev-parse --verify <baseRef>^{commit}` when no common ancestor exists),
 * checks it out inside `.git/` (never `/tmp`), assembles `GraphV1`, and removes
 * the detached worktree in `finally`.
 */

import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { SCHEMA_VERSION_V1, type GraphV1, type V1Observations } from "../contracts/index";
import { assembleV1Graph } from "../core/graph/assemble";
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

function resolveBaseCommit(cwd: string, baseRef: string): string | null {
  if (!baseRef || baseRef.startsWith("-")) return null;
  const mergeBase = git(cwd, ["merge-base", baseRef, "HEAD"]);
  if (mergeBase.status === 0) {
    const sha = mergeBase.stdout.trim();
    if (sha) return sha;
  }
  const verify = git(cwd, ["rev-parse", "--verify", `${baseRef}^{commit}`]);
  return verify.status === 0 ? verify.stdout.trim() || null : null;
}

/** Runs `read` on a detached checkout of `baseRef` (preferring merge-base with `HEAD`), or returns null on failure. */
export function withBaseCheckout<T>(cwd: string, baseRef: string, read: (dir: string) => T): T | null {
  const gitDir = git(cwd, ["rev-parse", "--absolute-git-dir"]);
  const prefix = git(cwd, ["rev-parse", "--show-prefix"]);
  const baseCommit = resolveBaseCommit(cwd, baseRef);
  if (gitDir.status !== 0 || prefix.status !== 0 || !baseCommit) return null;

  const wtDir = join(gitDir.stdout.trim(), `pragma-v1-base-${process.pid}-${Date.now()}`);
  if (git(cwd, ["worktree", "add", "--detach", wtDir, baseCommit]).status !== 0) return null;
  try {
    return read(join(wtDir, prefix.stdout.trim()));
  } catch {
    return null;
  } finally {
    git(cwd, ["worktree", "remove", "--force", wtDir]);
    rmSync(wtDir, { recursive: true, force: true });
  }
}

/** Assemble `GraphV1` for a git ref, or return null when the ref cannot be resolved. */
export function assembleV1BaseGraph(
  cwd: string,
  baseRef: string,
  opts: LoadV1WorkspaceOptions & { readonly observations?: V1Observations } = {},
): GraphV1 | null {
  return withBaseCheckout(cwd, baseRef, (dir) =>
    assembleV1Graph(loadV1Workspace(dir, opts), { observations: opts.observations }).graph);
}
