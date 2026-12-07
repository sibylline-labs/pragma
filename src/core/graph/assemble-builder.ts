/**
 * Graph accumulator helpers and pragma/wrangler edge projection passes
 * supporting `assembleGraph`. Pure (zero I/O).
 */

import type {
  CarriedObject,
  Declaration,
  Edge,
  EdgeType,
  Node,
  NodeKind,
} from "../../contracts/graph-schema";
import { kindFromSrn, queueSrn, serviceSrn } from "../../contracts/srn";
import type { LiftedPragmas } from "../pragma/index";
import { owningService, type ServiceScope } from "./read-scope";
import { logicalWranglerName, type ServiceWranglerConfig } from "./wrangler-facts";

function defaultNameFromSrn(id: string): string {
  const parts = id.split(":");
  const rest = parts.slice(2).join(":");
  return rest.split("/").at(-1) || rest || id;
}

export interface GraphBuilder {
  readonly nodes: Map<string, Node>;
  readonly edges: Map<string, Edge>;
  ensureNode(id: string, kindOverride?: NodeKind, nameOverride?: string): Node;
  addEdge(
    type: EdgeType,
    from: string,
    to: string,
    extra?: Partial<Omit<Edge, "id" | "type" | "from" | "to">>,
  ): Edge;
  makeDecl(repo: string, path: string, symbol?: string): Declaration;
}

export function createGraphBuilder(commitSha: string, derivedAt: string): GraphBuilder {
  const nodes = new Map<string, Node>();
  const edges = new Map<string, Edge>();

  const ensureNode = (id: string, kindOverride?: NodeKind, nameOverride?: string): Node => {
    const existing = nodes.get(id);
    if (existing) return existing;
    const kind = (kindOverride ?? (kindFromSrn(id) as NodeKind | null) ?? "resource") as NodeKind;
    const node: Node = {
      id,
      kind,
      name: nameOverride ?? defaultNameFromSrn(id),
      status: "active",
      // Both are required by graph ingest servers; callers raise provenance for authored nodes.
      authority: "git",
      provenance: "derived",
      declarations: [],
    };
    nodes.set(id, node);
    return node;
  };

  const addEdge = (
    type: EdgeType,
    from: string,
    to: string,
    extra: Partial<Omit<Edge, "id" | "type" | "from" | "to">> = {},
  ): Edge => {
    const id = `${type}:${from}->${to}`;
    const existing = edges.get(id);
    if (existing) {
      if (extra.declarations && extra.declarations.length > 0) {
        const seen = new Set(existing.declarations.map((d) => `${d.repo}\x00${d.path}\x00${d.symbol ?? ""}`));
        for (const d of extra.declarations) {
          const k = `${d.repo}\x00${d.path}\x00${d.symbol ?? ""}`;
          if (!seen.has(k)) {
            existing.declarations.push(d);
            seen.add(k);
          }
        }
      }
      if (extra.via && !existing.via) existing.via = extra.via;
      if (extra.contract && !existing.contract) existing.contract = extra.contract;
      if (extra.gated_by && !existing.gated_by) existing.gated_by = extra.gated_by;
      if (extra.carries && !existing.carries) existing.carries = extra.carries;
      return existing;
    }
    const edge: Edge = {
      id,
      type,
      from,
      to,
      declarations: extra.declarations ? [...extra.declarations] : [],
      ...(extra.via !== undefined ? { via: extra.via } : {}),
      ...(extra.gated_by !== undefined ? { gated_by: extra.gated_by } : {}),
      ...(extra.contract !== undefined ? { contract: extra.contract } : {}),
      ...(extra.carries !== undefined ? { carries: extra.carries } : {}),
      ...(extra.provenance !== undefined ? { provenance: extra.provenance } : {}),
      ...(extra.derived_from !== undefined ? { derived_from: extra.derived_from } : {}),
      ...(extra.metadata !== undefined ? { metadata: extra.metadata } : {}),
    };
    edges.set(id, edge);
    return edge;
  };

  const makeDecl = (repo: string, path: string, symbol?: string): Declaration => ({
    repo,
    path,
    ...(symbol ? { symbol } : {}),
    commit_sha: commitSha,
    derived_at: derivedAt,
  });

  return { nodes, edges, ensureNode, addEdge, makeDecl };
}

export function applyPragmaEdges(
  builder: GraphBuilder,
  lifted: LiftedPragmas,
  scopes: readonly ServiceScope[],
  defaultRepo: string,
): void {
  for (const seam of lifted.seams) {
    const svc = owningService(seam.file, scopes);
    if (!svc) continue;
    builder.ensureNode(seam.calls);
    const carries: CarriedObject[] | undefined = seam.carries
      ?.filter((c): c is { object: string; form: string } => c.object !== null)
      .map((c) => ({ object: c.object, form: c.form }));
    builder.addEdge("calls", serviceSrn(svc), seam.calls, {
      ...(seam.via ? { via: seam.via } : {}),
      ...(seam.gated_by !== undefined ? { gated_by: seam.gated_by } : {}),
      ...(seam.contract ? { contract: seam.contract } : {}),
      ...(carries && carries.length > 0 ? { carries } : {}),
      provenance: "authored",
      declarations: [builder.makeDecl(defaultRepo, seam.file, seam.symbol)],
    });
  }

  for (const u of lifted.uses) {
    const svc = owningService(u.file, scopes);
    if (!svc) continue;
    for (const target of u.uses) {
      builder.ensureNode(target);
      builder.addEdge("consumes", serviceSrn(svc), target, {
        provenance: "authored",
        declarations: [builder.makeDecl(defaultRepo, u.file, u.symbol)],
      });
    }
  }

  for (const e of lifted.emits) {
    const svc = owningService(e.file, scopes);
    if (!svc) continue;
    if (e.transport === "queue") {
      builder.ensureNode(e.queue, "resource");
      builder.addEdge("calls", serviceSrn(svc), e.queue, {
        via: "queue",
        provenance: "authored",
        declarations: [builder.makeDecl(defaultRepo, e.file, e.symbol)],
      });
    } else {
      for (const ev of e.emits) {
        builder.ensureNode(ev, "contract");
        builder.addEdge("provides", serviceSrn(svc), ev, {
          provenance: "authored",
          declarations: [builder.makeDecl(defaultRepo, e.file, e.symbol)],
        });
      }
    }
  }

  for (const q of lifted.queues) {
    const svc = owningService(q.file, scopes);
    if (!svc) continue;
    builder.ensureNode(q.queue, "resource");
    builder.addEdge(q.role === "producer" ? "calls" : "consumes", serviceSrn(svc), q.queue, {
      via: "queue",
      provenance: "authored",
      declarations: [builder.makeDecl(defaultRepo, q.file, q.symbol)],
    });
    if (q.dead_letter_queue) {
      builder.ensureNode(q.dead_letter_queue, "resource");
      builder.addEdge("calls", serviceSrn(svc), q.dead_letter_queue, {
        via: "queue",
        provenance: "authored",
        declarations: [builder.makeDecl(defaultRepo, q.file, q.symbol)],
      });
    }
  }
}

export function applyWranglerEdges(
  builder: GraphBuilder,
  wranglers: readonly ServiceWranglerConfig[],
): void {
  for (const cfg of wranglers) {
    const svcId = serviceSrn(cfg.service);
    builder.ensureNode(svcId, "service", cfg.service);
    for (const s of cfg.scopes) {
      for (const b of s.r2_buckets) {
        const id = `srn:resource:cloudflare/r2/${logicalWranglerName(b.bucket_name, cfg.envKeys)}`;
        builder.ensureNode(id, "resource");
        builder.addEdge("consumes", svcId, id, { via: "binding", provenance: "derived" });
      }
      for (const b of s.d1_databases) {
        const id = `srn:resource:cloudflare/d1/${logicalWranglerName(b.database_name, cfg.envKeys)}`;
        builder.ensureNode(id, "resource");
        builder.addEdge("consumes", svcId, id, { via: "binding", provenance: "derived" });
      }
      for (const b of s.kv_namespaces) {
        const id = `srn:resource:cloudflare/kv/${logicalWranglerName(b.binding, cfg.envKeys)}`;
        builder.ensureNode(id, "resource");
        builder.addEdge("consumes", svcId, id, { via: "binding", provenance: "derived" });
      }
      for (const b of s.services) {
        const target = serviceSrn(logicalWranglerName(b.service, cfg.envKeys));
        builder.ensureNode(target, "service");
        builder.addEdge("calls", svcId, target, { via: "binding", provenance: "derived" });
      }
      for (const b of s.queue_producers) {
        const id = queueSrn(logicalWranglerName(b.queue, cfg.envKeys));
        builder.ensureNode(id, "resource");
        builder.addEdge("calls", svcId, id, { via: "queue", provenance: "derived" });
      }
      for (const b of s.queue_consumers) {
        const id = queueSrn(logicalWranglerName(b.queue, cfg.envKeys));
        builder.ensureNode(id, "resource");
        builder.addEdge("consumes", svcId, id, { via: "queue", provenance: "derived" });
      }
    }
  }
}
