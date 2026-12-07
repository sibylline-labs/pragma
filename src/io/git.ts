/**
 * Bounded git subprocess adapter for commit SHA, repository slug, and changed
 * `target.delta.json` discovery (supporting synthetic PR merges and working-tree changes).
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { canonPath } from "../core/graph/read-scope";

const GIT_TIMEOUT_MS = 15_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

function runGit(cwd: string, args: readonly string[]): { ok: boolean; out: string; err: string } {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: MAX_BUFFER_BYTES,
  });
  return {
    ok: res.error === undefined && res.status === 0,
    out: (res.stdout ?? "").trim(),
    err: (res.stderr ?? "").trim(),
  };
}

export function getGitSha(cwd: string): string | null {
  const r = runGit(cwd, ["rev-parse", "HEAD"]);
  return r.ok && /^[0-9a-f]{40}$/i.test(r.out) ? r.out : null;
}

export function getGitRepoSlug(cwd: string): string | null {
  const r = runGit(cwd, ["remote", "get-url", "origin"]);
  if (!r.ok || !r.out) return null;
  const m = /(?:[:/])([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(r.out);
  return m ? m[1]! : null;
}

export function readFileAtRef(cwd: string, ref: string, relPath: string): string | null {
  const r = runGit(cwd, ["show", `${ref}:${canonPath(relPath)}`]);
  return r.ok ? r.out : null;
}

export interface ChangedPathsResult {
  readonly ok: boolean;
  readonly paths: readonly string[];
  readonly reason?: string;
}

/**
 * Collect changed paths since `baseRef` (committed + staged + unstaged + untracked).
 * Handles GitHub Actions synthetic PR merge commits (`HEAD^1` matches `baseRef`).
 */
export function changedPathsSince(rootDir: string, baseRef: string): ChangedPathsResult {
  const cwd = resolve(rootDir);
  const baseCommit = runGit(cwd, ["rev-parse", "--verify", `${baseRef}^{commit}`]);
  if (!baseCommit.ok) {
    return { ok: false, paths: [], reason: `git cannot resolve base ref "${baseRef}"` };
  }

  const paths = new Set<string>();
  const addLines = (text: string) => {
    for (const line of text.split("\n")) {
      const p = canonPath(line.trim());
      if (p) paths.add(p);
    }
  };

  // Detect synthetic PR merge commit whose first parent equals baseCommit
  const parents = runGit(cwd, ["rev-list", "--parents", "-n", "1", "HEAD"]);
  const parentParts = parents.ok ? parents.out.split(/\s+/) : [];
  const isSyntheticMerge = parentParts.length >= 3 && parentParts[1] === baseCommit.out;

  const committed = isSyntheticMerge
    ? runGit(cwd, ["diff", "--name-only", "HEAD^1..HEAD"])
    : runGit(cwd, ["diff", "--name-only", `${baseCommit.out}...HEAD`]);
  if (!committed.ok) {
    return { ok: false, paths: [], reason: committed.err || `git diff against ${baseRef} failed` };
  }
  addLines(committed.out);

  for (const args of [
    ["diff", "--name-only", "--cached"],
    ["diff", "--name-only"],
    ["ls-files", "--others", "--exclude-standard"],
  ]) {
    const r = runGit(cwd, args);
    if (r.ok) addLines(r.out);
  }

  return { ok: true, paths: [...paths].sort() };
}

export function changedTargetDeltas(rootDir: string, baseRef: string): {
  readonly ok: boolean;
  readonly deltas: readonly string[];
  readonly reason?: string;
} {
  const changed = changedPathsSince(rootDir, baseRef);
  if (!changed.ok) return { ok: false, deltas: [], reason: changed.reason };
  const absRoot = resolve(rootDir);
  const deltas = changed.paths.filter(
    (p) => (p === "target.delta.json" || p.endsWith("/target.delta.json")) && existsSync(join(absRoot, p)),
  );
  return { ok: true, deltas };
}
