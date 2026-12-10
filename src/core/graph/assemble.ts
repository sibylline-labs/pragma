/**
 * Pure code-derived architecture graph assembler (`GraphIngest` 0.8.0).
 * Combines manifests, pragma-wins config keys, pragma seams, and wrangler facts.
 */

import { compareCodepoints } from "../../contracts/errors";
import {
  SCHEMA_VERSION,
  type EnvMapping,
  type GraphIngest,
} from "../../contracts/graph-schema";
import type { LoadedManifest, ManifestKeyMeta } from "../../contracts/manifest-schema";
import { configKeySrn, serviceSrn } from "../../contracts/srn";
import type { KeyEntry } from "../pragma/key";
import type { LiftedPragmas } from "../pragma/index";
import type { EventDescriptor } from "../events/descriptors";
import type { CatalogueSet } from "../events/catalogue-set";
import { collectFlowSites, deriveEventGraph } from "../events/flows";
import { applyEventGraph, applyPragmaEdges, applyWranglerEdges, createGraphBuilder } from "./assemble-builder";
import { buildServiceScopes, owningService, readersOfFile } from "./read-scope";
import type { ServiceWranglerConfig } from "./wrangler-facts";
import type { DoorSite } from "../entrypoints/types";
import { resolveDoors } from "../entrypoints/doors";
import { applyEntrypointGraph } from "../entrypoints/graph";

export interface AssembleGraphInput {
  readonly manifests: readonly LoadedManifest[];
  readonly lifted: LiftedPragmas;
  readonly wranglers?: readonly ServiceWranglerConfig[];
  /** Event catalogues per transport (`discover.kinds`). */
  readonly catalogues?: CatalogueSet;
  /** Declarative producer and consumer descriptors read from code. */
  readonly descriptors?: readonly EventDescriptor[];
  /** Door descriptors read from code (`defineEntrypoint`); `@pragma:entry` doors come from `lifted`. */
  readonly doors?: readonly DoorSite[];
  readonly repo?: string;
  readonly commitSha?: string;
  readonly source?: string;
  readonly generatedAt?: string;
}

interface MergedKey {
  readonly name: string;
  readonly type: "secret" | "plain" | "tf" | undefined;
  readonly srn: string | undefined;
  readonly description: string | undefined;
  readonly consumedBy: readonly string[] | undefined;
  readonly sites: readonly KeyEntry[];
}

function mergeKey(
  name: string,
  manifest: ManifestKeyMeta | undefined,
  sites: readonly KeyEntry[],
): MergedKey {
  const first = sites[0];
  const mConsumed =
    manifest?.consumed_by === undefined
      ? undefined
      : Array.isArray(manifest.consumed_by)
        ? manifest.consumed_by
        : [manifest.consumed_by];
  return {
    name,
    type: first?.type ?? manifest?.type,
    srn: first?.srn ?? manifest?.srn,
    description: manifest?.description,
    consumedBy: first?.consumed_by !== undefined ? first.consumed_by : mConsumed,
    sites,
  };
}

export function assembleGraph(input: AssembleGraphInput): GraphIngest {
  const now = input.generatedAt ?? new Date().toISOString();
  const sha = input.commitSha ?? "0000000000000000000000000000000000000000";
  const rootDoc = input.manifests.find((m) => m.isRoot);
  const leaves = input.manifests.filter((m) => !m.isRoot);
  const defaultRepo = input.repo ?? rootDoc?.manifest.repo?.github ?? "local";
  const scopes = buildServiceScopes(input.manifests);
  const builder = createGraphBuilder(sha, now);
  const envMappings: EnvMapping[] = [];

  for (const doc of input.manifests) {
    const repo = doc.manifest.repo?.github ?? defaultRepo;
    const svcId = serviceSrn(doc.manifest.service);
    const node = builder.ensureNode(svcId, "service", doc.manifest.service);
    node.provenance = "authored";
    if (doc.manifest.description) node.description = doc.manifest.description;
    if (doc.manifest.governance?.owner) node.owner = doc.manifest.governance.owner;
    if (doc.manifest.governance?.tier) node.tier = doc.manifest.governance.tier;
    if (doc.manifest.governance?.security_relevant !== undefined) {
      node.security_relevant = doc.manifest.governance.security_relevant;
    }
    node.declarations.push(builder.makeDecl(repo, doc.file));

    if (!doc.isRoot && rootDoc) {
      builder.addEdge("inherits", svcId, serviceSrn(rootDoc.manifest.service), { provenance: "derived" });
    }
    for (const [envName, envCfg] of Object.entries(doc.manifest.envs ?? {})) {
      envMappings.push({
        service: doc.manifest.service,
        env: envName,
        ...(envCfg.target ? { target: envCfg.target } : {}),
        ...(envCfg.wrangler_env ? { wrangler_env: envCfg.wrangler_env } : {}),
        ...(envCfg.wrangler_config ? { wrangler_config: envCfg.wrangler_config } : {}),
      });
    }
    for (const p of doc.manifest.provides ?? []) {
      builder.ensureNode(p.srn);
      builder.addEdge("provides", svcId, p.srn, {
        provenance: "authored",
        declarations: [builder.makeDecl(repo, p.path)],
      });
    }
    for (const obj of doc.manifest.discover?.objects ?? []) {
      const objId = `srn:contract:${doc.manifest.service}/object/${obj.name}`;
      builder.ensureNode(objId, "contract", obj.name);
      builder.addEdge("provides", svcId, objId, { provenance: "authored" });
    }
    if (!doc.isRoot || leaves.length === 0) {
      for (const call of doc.manifest.seams?.calls ?? []) {
        builder.ensureNode(call.srn);
        const gated =
          call.gated_by === undefined || call.gated_by === null
            ? undefined
            : Array.isArray(call.gated_by)
              ? call.gated_by
              : [call.gated_by];
        builder.addEdge("calls", svcId, call.srn, {
          via: call.via,
          ...(gated !== undefined ? { gated_by: gated } : {}),
          ...(call.contract ? { contract: call.contract } : {}),
          provenance: "authored",
          declarations: [builder.makeDecl(repo, doc.file)],
        });
      }
      for (const c of doc.manifest.seams?.consumes ?? []) {
        builder.ensureNode(c.srn);
        builder.addEdge("consumes", svcId, c.srn, {
          provenance: "authored",
          declarations: [builder.makeDecl(repo, doc.file)],
        });
      }
    }
  }

  const keysBySvc = new Map<string, Map<string, KeyEntry[]>>();
  for (const k of input.lifted.keys) {
    const svc = owningService(k.file, scopes);
    if (!svc) continue;
    const byKey = keysBySvc.get(svc) ?? new Map<string, KeyEntry[]>();
    const list = byKey.get(k.key) ?? [];
    list.push(k);
    byKey.set(k.key, list);
    keysBySvc.set(svc, byKey);
  }

  const rootServiceName = rootDoc?.manifest.service;
  const effectiveBySvc = new Map<string, MergedKey[]>();
  for (const doc of input.manifests) {
    const svc = doc.manifest.service;
    const pragmaMap = keysBySvc.get(svc) ?? new Map<string, KeyEntry[]>();
    const names = new Set([...Object.keys(doc.manifest.keys ?? {}), ...pragmaMap.keys()]);
    const merged: MergedKey[] = [];
    for (const name of [...names].sort(compareCodepoints)) {
      merged.push(mergeKey(name, doc.manifest.keys?.[name], pragmaMap.get(name) ?? []));
    }
    effectiveBySvc.set(svc, merged);
  }

  const heldKeys = new Map<string, Set<string>>();
  const rootKeyNames = rootServiceName ? (effectiveBySvc.get(rootServiceName) ?? []).map((k) => k.name) : [];
  for (const doc of input.manifests) {
    const set = new Set<string>((effectiveBySvc.get(doc.manifest.service) ?? []).map((k) => k.name));
    if (!doc.isRoot) {
      for (const rk of rootKeyNames) set.add(rk);
      for (const ex of doc.manifest.exclude_keys ?? []) set.add(ex);
    }
    heldKeys.set(doc.manifest.service, set);
  }

  for (const doc of input.manifests) {
    const repo = doc.manifest.repo?.github ?? defaultRepo;
    const svc = doc.manifest.service;
    for (const key of effectiveBySvc.get(svc) ?? []) {
      const ckId = configKeySrn(svc, key.name);
      const ck = builder.ensureNode(ckId, "config_key", key.name);
      ck.provenance = key.sites.length > 0 ? "authored" : "stamped";
      if (key.type) ck.key_type = key.type;
      if (key.description) ck.description = key.description;
      for (const site of key.sites) ck.declarations.push(builder.makeDecl(repo, site.file, site.symbol));
      if (key.srn) {
        builder.ensureNode(key.srn);
        builder.addEdge("consumes", ckId, key.srn, { provenance: "authored" });
      }
      if (key.consumedBy !== undefined) {
        for (const consumer of key.consumedBy) {
          builder.ensureNode(consumer);
          builder.addEdge("consumes", consumer, ckId, { provenance: "authored" });
        }
      } else if (key.type === "secret") {
        if (!doc.isRoot || leaves.length === 0) {
          builder.addEdge("consumes", serviceSrn(svc), ckId, { provenance: "derived" });
        }
      } else {
        const targets =
          doc.isRoot && leaves.length > 0
            ? leaves.filter((l) => !(l.manifest.exclude_keys ?? []).includes(key.name)).map((l) => l.manifest.service)
            : [svc];
        for (const target of targets) {
          builder.addEdge("consumes", serviceSrn(target), ckId, { provenance: "derived" });
        }
        for (const site of key.sites) {
          for (const reader of readersOfFile(site.file, svc, scopes)) {
            if (!heldKeys.get(reader)?.has(key.name)) {
              builder.addEdge("consumes", serviceSrn(reader), ckId, { provenance: "derived" });
            }
          }
        }
      }
    }
  }

  applyPragmaEdges(builder, input.lifted, scopes, defaultRepo);
  applyWranglerEdges(builder, input.wranglers ?? []);
  const sites = collectFlowSites(input.lifted, input.descriptors ?? [], (f) => owningService(f, scopes));
  applyEventGraph(builder, deriveEventGraph(input.catalogues ?? { catalogues: [], failures: [] }, sites), defaultRepo);

  const owner = (f: string) => owningService(f, scopes);
  applyEntrypointGraph(builder, resolveDoors([...(input.doors ?? []), ...input.lifted.entries], owner, input.wranglers ?? []).doors, defaultRepo);

  const byId = (a: { id: string }, b: { id: string }) => compareCodepoints(a.id, b.id);
  return {
    schema_version: SCHEMA_VERSION,
    source: input.source ?? `pragma-${defaultRepo}`,
    generated_at: now,
    nodes: [...builder.nodes.values()].sort(byId),
    edges: [...builder.edges.values()].sort(byId),
    ...(envMappings.length > 0 ? { env_mappings: envMappings } : {}),
    observations: [],
    verdicts: [],
    bindings: [],
    proposals: [],
    probe_definitions: [],
  };
}
