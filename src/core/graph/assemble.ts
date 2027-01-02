/**
 * Graph assembler for pragma 1.0.0-alpha1.
 * Merges modular clients onto one `calls` edge per `(from, to)`, draws forward
 * `queue -> consumer` and `cron -> door` edges, propagates derived `trust_anchors`,
 * and produces a deterministic `GraphV1`. Zero I/O.
 */

import { compareCodepoints } from "../../contracts/errors";
import {
  applyAnchorObservations,
  baseObjectSrn,
  collectAnchorLeaves,
  displayNameOfSrn,
  GraphV1Schema,
  isCronResSrn,
  isQueueResSrn,
  normalizeAnchorExpr,
  objectStateOf,
  SCHEMA_VERSION_V1,
  srnOwner,
  srnVersionOf,
  stripSrnVersion,
  svcSrn,
  type GraphV1,
  type TrustAnchorExpr,
  type V1AnchorObservation,
  type V1CallEdge,
  type V1Declaration,
  type V1Edge,
  type V1Finding,
  type V1KnownVia,
  type V1Node,
  type V1ObjectStateDef,
  type V1Observations,
  type V1ReadEdge,
  type V1Transition,
} from "../../contracts/index";
import { deriveClientVia, resolveServiceInfra } from "../parse/infra";
import type { ParsedClientDecl, ParsedWorkspaceV1 } from "../parse/ir";
import { ensureNode, mergeGuards, mergeRefusals, sortDecls, sortUnique } from "./assemble-helpers";
import { applyLeafToNode, declaredAnchors, seedDeclaredAnchors } from "./declared-anchors";
import { computeStateAnchors, propagateCallAnchors } from "./propagate";
import { collectStateOwnerConflicts, pinConflictedOwners, stateOwnerConflictFindings, type StateOwnerConflict } from "./state-owners";

export interface AssembleOptions {
  readonly observations?: V1Observations;
  readonly generatedAt?: string;
}

export interface AssembledV1 {
  readonly graph: GraphV1;
  readonly stateAnchors: ReadonlyMap<string, TrustAnchorExpr | null>;
  readonly estateReadTargets: ReadonlySet<string>;
  readonly assemblyFindings: readonly V1Finding[];
  /** States declared with more than one owner, keyed `<object srn>#<state>`. */
  readonly stateOwnerConflicts: ReadonlyMap<string, StateOwnerConflict>;
}

export function assembleV1Graph(workspace: ParsedWorkspaceV1, opts: AssembleOptions = {}): AssembledV1 {
  const obsMap = new Map<string, V1AnchorObservation>();
  for (const a of opts.observations?.anchors ?? []) obsMap.set(a.srn, a);

  const nodes = new Map<string, V1Node>();
  const assemblyFindings: V1Finding[] = [];
  for (const svc of workspace.services) ensureNode(nodes, svcSrn(svc), "derived");

  const readMap = new Map<string, V1ReadEdge>();
  const estateReadTargets = new Set<string>();
  for (const r of workspace.reads) {
    ensureNode(nodes, r.from, "derived");
    ensureNode(nodes, r.to, "authored");
    estateReadTargets.add(r.to);
    const id = `reads:${r.from}->${r.to}`;
    const decl: V1Declaration = { path: r.file, line: r.line, symbol: r.symbol, primitive: "@pragma:key" };
    const prev = readMap.get(id);
    readMap.set(
      id,
      prev
        ? { ...prev, ...(prev.required || r.required ? { required: true } : {}), declarations: sortDecls([...prev.declarations, decl]) }
        : { id, type: "reads", from: r.from, to: r.to, ...(r.required !== undefined ? { required: r.required } : {}), declarations: [decl], provenance: "authored" },
    );
  }

  for (const obj of workspace.objects) {
    const base = baseObjectSrn(obj.id) ?? obj.id;
    const node = ensureNode(nodes, base, "authored");
    if (!node) continue;
    const decl: V1Declaration = { path: obj.file, line: obj.line, symbol: obj.symbol, primitive: "defineObject" };
    const version = obj.version ?? srnVersionOf(obj.id) ?? node.version;
    nodes.set(base, {
      ...node, provenance: "authored", states: { ...(node.states ?? {}), ...obj.states },
      ...(obj.order ? { order: [...obj.order] } : node.order ? { order: node.order } : {}),
      ...(obj.alias ? { alias: obj.alias } : node.alias ? { alias: node.alias } : {}),
      ...(obj.derived_from ? { derived_from: sortUnique([...(node.derived_from ?? []), ...obj.derived_from]) } : {}),
      ...(version ? { version } : {}),
      declarations: sortDecls([...node.declarations, decl]),
    });
  }
  for (const entry of workspace.typeIndex.allEntries()) {
    if (entry.kind === "obj") {
      const base = baseObjectSrn(entry.srn) ?? entry.srn;
      const st = objectStateOf(entry.srn);
      const node = ensureNode(nodes, base, "authored");
      if (!node) continue;
      const states: Record<string, V1ObjectStateDef> = { ...(node.states ?? {}) };
      if (st && entry.stateKind) {
        states[st] = {
          kind: entry.stateKind,
          ...(entry.owner ? { owner: entry.owner } : states[st]?.owner ? { owner: states[st]!.owner } : {}),
          ...(entry.independent || states[st]?.independent ? { independent: true } : {}),
          ...(entry.terminal || states[st]?.terminal ? { terminal: true } : {}),
        };
      }
      const decl: V1Declaration = { path: entry.file, line: entry.line, symbol: entry.symbol, primitive: "@pragma:obj" };
      nodes.set(base, { ...node, ...(Object.keys(states).length > 0 ? { states } : {}), declarations: sortDecls([...node.declarations, decl]) });
    } else {
      const node = ensureNode(nodes, entry.srn, "authored");
      if (node) {
        const decl: V1Declaration = { path: entry.file, line: entry.line, symbol: entry.symbol, primitive: "@pragma:wire" };
        nodes.set(entry.srn, { ...node, declarations: sortDecls([...node.declarations, decl]) });
      }
    }
  }
  for (const env of workspace.envelopes) {
    const node = ensureNode(nodes, env.id, "authored");
    if (node) {
      const decl: V1Declaration = { path: env.file, line: env.line, symbol: env.symbol, primitive: "defineEnvelope" };
      const refusals = mergeRefusals(node.refusals, env.refusals);
      nodes.set(env.id, {
        ...node, provenance: "authored",
        ...(refusals ? { refusals } : {}),
        declarations: sortDecls([...node.declarations, decl]),
      });
    }
  }

  const stateOwnerConflicts = collectStateOwnerConflicts(workspace);
  pinConflictedOwners(nodes, stateOwnerConflicts);
  assemblyFindings.push(...stateOwnerConflictFindings(stateOwnerConflicts));

  const transitions: V1Transition[] = workspace.transitions.map((tr) => ({
    name: tr.name, owner: tr.service, from: sortUnique(tr.from), to: tr.to,
    anchor: applyAnchorObservations(normalizeAnchorExpr(tr.anchor), obsMap),
    ...(tr.env ? { env: tr.env } : {}),
    declarations: [{ path: tr.file, line: tr.line, symbol: tr.symbol, primitive: tr.primitive }],
  }));

  const callEdges = new Map<string, V1CallEdge>();
  for (const d of workspace.doors) {
    ensureNode(nodes, svcSrn(d.service), "derived");
    const infras = resolveServiceInfra(workspace, d.service, d.file);
    const infraExposure = infras.some((i) => i.exposure.exposure === "public")
      ? "public"
      : infras[0]?.exposure.exposure;
    const derivedExposure = d.authoredExposure ?? infraExposure;
    const derivedVia: V1KnownVia =
      d.authoredVia ??
      (derivedExposure === "queue" ? "queue:pull" : derivedExposure === "binding" ? "binding" : derivedExposure === "cron" ? "cron" : "https");
    const doorNode = ensureNode(nodes, d.door, "authored");
    if (doorNode) {
      const decl: V1Declaration = { path: d.file, line: d.line, symbol: d.symbol, primitive: d.primitive };
      nodes.set(d.door, {
        ...doorNode, provenance: d.declared ? "declared" : "authored",
        ...(derivedExposure ? { exposure: derivedExposure } : {}), via: derivedVia,
        accepts: sortUnique([...(doorNode.accepts ?? []), ...d.accepts]),
        ...(d.returns !== undefined ? { returns: sortUnique([...(doorNode.returns ?? []), ...d.returns]) } : {}),
        ...(d.envelope ? { envelope: d.envelope } : {}),
        ...(d.guards !== undefined ? { guards: mergeGuards([doorNode.guards, d.guards]) } : {}),
        ...(d.open ? { open: d.open } : {}), ...(d.impact_floor ? { impact_floor: d.impact_floor } : {}),
        ...(d.mints ? { mints: sortUnique([...(doorNode.mints ?? []), ...d.mints.map((m) => m.to)]) } : {}),
        declarations: sortDecls([...doorNode.declarations, decl]),
      });
    }
    if (d.envelope) ensureNode(nodes, d.envelope, "derived");
    for (const m of d.mints ?? []) {
      const existingTr = transitions.some((t) => t.owner === d.service && stripSrnVersion(t.to) === stripSrnVersion(m.to));
      if (m.anchor !== undefined || !existingTr) {
        transitions.push({
          name: `${d.symbol}:mint:${displayNameOfSrn(m.to)}`, owner: d.service,
          from: sortUnique(m.from ?? d.accepts), to: m.to,
          anchor: applyAnchorObservations(normalizeAnchorExpr(m.anchor ?? null), obsMap),
          ...(m.env ? { env: m.env } : {}),
          declarations: [{ path: d.file, line: d.line, symbol: d.symbol, primitive: d.primitive }],
        });
      }
    }
    if (d.from && (isQueueResSrn(d.from) || derivedVia === "queue:pull" || isCronResSrn(d.from) || derivedVia === "cron")) {
      ensureNode(nodes, d.from, "derived");
      const id = `calls:${d.from}->${d.door}`;
      const edgeVia: V1KnownVia = isCronResSrn(d.from) || derivedVia === "cron" ? "cron" : "queue:pull";
      callEdges.set(id, {
        id, type: "calls", from: d.from, to: d.door, via: edgeVia,
        in: sortUnique(d.accepts), out: [],
        ...(d.envelope ? { envelope: d.envelope } : {}),
        ...(d.guards !== undefined ? { guards: sortUnique(d.guards) } : {}),
        ...(d.open ? { open: d.open } : {}), trust_anchors: null,
        declarations: [{ path: d.file, line: d.line, symbol: d.symbol, primitive: d.primitive }], provenance: d.declared ? "declared" : "derived",
      });
    }
  }

  // Declared first: where a transition names the same resource, the transition's values win.
  const declared = declaredAnchors(workspace, obsMap);
  for (const { leaf } of declared) applyLeafToNode(nodes, leaf);
  for (const t of transitions) for (const leaf of collectAnchorLeaves(t.anchor)) applyLeafToNode(nodes, leaf);

  const buckets = new Map<string, ParsedClientDecl[]>();
  for (const c of workspace.clients) {
    const key = `${c.from}->${c.to}`;
    const arr = buckets.get(key) ?? [];
    arr.push(c);
    buckets.set(key, arr);
  }
  for (const [, group] of buckets) {
    const first = group[0]!;
    ensureNode(nodes, first.from, "derived");
    ensureNode(nodes, first.to, "derived");
    const infras = resolveServiceInfra(workspace, first.service, first.file);
    const targetOwner = srnOwner(first.to);
    const clientVias = infras.map((i) => deriveClientVia(i, first.to, targetOwner));
    const derivedVia = clientVias.includes("queue:push") ? "queue:push" : clientVias.includes("binding") ? "binding" : null;
    const authoredVias = sortUnique(group.flatMap((c) => (c.authoredVia ? [c.authoredVia] : [])));
    if (authoredVias.length > 1) {
      assemblyFindings.push({
        gate: "G-Boundary", slug: "via-config-mismatch", tier: "error",
        file: first.file, line: first.line, symbol: first.symbol,
        message: `Modular clients from '${first.from}' to '${first.to}' disagree on via: ${authoredVias.join(", ")}`,
        fix: "Use a single transport `via` across all clients sharing the same (from, to) edge",
      });
    }
    const via: V1KnownVia =
      (authoredVias[0] as V1KnownVia | undefined) ??
      derivedVia ??
      (isQueueResSrn(first.to) ? "queue:push" : "https");
    const envs = sortUnique(group.flatMap((c) => (c.envelope ? [c.envelope] : [])));
    if (envs.length > 1) {
      assemblyFindings.push({
        gate: "G-Contract", slug: "contract-envelope-mismatch", tier: "error",
        file: first.file, line: first.line, symbol: first.symbol,
        message: `Modular clients from '${first.from}' to '${first.to}' disagree on envelope: ${envs.join(", ")}`,
        fix: "Standardize one @pragma:wire envelope across modular clients targeting the same boundary",
      });
    }
    const envelope = envs.length === 1 ? envs[0] : undefined;
    if (envelope) ensureNode(nodes, envelope, "derived");
    const id = `calls:${first.from}->${first.to}`;
    const open = group.find((c) => c.open)?.open;
    const pin = group.find((c) => c.pin)?.pin;
    const guards = mergeGuards(group.map((c) => c.guards));
    callEdges.set(id, {
      id, type: "calls", from: first.from, to: first.to, via,
      in: sortUnique(group.flatMap((c) => c.in)), out: sortUnique(group.flatMap((c) => c.out)),
      ...(envelope ? { envelope } : {}), ...(guards !== undefined ? { guards } : {}),
      ...(open ? { open } : {}), ...(pin ? { pin } : {}), trust_anchors: null,
      declarations: sortDecls(group.map((c) => ({ path: c.file, line: c.line, symbol: c.symbol, primitive: c.primitive }))),
      provenance: group.every((c) => c.declared) ? "declared" : authoredVias.length > 0 ? "authored" : "derived",
    });
  }

  const stateAnchors = computeStateAnchors(transitions, nodes);
  propagateCallAnchors(callEdges, nodes, stateAnchors);
  seedDeclaredAnchors(callEdges, declared);

  const graph = GraphV1Schema.parse({
    schema_version: SCHEMA_VERSION_V1,
    source: workspace.source,
    generated_at: opts.generatedAt ?? "1970-01-01T00:00:00.000Z",
    nodes: [...nodes.values()].sort((a, b) => compareCodepoints(a.id, b.id)),
    edges: ([...callEdges.values(), ...readMap.values()] as V1Edge[]).sort((a, b) => compareCodepoints(a.id, b.id)),
    transitions: [...transitions].sort((a, b) => compareCodepoints(a.name, b.name) || compareCodepoints(a.to, b.to)),
  });
  return { graph, stateAnchors, estateReadTargets, assemblyFindings, stateOwnerConflicts };
}
