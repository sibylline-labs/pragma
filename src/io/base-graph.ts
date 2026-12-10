/**
 * Assembles the graph of a base ref, for base → head comparisons (`pragma check --base`, the
 * PR comment). The base is checked out as a detached worktree inside `.git/` (never `/tmp`)
 * and removed afterwards; the estate is read at the same path relative to the repo root.
 */

import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { SCHEMA_VERSION, type GraphIngest } from "../contracts/graph-schema";
import { assembleGraph } from "../core/graph/assemble";
import { loadEstate } from "./workspace";

export function emptyGraph(): GraphIngest {
  return {
    schema_version: SCHEMA_VERSION,
    source: "empty-base",
    generated_at: "1970-01-01T00:00:00.000Z",
    nodes: [],
    edges: [],
    observations: [],
    verdicts: [],
    bindings: [],
    proposals: [],
    probe_definitions: [],
  };
}

const git = (cwd: string, args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });

/** The base ref's graph, or null when the ref does not resolve or its estate cannot be read. */
export function assembleBaseGraph(cwd: string, baseRef: string): GraphIngest | null {
  const gitDir = git(cwd, ["rev-parse", "--absolute-git-dir"]);
  const prefix = git(cwd, ["rev-parse", "--show-prefix"]);
  const verify = git(cwd, ["rev-parse", "--verify", `${baseRef}^{commit}`]);
  if (gitDir.status !== 0 || prefix.status !== 0 || verify.status !== 0) return null;

  const wtDir = join(gitDir.stdout.trim(), `pragma-base-${process.pid}-${Date.now()}`);
  if (git(cwd, ["worktree", "add", "--detach", wtDir, verify.stdout.trim()]).status !== 0) return null;
  try {
    const base = loadEstate(join(wtDir, prefix.stdout.trim()));
    return assembleGraph({
      manifests: base.manifests,
      lifted: base.lifted,
      catalogues: base.catalogues,
      descriptors: base.descriptors.descriptors,
      doors: base.doors.doors,
      wranglers: base.wranglers,
      repo: base.repo,
      commitSha: base.commitSha,
    });
  } catch {
    return null;
  } finally {
    git(cwd, ["worktree", "remove", "--force", wtDir]);
    rmSync(wtDir, { recursive: true, force: true });
  }
}
