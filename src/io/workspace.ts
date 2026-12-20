/**
 * Loads an estate workspace (manifests, wrangler configs, pooled AST pragma
 * scan, and git metadata) for CLI verbs.
 */

import { resolve } from "node:path";
import { PragmaCliError } from "../contracts/errors";
import type { LoadedManifest } from "../contracts/manifest-schema";
import {
  collectObjectRegistry,
  collectScanRoots,
  resolveEventOwner,
} from "../core/graph/read-scope";
import type { DescriptorRead } from "../core/events/descriptors";
import type { DoorDescriptorRead } from "../core/entrypoints/descriptor";
import type { CatalogueSet } from "../core/events/catalogue-set";
import type { ServiceWranglerConfig } from "../core/graph/wrangler-facts";
import { liftAllPragmas, type LiftedPragmas } from "../core/pragma/index";
import { createFileSource, scanPragmas } from "./ast-grep";
import { loadCatalogues, scanDescriptors, scanDoorDescriptors } from "./events";
import { getGitRepoSlug, getGitSha } from "./git";
import { loadManifests } from "./manifest";
import { loadWranglerConfigs, readWranglerOverrides } from "./wrangler";

export interface LoadedEstate {
  readonly rootDir: string;
  readonly manifests: readonly LoadedManifest[];
  readonly wranglers: readonly ServiceWranglerConfig[];
  readonly lifted: LiftedPragmas;
  readonly catalogues: CatalogueSet;
  readonly descriptors: DescriptorRead;
  /** Door descriptors (`defineEntrypoint`) read from code, with the ones that could not be read. */
  readonly doors: DoorDescriptorRead;
  readonly repo: string;
  readonly commitSha: string;
}

export interface LoadEstateOptions {
  readonly patternsConfig?: string;
  /** A JSON file of evaluated wrangler configs by service, relative to `rootDir`. */
  readonly wranglerJson?: string;
}

export function loadEstate(rootDir: string, options: LoadEstateOptions = {}): LoadedEstate {
  const absRoot = resolve(rootDir);
  const manifests = loadManifests(absRoot);
  if (manifests.length === 0) {
    throw new PragmaCliError({
      slug: "manifest-not-found",
      what: `no pragma.yaml or eris.yaml manifests found under ${absRoot}`,
      fix: "add a root pragma.yaml (or service pragma.yaml files with discover.paths)",
    });
  }
  const wranglers = loadWranglerConfigs(
    absRoot,
    manifests,
    options.wranglerJson ? readWranglerOverrides(resolve(absRoot, options.wranglerJson), options.wranglerJson) : undefined,
  );
  const scanRoots = collectScanRoots(manifests);
  const matches = scanPragmas({
    cwd: absRoot,
    paths: scanRoots,
    ...(options.patternsConfig ? { patternsConfig: options.patternsConfig } : {}),
  });
  const lifted = liftAllPragmas(matches, {
    source: createFileSource(absRoot),
    eventOwner: resolveEventOwner(manifests),
    objects: collectObjectRegistry(manifests),
  });
  const catalogues = loadCatalogues(absRoot, manifests);
  const descriptors = scanDescriptors(absRoot, scanRoots);
  const doors = scanDoorDescriptors(absRoot, scanRoots);
  const rootDoc = manifests.find((m) => m.isRoot);
  const repo = rootDoc?.manifest.repo?.github ?? getGitRepoSlug(absRoot) ?? "local";
  const commitSha = getGitSha(absRoot) ?? "0000000000000000000000000000000000000000";

  return { rootDir: absRoot, manifests, wranglers, lifted, catalogues, descriptors, doors, repo, commitSha };
}
