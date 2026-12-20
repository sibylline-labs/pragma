/**
 * Discovers and validates `pragma.yaml` (and backwards-compatible `eris.yaml`)
 * manifests under a repository root. Fails closed on malformed or ambiguous
 * manifests (e.g. both `pragma.yaml` and `eris.yaml` in one directory). Below a root
 * manifest, one that says `kind: root` starts an estate of its own, so the walk stops there.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { PragmaCliError } from "../contracts/errors";
import { PragmaManifestSchema, type LoadedManifest } from "../contracts/manifest-schema";
import { canonPath } from "../core/graph/read-scope";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".wrangler",
  "coverage",
]);

const MANIFEST_NAMES = new Set(["pragma.yaml", "eris.yaml"]);

/** Whether a manifest below the top one declares itself a root. An unreadable one is left to the loader to refuse. */
function isNestedRoot(absFile: string): boolean {
  try {
    const raw = parseYaml(readFileSync(absFile, "utf8")) as { kind?: unknown } | null;
    return raw?.kind === "root";
  } catch {
    return false;
  }
}

function walkManifests(root: string, dir: string, out: string[], hasOuterRoot = false): void {
  const entries = readdirSync(dir, { withFileTypes: true });
  const foundHere = entries.filter((e) => e.isFile() && MANIFEST_NAMES.has(e.name)).map((e) => e.name);
  if (foundHere.length > 1) {
    const relDir = canonPath(relative(root, dir)) || ".";
    throw new PragmaCliError({
      slug: "manifest-ambiguous",
      what: `directory \`${relDir}\` contains both pragma.yaml and eris.yaml`,
      fix: "keep a single manifest file per directory (pragma.yaml or eris.yaml)",
    });
  }
  if (foundHere.length === 1) {
    const abs = join(dir, foundHere[0]!);
    if (hasOuterRoot && isNestedRoot(abs)) return;
    out.push(canonPath(relative(root, abs)));
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.name.startsWith(".") && !SKIP_DIRS.has(entry.name)) {
      walkManifests(root, join(dir, entry.name), out, hasOuterRoot || (dir === root && foundHere.length === 1));
    }
  }
}

export function loadManifests(rootDir: string): LoadedManifest[] {
  const absRoot = resolve(rootDir);
  const files: string[] = [];
  walkManifests(absRoot, absRoot, files);
  files.sort();

  const loaded: LoadedManifest[] = [];
  for (const relFile of files) {
    const absFile = join(absRoot, relFile);
    let raw: unknown;
    try {
      raw = parseYaml(readFileSync(absFile, "utf8"));
    } catch (err) {
      throw new PragmaCliError({
        slug: "manifest-invalid",
        what: `failed to parse YAML in ${relFile}: ${(err as Error).message}`,
      });
    }
    const parsed = PragmaManifestSchema.safeParse(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      const at = first && first.path.length > 0 ? first.path.join(".") : "(root)";
      throw new PragmaCliError({
        slug: "manifest-invalid",
        what: `invalid manifest ${relFile} at ${at}: ${first?.message ?? "schema validation failed"}`,
      });
    }
    const dir = canonPath(dirname(relFile));
    const isRoot = dir === "" || parsed.data.kind === "root";
    loaded.push({ file: relFile, dir, isRoot, manifest: parsed.data });
  }
  return loaded;
}
