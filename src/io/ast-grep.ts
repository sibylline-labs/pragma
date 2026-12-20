/**
 * Bounded `ast-grep` subprocess adapter and contained file reader for Python
 * `#` comment-run reassembly.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { PragmaCliError } from "../contracts/errors";
import { canonPath } from "../core/graph/read-scope";
import type { AstGrepMatch } from "../core/pragma/core";
import type { SourceReader } from "../core/pragma/key-python";

const DEFAULT_SCAN_TIMEOUT_MS = 60_000;
const MAX_SCAN_BUFFER_BYTES = 64 * 1024 * 1024;

/** Resolve the shipped `patterns/sgconfig.yml` relative to this package. */
export function defaultPatternsConfig(): string {
  return resolve(import.meta.dir, "../../patterns/sgconfig.yml");
}

function projectRawMatch(raw: Record<string, unknown>): AstGrepMatch | null {
  if (typeof raw.ruleId !== "string" || typeof raw.file !== "string") return null;
  const singleIn = (raw.metaVariables as { single?: Record<string, { text?: unknown }> } | undefined)?.single;
  let single: Record<string, { text?: string }> | undefined;
  if (singleIn && typeof singleIn === "object") {
    single = {};
    for (const [k, v] of Object.entries(singleIn)) {
      if (v && typeof v.text === "string") single[k] = { text: v.text };
    }
  }
  const range = raw.range as AstGrepMatch["range"] | undefined;
  return {
    ruleId: raw.ruleId,
    file: canonPath(raw.file),
    ...(typeof raw.text === "string" ? { text: raw.text } : {}),
    ...(range ? { range: { start: range.start, end: range.end } } : {}),
    ...(single ? { metaVariables: { single } } : {}),
  };
}

/** Stream-project `ast-grep scan --json=stream` (or JSON array) into slim `AstGrepMatch[]`. */
export function parseAstGrepStream(stdout: string): AstGrepMatch[] {
  const trimmed = stdout.trim();
  if (trimmed === "") return [];
  if (trimmed.startsWith("[")) {
    const arr = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(arr)) throw new Error("expected JSON array");
    return arr
      .filter((x): x is Record<string, unknown> => x !== null && typeof x === "object")
      .map(projectRawMatch)
      .filter((m): m is AstGrepMatch => m !== null);
  }
  const out: AstGrepMatch[] = [];
  for (const line of trimmed.split("\n")) {
    const clean = line.trim();
    if (clean === "") continue;
    const obj = JSON.parse(clean) as unknown;
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      const m = projectRawMatch(obj as Record<string, unknown>);
      if (m) out.push(m);
    }
  }
  return out;
}

/**
 * One match per site. `ast-grep` scans a file once per requested path that covers it, so a root
 * `apps` beside a leaf `apps/web` reports every site in the leaf twice.
 */
export function uniqueMatches(matches: readonly AstGrepMatch[]): AstGrepMatch[] {
  const seen = new Set<string>();
  return matches.filter((m) => {
    const key = JSON.stringify([m.ruleId, m.file, m.range ?? m.text ?? ""]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export interface ScanPragmasOptions {
  readonly cwd: string;
  readonly paths: readonly string[];
  readonly patternsConfig?: string;
  readonly timeoutMs?: number;
}

export function ensureAstGrepAvailable(): void {
  if (Bun.which("ast-grep") === null) {
    throw new PragmaCliError({
      slug: "scanner-missing",
      what: "`ast-grep` was not found on PATH; refusing to lint or render a graph without AST scanning",
      fix: "install ast-grep (https://ast-grep.github.io/guide/quick-start.html#installation) and ensure `ast-grep` is on PATH",
    });
  }
}

/** Run one pooled `ast-grep scan` across the requested paths under `cwd`. */
export function scanPragmas(options: ScanPragmasOptions): AstGrepMatch[] {
  ensureAstGrepAvailable();
  const existingPaths = options.paths
    .map((p) => (p === "" ? "." : p))
    .filter((p) => existsSync(resolve(options.cwd, p)));
  if (existingPaths.length === 0) return [];

  const cfg = options.patternsConfig ?? defaultPatternsConfig();
  const res = spawnSync(
    "ast-grep",
    ["scan", "-c", cfg, "--off=unused-suppression", "--json=stream", ...existingPaths],
    {
      cwd: options.cwd,
      encoding: "utf8",
      timeout: options.timeoutMs ?? DEFAULT_SCAN_TIMEOUT_MS,
      maxBuffer: MAX_SCAN_BUFFER_BYTES,
    },
  );
  if (res.error) {
    throw new PragmaCliError({
      slug: "scanner-failed",
      what: `ast-grep failed to run: ${res.error.message}`,
      fix: "verify ast-grep works on this machine and retry",
    });
  }
  if ((res.status ?? 1) !== 0) {
    const detail = (res.stderr ?? "").trim().split("\n").slice(-3).join(" | ");
    throw new PragmaCliError({
      slug: "scanner-failed",
      what: `ast-grep exited ${res.status}: ${detail || "unknown scanner error"}`,
    });
  }
  try {
    return uniqueMatches(parseAstGrepStream(res.stdout ?? ""));
  } catch (err) {
    throw new PragmaCliError({
      slug: "scanner-failed",
      what: `ast-grep produced unreadable JSON stream: ${(err as Error).message}`,
    });
  }
}

function withinRoot(root: string, abs: string): boolean {
  const back = relative(root, abs);
  return back !== "" && back !== ".." && !back.startsWith(`..${sep}`) && !isAbsolute(back);
}

/** Memoized file reader strictly confined inside `rootDir` (via `realpathSync`). */
export function createFileSource(rootDir: string): SourceReader {
  const cache = new Map<string, string | null>();
  let realRoot: string | null | undefined;
  const getRoot = (): string | null => {
    if (realRoot !== undefined) return realRoot;
    try {
      realRoot = realpathSync(rootDir);
    } catch {
      realRoot = null;
    }
    return realRoot;
  };
  return (relPath: string): string | null => {
    if (cache.has(relPath)) return cache.get(relPath)!;
    const root = getRoot();
    if (!root) {
      cache.set(relPath, null);
      return null;
    }
    let result: string | null = null;
    try {
      const target = realpathSync(join(root, relPath));
      if (withinRoot(root, target)) result = readFileSync(target, "utf8");
    } catch {
      result = null;
    }
    cache.set(relPath, result);
    return result;
  };
}
