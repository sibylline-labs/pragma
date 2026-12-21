/**
 * Verifier 6: G-Coherence
 * Detects orphaned minted states (excluding explicit `terminal: true` states),
 * missing `derived_from` param `reads` edges on participating services, and
 * cross-environment anchor splices (e.g., `dev` anchor entering `prod`). Zero I/O.
 */

import {
  baseObjectSrn,
  collectAnchorLeaves,
  objectStateOf,
  objSrn,
  parseSrn,
  srnOwner,
  stripSrnVersion,
  type V1CallEdge,
  type V1Finding,
  type V1Node,
  type V1Observations,
  type V1ReadEdge,
} from "../../../contracts/v1/index";
import type { AssembledV1 } from "../graph/assemble";

export function verifyCoherence(assembled: AssembledV1, observations?: V1Observations): V1Finding[] {
  const findings: V1Finding[] = [];
  const { graph } = assembled;
  const nodesById = new Map<string, V1Node>(graph.nodes.map((n) => [n.id, n]));
  const callEdges = graph.edges.filter((e): e is V1CallEdge => e.type === "calls");
  const readEdges = graph.edges.filter((e): e is V1ReadEdge => e.type === "reads");

  const consumed = new Set<string>();
  for (const e of callEdges) for (const s of e.in) consumed.add(stripSrnVersion(s));
  for (const n of graph.nodes) {
    if (n.kind === "door") for (const a of n.accepts ?? []) consumed.add(stripSrnVersion(a));
  }
  for (const t of graph.transitions) for (const f of t.from) consumed.add(stripSrnVersion(f));

  const reportedOrphans = new Set<string>();
  for (const t of graph.transitions) {
    const key = stripSrnVersion(t.to);
    if (consumed.has(key) || reportedOrphans.has(key)) continue;
    const base = baseObjectSrn(t.to);
    const st = objectStateOf(t.to);
    const stateDef = base && st ? nodesById.get(base)?.states?.[st] : undefined;
    if (stateDef?.terminal) continue;
    reportedOrphans.add(key);
    const decl = t.declarations[0];
    findings.push({
      gate: "G-Coherence",
      slug: "obj-state-orphaned",
      tier: "error",
      file: decl?.path ?? "<unknown>",
      line: decl?.line ?? 1,
      symbol: decl?.symbol ?? t.name,
      message: `Minted state '${t.to}' has zero downstream consumers (never accepted by a door, edge, or subsequent transition)`,
      fix: `Wire '${t.to}' into a downstream boundary or mark the state \`terminal: true\` in defineObject`,
    });
  }
  for (const node of graph.nodes) {
    if (node.kind !== "obj" || !node.states) continue;
    const parsed = parseSrn(node.id);
    if (!parsed || parsed.kind !== "obj") continue;
    for (const [stName, def] of Object.entries(node.states)) {
      if (def.kind !== "minted" || def.terminal) continue;
      const stateSrn = objSrn(parsed.owner, parsed.name, stName);
      if (consumed.has(stateSrn) || reportedOrphans.has(stateSrn)) continue;
      reportedOrphans.add(stateSrn);
      const decl = node.declarations[0];
      findings.push({
        gate: "G-Coherence",
        slug: "obj-state-orphaned",
        tier: "error",
        file: decl?.path ?? "<unknown>",
        line: decl?.line ?? 1,
        symbol: decl?.symbol ?? stateSrn,
        message: `Declared minted state '${stateSrn}' has zero downstream consumers`,
        fix: `Consume '${stateSrn}' at a boundary or mark it \`terminal: true\` if intentionally sink-only`,
      });
    }
  }

  const readsByService = new Map<string, Set<string>>();
  for (const r of readEdges) {
    const svc = srnOwner(r.from);
    if (!svc) continue;
    const set = readsByService.get(svc) ?? new Set<string>();
    set.add(r.to);
    readsByService.set(svc, set);
  }

  for (const node of graph.nodes) {
    if (node.kind !== "obj" || !node.derived_from || node.derived_from.length === 0) continue;
    const participants = new Map<string, { file: string; line: number; symbol: string }>();
    const addParticipant = (svc: string | null, file: string, line: number, symbol: string) => {
      if (svc && !participants.has(svc)) participants.set(svc, { file, line, symbol });
    };

    for (const t of graph.transitions) {
      if (baseObjectSrn(t.to) === node.id || t.from.some((f) => baseObjectSrn(f) === node.id)) {
        const d = t.declarations[0];
        addParticipant(t.owner, d?.path ?? "<unknown>", d?.line ?? 1, d?.symbol ?? t.name);
      }
    }
    for (const dNode of graph.nodes) {
      if (dNode.kind !== "door") continue;
      const touches =
        (dNode.accepts ?? []).some((s) => baseObjectSrn(s) === node.id) ||
        (dNode.returns ?? []).some((s) => baseObjectSrn(s) === node.id);
      if (touches) {
        const d = dNode.declarations[0];
        addParticipant(dNode.owner, d?.path ?? "<unknown>", d?.line ?? 1, d?.symbol ?? dNode.id);
      }
    }
    for (const e of callEdges) {
      if (e.in.some((s) => baseObjectSrn(s) === node.id) || e.out.some((s) => baseObjectSrn(s) === node.id)) {
        const fromParsed = parseSrn(e.from);
        if (fromParsed && (fromParsed.kind === "svc" || fromParsed.kind === "door")) {
          const d = e.declarations[0];
          addParticipant(fromParsed.owner, d?.path ?? "<unknown>", d?.line ?? 1, d?.symbol ?? e.id);
        }
      }
    }
    if (participants.size === 0) {
      const d = node.declarations[0];
      addParticipant(node.owner, d?.path ?? "<unknown>", d?.line ?? 1, d?.symbol ?? node.id);
    }

    for (const [svc, loc] of participants) {
      const svcReads = readsByService.get(svc) ?? new Set<string>();
      for (const paramSrn of node.derived_from) {
        if (!svcReads.has(paramSrn)) {
          findings.push({
            gate: "G-Coherence",
            slug: "derived-param-missing",
            tier: "error",
            file: loc.file,
            line: loc.line,
            symbol: `${svc}:${node.name}`,
            message: `Service '${svc}' participates in derived object '${node.id}' but does not read required governed parameter '${paramSrn}'`,
            fix: `Declare \`@pragma:key ${paramSrn}\` on '${svc}' Env so it reads the governed parameter`,
          });
        }
      }
    }
  }

  const serviceEnvs = observations?.service_envs ?? {};
  const reportedEnv = new Set<string>();
  for (const t of graph.transitions) {
    const decl = t.declarations[0];
    const file = decl?.path ?? "<unknown>";
    const line = decl?.line ?? 1;
    const symbol = decl?.symbol ?? t.name;
    const targetEnv = t.env ?? serviceEnvs[t.owner];
    const leaves = collectAnchorLeaves(t.anchor);
    const leafEnvs = new Set(leaves.flatMap((l) => (l.env ? [l.env] : [])));

    if (targetEnv) {
      for (const leaf of leaves) {
        if (leaf.env && leaf.env !== targetEnv) {
          const key = `tr:${t.name}:${leaf.srn}:${leaf.env}->${targetEnv}`;
          if (reportedEnv.has(key)) continue;
          reportedEnv.add(key);
          findings.push({
            gate: "G-Coherence",
            slug: "env-anchor-mismatch",
            tier: "error",
            file,
            line,
            symbol,
            message: `Anchor '${leaf.srn}' (env='${leaf.env}') crosses into '${targetEnv}' transition '${t.name}'`,
            fix: `Bind a '${targetEnv}' anchor for '${t.name}' instead of '${leaf.env}'`,
          });
        }
      }
    }
    if (leafEnvs.size > 1) {
      const key = `mix:${t.name}`;
      if (!reportedEnv.has(key)) {
        reportedEnv.add(key);
        findings.push({
          gate: "G-Coherence",
          slug: "env-anchor-mismatch",
          tier: "error",
          file,
          line,
          symbol,
          message: `Transition '${t.name}' mixes trust anchors from multiple environments: ${[...leafEnvs].sort().join(", ")}`,
          fix: "Ensure every anchor in a transition formula belongs to the same environment",
        });
      }
    }
  }

  for (const edge of callEdges) {
    const targetSvc = srnOwner(edge.to);
    const targetEnv = targetSvc ? serviceEnvs[targetSvc] : undefined;
    if (!targetEnv) continue;
    const decl = edge.declarations[0];
    for (const leaf of collectAnchorLeaves(edge.trust_anchors)) {
      if (leaf.env && leaf.env !== targetEnv) {
        const key = `edge:${edge.id}:${leaf.srn}:${leaf.env}->${targetEnv}`;
        if (reportedEnv.has(key)) continue;
        reportedEnv.add(key);
        findings.push({
          gate: "G-Coherence",
          slug: "env-anchor-mismatch",
          tier: "error",
          file: decl?.path ?? "<unknown>",
          line: decl?.line ?? 1,
          symbol: decl?.symbol ?? edge.id,
          message: `Edge '${edge.id}' carries '${leaf.env}' anchor '${leaf.srn}' into '${targetEnv}' service '${targetSvc}'`,
          fix: `Ensure '${edge.id}' only carries '${targetEnv}'-verified trust anchors`,
        });
      }
    }
  }

  return findings;
}
