/**
 * Reads the event-flow inputs from disk: every `discover.kinds` catalogue (through the
 * repo-bounded file source) and every descriptor call in TypeScript under the scan roots.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { LoadedManifest } from "../contracts/manifest-schema";
import { readEventDescriptors, mayHoldDescriptor, type DescriptorRead } from "../core/events/descriptors";
import { resolveCatalogues, type CatalogueSet, type KindsDeclaration } from "../core/events/catalogue-set";
import { canonPath } from "../core/graph/read-scope";
import { createFileSource } from "./ast-grep";

const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".next", ".turbo", ".wrangler", "coverage", ".venv", "venv"]);
const TS_FILE = /\.(?:ts|tsx|mts|cts)$/;

export function kindsDeclarations(manifests: readonly LoadedManifest[]): KindsDeclaration[] {
  return manifests.flatMap((m) => {
    const kinds = m.manifest.discover?.kinds;
    return kinds === undefined ? [] : [{ service: m.manifest.service, manifest: m.file, kinds }];
  });
}

export function loadCatalogues(rootDir: string, manifests: readonly LoadedManifest[]): CatalogueSet {
  return resolveCatalogues(kindsDeclarations(manifests), createFileSource(rootDir));
}

function walk(root: string, abs: string, out: string[]): void {
  let st;
  try {
    st = statSync(abs);
  } catch {
    return;
  }
  if (st.isFile()) {
    if (TS_FILE.test(abs) && !abs.endsWith(".d.ts")) out.push(abs);
    return;
  }
  if (!st.isDirectory()) return;
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
    walk(root, join(abs, e.name), out);
  }
}

export function scanDescriptors(rootDir: string, scanRoots: readonly string[]): DescriptorRead {
  const files = new Set<string>();
  for (const r of scanRoots) {
    const found: string[] = [];
    walk(rootDir, join(rootDir, r), found);
    for (const f of found) files.add(f);
  }
  const descriptors: DescriptorRead["descriptors"] = [];
  const errors: DescriptorRead["errors"] = [];
  for (const abs of [...files].sort()) {
    const text = readFileSync(abs, "utf8");
    if (!mayHoldDescriptor(text)) continue;
    const read = readEventDescriptors(text, canonPath(relative(rootDir, abs)));
    descriptors.push(...read.descriptors);
    errors.push(...read.errors);
  }
  return { descriptors, errors };
}
