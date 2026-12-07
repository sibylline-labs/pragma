/**
 * Pure repo-relative path normalization and most-specific manifest ownership
 * (`discover.paths` owns; `discover.reads` reads without owning).
 */

import type { LoadedManifest } from "../../contracts/manifest-schema";
import type { ObjectRef } from "../pragma/acts";

/** Normalize any path to forward-slash repo-relative without leading `./` or trailing `/`. */
export function canonPath(raw: string): string {
  const s = raw.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  return s === "." ? "" : s;
}

/** True when `file` equals `scope` or sits strictly inside directory `scope`. */
export function pathInScope(file: string, scope: string): boolean {
  const f = canonPath(file);
  const s = canonPath(scope);
  if (s === "") return true;
  return f === s || f.startsWith(`${s}/`);
}

/** Resolve a manifest's `discover.paths` or `discover.reads` entry relative to the repo root. */
export function resolveDiscoverScope(manifestDir: string, entry: string): string {
  const dir = canonPath(manifestDir);
  const rel = canonPath(entry);
  if (dir === "" || rel.startsWith(`${dir}/`) || rel === dir) return rel;
  if (rel === "") return dir;
  return `${dir}/${rel}`;
}

export interface ServiceScope {
  readonly service: string;
  readonly isRoot: boolean;
  readonly ownedPaths: readonly string[];
  readonly readPaths: readonly string[];
}

export function buildServiceScopes(manifests: readonly LoadedManifest[]): ServiceScope[] {
  return manifests.map((m) => {
    const ownRaw = m.manifest.discover?.paths ?? [];
    const readRaw = m.manifest.discover?.reads ?? [];
    return {
      service: m.manifest.service,
      isRoot: m.isRoot,
      ownedPaths: ownRaw.map((p) => resolveDiscoverScope(m.dir, p)),
      readPaths: readRaw.map((p) => resolveDiscoverScope(m.dir, p)),
    };
  });
}

/**
 * Attribute a file to the service whose `discover.paths` entry is the MOST SPECIFIC
 * match (longest path wins; leaf beats root on tie). Returns null if unattributed.
 */
export function owningService(file: string, scopes: readonly ServiceScope[]): string | null {
  const target = canonPath(file);
  let best: { service: string; score: number; isRoot: boolean } | null = null;
  for (const s of scopes) {
    for (const p of s.ownedPaths) {
      if (!pathInScope(target, p)) continue;
      const score = p.length;
      if (
        best === null ||
        score > best.score ||
        (score === best.score && best.isRoot && !s.isRoot) ||
        (score === best.score && best.isRoot === s.isRoot && s.service < best.service)
      ) {
        best = { service: s.service, score, isRoot: s.isRoot };
      }
    }
  }
  return best?.service ?? null;
}

/** Every service whose `discover.reads` covers `file` (excluding its owner). */
export function readersOfFile(
  file: string,
  owner: string | null,
  scopes: readonly ServiceScope[],
): string[] {
  const target = canonPath(file);
  const readers = new Set<string>();
  for (const s of scopes) {
    if (s.service === owner) continue;
    if (s.readPaths.some((p) => pathInScope(target, p))) {
      readers.add(s.service);
    }
  }
  return [...readers].sort();
}

/** Union of all opted-in scan directories across all manifests (deduped, sorted). */
export function collectScanRoots(manifests: readonly LoadedManifest[]): string[] {
  const roots = new Set<string>();
  for (const m of manifests) {
    for (const p of m.manifest.discover?.paths ?? []) {
      roots.add(resolveDiscoverScope(m.dir, p) || ".");
    }
    for (const p of m.manifest.discover?.reads ?? []) {
      roots.add(resolveDiscoverScope(m.dir, p) || ".");
    }
  }
  return [...roots].sort();
}

export function collectObjectRegistry(manifests: readonly LoadedManifest[]): ObjectRef[] {
  const out: ObjectRef[] = [];
  for (const m of manifests) {
    for (const obj of m.manifest.discover?.objects ?? []) {
      out.push({ owner: m.manifest.service, name: obj.name });
    }
  }
  return out;
}

export function resolveEventOwner(manifests: readonly LoadedManifest[]): string | null {
  const owners = manifests
    .filter((m) => m.manifest.discover?.events !== undefined)
    .map((m) => m.manifest.service)
    .sort();
  return owners.length === 1 ? owners[0]! : null;
}
