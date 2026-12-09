/**
 * Declarative bounded-context boundary policy engine (`pragma check`).
 * Evaluates both live code graphs (`mode: "code"`) and applied target deltas
 * (`mode: "target"`). Pure (zero I/O).
 */

import { compareCodepoints, type BoundaryRule } from "../../contracts/errors";
import type { BoundaryPolicy } from "../../contracts/policy-schema";
import { parseConfigKeySrn } from "../../contracts/srn";

export interface BoundaryGraphNode {
  readonly id: string;
  readonly kind: string;
}

export interface BoundaryGraphEdge {
  readonly type: string;
  readonly from: string;
  readonly to: string;
}

export interface BoundaryGraph {
  readonly nodes: readonly BoundaryGraphNode[];
  readonly edges: readonly BoundaryGraphEdge[];
}

export interface BoundaryFinding {
  readonly rule: BoundaryRule;
  readonly subject: string;
  readonly message: string;
}

export interface BoundaryCheckOptions {
  readonly mode: "code" | "target";
}

const SERVICE_PREFIX = "srn:service:";
const CONFIG_PREFIX = "srn:config:";
const RESOURCE_PREFIX = "srn:resource:";

/** Narrow a parsed GraphIngest document to the structural fields boundary rules read. */
export function parseBoundaryGraph(raw: unknown): BoundaryGraph {
  const doc = raw as { nodes?: unknown; edges?: unknown } | null;
  if (doc === null || typeof doc !== "object" || !Array.isArray(doc.nodes) || !Array.isArray(doc.edges)) {
    throw new Error("not a GraphIngest document (missing nodes[] or edges[])");
  }
  const str = (v: unknown): v is string => typeof v === "string";
  const nodes = doc.nodes.flatMap((n: { id?: unknown; kind?: unknown }) =>
    str(n?.id) && str(n?.kind) ? [{ id: n.id, kind: n.kind }] : [],
  );
  const edges = doc.edges.flatMap((e: { type?: unknown; from?: unknown; to?: unknown }) =>
    str(e?.type) && str(e?.from) && str(e?.to) ? [{ type: e.type, from: e.from, to: e.to }] : [],
  );
  return { nodes, edges };
}

/** Segment-boundary prefix match so `"aws"` ignores `"aws/..."` without ignoring `"awsome/..."`. */
function isIgnoredResource(resourceLocator: string, prefixes: readonly string[]): boolean {
  for (const raw of prefixes) {
    const clean = raw.replace(/\/+$/, "");
    if (clean === "") continue;
    if (resourceLocator === clean || resourceLocator.startsWith(`${clean}/`)) return true;
  }
  return false;
}

function vendorOf(id: string, ignoredPrefixes: readonly string[]): string | undefined {
  if (!id.startsWith(RESOURCE_PREFIX)) return undefined;
  const locator = id.slice(RESOURCE_PREFIX.length);
  return isIgnoredResource(locator, ignoredPrefixes) ? undefined : locator;
}

function vendorReach(graph: BoundaryGraph, ignoredPrefixes: readonly string[]): Map<string, Set<string>> {
  const reach = new Map<string, Set<string>>();
  for (const e of graph.edges) {
    const vendor = vendorOf(e.to, ignoredPrefixes);
    if (vendor === undefined) continue;
    let service: string | undefined;
    if ((e.type === "calls" || e.type === "consumes") && e.from.startsWith(SERVICE_PREFIX)) {
      service = e.from.slice(SERVICE_PREFIX.length);
    } else if (e.type === "consumes") {
      service = parseConfigKeySrn(e.from)?.[0];
    }
    if (service === undefined) continue;
    const set = reach.get(service) ?? new Set<string>();
    set.add(vendor);
    reach.set(service, set);
  }
  return reach;
}

function ownerOf(id: string): string | undefined {
  return id.startsWith(SERVICE_PREFIX) ? id.slice(SERVICE_PREFIX.length) : parseConfigKeySrn(id)?.[0];
}

function isolatedCalls(graph: BoundaryGraph, policy: BoundaryPolicy): BoundaryFinding[] {
  const findings: BoundaryFinding[] = [];
  for (const e of graph.edges) {
    if (e.type !== "calls" && e.type !== "consumes") continue;
    const keyToReader =
      e.type === "consumes" && parseConfigKeySrn(e.from) !== undefined && e.to.startsWith(SERVICE_PREFIX);
    const reader = keyToReader
      ? e.to.slice(SERVICE_PREFIX.length)
      : e.from.startsWith(SERVICE_PREFIX)
        ? e.from.slice(SERVICE_PREFIX.length)
        : undefined;
    const target = ownerOf(keyToReader ? e.from : e.to);
    if (reader === undefined || target === undefined || !Object.hasOwn(policy.services, reader)) continue;
    if (!(policy.services[reader]!.isolatedFrom ?? []).includes(target)) continue;
    findings.push({
      rule: "isolated-call",
      subject: `${e.from} -> ${e.to}`,
      message: `${reader} must not reach ${target} (declared in isolatedFrom); decouple via push or queue`,
    });
  }
  return findings;
}

const EVENT_PREFIX = "srn:event:";

/** `srn:event:<owner>/<kind>` -> `<kind>`. */
const eventKind = (id: string): string => id.slice(id.indexOf("/") + 1);

/** An allowlist entry names a kind (`member.left@1`, or bare `member.left` for any version) or a full SRN. */
function eventAllowed(list: readonly string[], id: string): boolean {
  const kind = eventKind(id);
  const name = kind.replace(/@[0-9]+$/, "");
  return list.some((e) => e === id || e === kind || e === name);
}

function eventEdges(graph: BoundaryGraph, policy: BoundaryPolicy, mode: "code" | "target"): BoundaryFinding[] {
  const findings: BoundaryFinding[] = [];
  const seen = new Map<string, { emits: Set<string>; consumes: Set<string> }>();
  for (const e of graph.edges) {
    if ((e.type !== "emits" && e.type !== "consumes") || !e.to.startsWith(EVENT_PREFIX) || !e.from.startsWith(SERVICE_PREFIX)) continue;
    const service = e.from.slice(SERVICE_PREFIX.length);
    const row = Object.hasOwn(policy.services, service) ? policy.services[service]!.events : undefined;
    const dir = e.type === "emits" ? "emits" : "consumes";
    const s = seen.get(service) ?? { emits: new Set<string>(), consumes: new Set<string>() };
    s[dir].add(e.to);
    seen.set(service, s);
    const list = row?.[dir];
    if (list === undefined || eventAllowed(list, e.to)) continue;
    findings.push({
      rule: "event-edge",
      subject: `${e.from} -> ${e.to}`,
      message: `${service} ${dir === "emits" ? "emits" : "consumes"} ${eventKind(e.to)}, which its policy row does not list under events.${dir}`,
    });
  }
  if (mode === "code") {
    for (const [service, row] of Object.entries(policy.services).sort(([a], [b]) => compareCodepoints(a, b))) {
      for (const dir of ["emits", "consumes"] as const) {
        for (const entry of row.events?.[dir] ?? []) {
          const ids = [...(seen.get(service)?.[dir] ?? [])];
          if (ids.some((id) => eventAllowed([entry], id))) continue;
          findings.push({
            rule: "stale-allow",
            subject: `${service} -> ${entry}`,
            message: `${service} no longer ${dir === "emits" ? "emits" : "consumes"} ${entry}; remove it from events.${dir}`,
          });
        }
      }
    }
  }
  return findings;
}

export function checkGraph(
  graph: BoundaryGraph,
  policy: BoundaryPolicy,
  options: BoundaryCheckOptions,
): BoundaryFinding[] {
  const findings: BoundaryFinding[] = [];
  const keysSeen = new Set<string>();

  const held = new Map<string, Set<string>>();
  const hold = (service: string, keyId: string) => {
    if (!Object.hasOwn(policy.edgeKeys, service)) return;
    const set = held.get(service) ?? new Set<string>();
    set.add(keyId);
    held.set(service, set);
  };

  for (const n of graph.nodes) {
    if (n.kind !== "config_key") continue;
    const parts = parseConfigKeySrn(n.id);
    if (!parts) continue;
    keysSeen.add(`${parts[0]}/${parts[1]}`);
    hold(parts[0], n.id);
  }
  for (const e of graph.edges) {
    if (e.type !== "consumes") continue;
    if (parseConfigKeySrn(e.from) !== undefined && e.to.startsWith(SERVICE_PREFIX)) {
      hold(e.to.slice(SERVICE_PREFIX.length), e.from);
    }
    if (parseConfigKeySrn(e.to) !== undefined && e.from.startsWith(SERVICE_PREFIX)) {
      hold(e.from.slice(SERVICE_PREFIX.length), e.to);
    }
  }

  for (const [service, keyIds] of [...held.entries()].sort(([a], [b]) => compareCodepoints(a, b))) {
    const allowed = policy.edgeKeys[service]!;
    for (const keyId of [...keyIds].sort(compareCodepoints)) {
      const [owner, key] = parseConfigKeySrn(keyId)!;
      if (owner === service && Object.hasOwn(allowed, key)) continue;
      findings.push({
        rule: "edge-key",
        subject: owner === service ? keyId : `${SERVICE_PREFIX}${service} -> ${keyId}`,
        message: `${key} on ${service} is not allowlisted in edgeKeys for ${service}`,
      });
    }
  }

  const reach = vendorReach(graph, policy.ignoreResourcePrefixes);
  for (const [service, vendors] of [...reach.entries()].sort(([a], [b]) => compareCodepoints(a, b))) {
    const known = Object.hasOwn(policy.services, service) ? policy.services[service] : undefined;
    if (!known) continue;
    for (const vendor of [...vendors].sort(compareCodepoints)) {
      if (!known.vendors.includes(vendor)) {
        findings.push({
          rule: "vendor-edge",
          subject: `${SERVICE_PREFIX}${service} -> ${RESOURCE_PREFIX}${vendor}`,
          message: `${service} (${known.context}) reaches undeclared vendor ${vendor}; isolate it or update the boundary policy`,
        });
      }
    }
  }

  findings.push(...isolatedCalls(graph, policy));
  findings.push(...eventEdges(graph, policy, options.mode));

  if (options.mode === "code") {
    const services = new Set(
      graph.nodes
        .filter((n) => n.kind === "service" && n.id.startsWith(SERVICE_PREFIX))
        .map((n) => n.id.slice(SERVICE_PREFIX.length)),
    );
    for (const service of [...services].sort(compareCodepoints)) {
      if (service !== policy.rootService && !Object.hasOwn(policy.services, service)) {
        findings.push({
          rule: "unknown-service",
          subject: `${SERVICE_PREFIX}${service}`,
          message: `${service} is not listed in the boundary policy; add its row with context and allowed vendors`,
        });
      }
    }
    for (const service of Object.keys(policy.services).sort(compareCodepoints)) {
      const row = policy.services[service]!;
      if (row.planned !== undefined) {
        if (services.has(service)) {
          findings.push({
            rule: "planned-present",
            subject: `${SERVICE_PREFIX}${service}`,
            message: `${service} is now present in the code graph; remove \`planned: "${row.planned}"\` from its policy row`,
          });
        }
        continue;
      }
      if (!services.has(service)) {
        findings.push({
          rule: "stale-allow",
          subject: `${SERVICE_PREFIX}${service}`,
          message: `${service} is absent from the code graph; delete its policy row`,
        });
        continue;
      }
      const has = reach.get(service) ?? new Set<string>();
      for (const vendor of row.vendors) {
        if (!has.has(vendor)) {
          findings.push({
            rule: "stale-allow",
            subject: `${service} -> ${vendor}`,
            message: `${service} no longer reaches ${vendor}; remove it from its policy row`,
          });
        }
      }
    }
    for (const [service, keys] of Object.entries(policy.edgeKeys).sort(([a], [b]) => compareCodepoints(a, b))) {
      for (const key of Object.keys(keys).sort(compareCodepoints)) {
        if (!keysSeen.has(`${service}/${key}`)) {
          findings.push({
            rule: "stale-allow",
            subject: `${CONFIG_PREFIX}${service}/${key}`,
            message: `${key} is no longer on ${service}; remove it from edgeKeys`,
          });
        }
      }
    }
  }

  return findings;
}
