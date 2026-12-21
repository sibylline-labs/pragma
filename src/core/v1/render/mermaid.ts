/**
 * Mermaid flowchart renderer for pragma 1.0.0-alpha1 graphs.
 * Displays doors, services, resources, `via`, `in -> out` (with presentation
 * `alias` labels), `wire:` envelopes, `guards`, derived `trust_anchors`, and
 * red alarm badges. Zero I/O.
 */

import { compareCodepoints } from "../../../contracts/errors";
import {
  baseObjectSrn,
  displayNameOfSrn,
  formatAnchorFormula,
  isSelfForgeable,
  objectStateOf,
  srnVersionOf,
  stripSrnVersion,
  type GraphV1,
  type V1CallEdge,
  type V1Finding,
  type V1Node,
  type V1ReadEdge,
} from "../../../contracts/v1/index";

export interface RenderMermaidOptions {
  readonly direction?: "LR" | "TB";
  readonly includeReads?: boolean;
}

function escapeMermaid(text: string): string {
  return text.replace(/"/g, "'").replace(/[\r\n]+/g, " ");
}

function makeMermaidId(srn: string, map: Map<string, string>): string {
  const existing = map.get(srn);
  if (existing) return existing;
  const safe = srn.replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+/, "n_");
  let candidate = safe || `n_${map.size}`;
  let idx = 1;
  const used = new Set(map.values());
  while (used.has(candidate)) candidate = `${safe}_${idx++}`;
  map.set(srn, candidate);
  return candidate;
}

function formatObjLabel(srn: string, objById: ReadonlyMap<string, V1Node>): string {
  const base = baseObjectSrn(srn);
  const st = objectStateOf(srn);
  const ver = srnVersionOf(srn);
  const alias = base ? objById.get(base)?.alias : undefined;
  const name = alias ?? displayNameOfSrn(base ?? srn);
  return `${name}${st ? `#${st}` : ""}${ver ? `@${ver}` : ""}`;
}

function nodeShape(mid: string, node: V1Node): string {
  if (node.kind === "door") {
    const exp = node.exposure ?? "door";
    const badge = node.open ? `${exp} · open` : exp;
    return `${mid}[/"${escapeMermaid(`${node.name} (${badge})`)}"/]:::door`;
  }
  if (node.kind === "svc") return `${mid}["${escapeMermaid(node.name)}"]:::svc`;
  if (node.kind === "res") return `${mid}[("${escapeMermaid(node.name)}")]:::res`;
  if (node.kind === "secret") return `${mid}{{"${escapeMermaid(node.name)}"}}:::secret`;
  if (node.kind === "flag" || node.kind === "config") return `${mid}("${escapeMermaid(node.name)}"):::config`;
  return `${mid}["${escapeMermaid(node.alias ?? node.name)}"]:::other`;
}

export function renderV1Mermaid(
  graph: GraphV1,
  findings: readonly V1Finding[] = [],
  opts: RenderMermaidOptions = {},
): string {
  const dir = opts.direction ?? "LR";
  const includeReads = opts.includeReads ?? false;

  const objById = new Map<string, V1Node>();
  const independentStates = new Set<string>();
  for (const n of graph.nodes) {
    if (n.kind !== "obj") continue;
    objById.set(n.id, n);
    for (const [st, def] of Object.entries(n.states ?? {})) {
      if (def.independent) independentStates.add(`${n.id}#${st}`);
    }
  }

  const estateReads = new Set(
    graph.edges.filter((e): e is V1ReadEdge => e.type === "reads").map((e) => e.to),
  );
  const unanchoredFindingTargets = new Set(
    findings.filter((f) => f.slug === "trust-unanchored-path").map((f) => f.symbol),
  );
  const forgeableFindingMessages = findings
    .filter((f) => f.slug === "trust-self-forgeable")
    .map((f) => f.message);

  const visibleKinds = new Set<string>(["svc", "door", "res"]);
  if (includeReads) {
    visibleKinds.add("secret");
    visibleKinds.add("flag");
    visibleKinds.add("config");
  }
  const nodes = graph.nodes.filter((n) => visibleKinds.has(n.kind));
  const visibleIds = new Set(nodes.map((n) => n.id));
  const callEdges = graph.edges.filter(
    (e): e is V1CallEdge => e.type === "calls" && visibleIds.has(e.from) && visibleIds.has(e.to),
  );
  const readEdges = includeReads
    ? graph.edges.filter((e): e is V1ReadEdge => e.type === "reads" && visibleIds.has(e.from) && visibleIds.has(e.to))
    : [];

  const idMap = new Map<string, string>();
  const lines: string[] = [
    `flowchart ${dir}`,
    "  classDef door fill:#3f2a12,stroke:#fb923c,color:#ffedd5",
    "  classDef svc fill:#1e3a5f,stroke:#60a5fa,color:#f8fafc",
    "  classDef res fill:#1f3d2b,stroke:#4ade80,color:#f8fafc",
    "  classDef secret fill:#423117,stroke:#fbbf24,color:#fef3c7",
    "  classDef config fill:#27272a,stroke:#a1a1aa,color:#f4f4f5",
    "  classDef other fill:#3b2754,stroke:#c084fc,color:#f8fafc",
  ];

  const byKind = new Map<string, V1Node[]>();
  for (const n of nodes) {
    const arr = byKind.get(n.kind) ?? [];
    arr.push(n);
    byKind.set(n.kind, arr);
  }
  for (const kind of ["door", "svc", "res", "secret", "flag", "config"]) {
    const members = byKind.get(kind);
    if (!members || members.length === 0) continue;
    lines.push(`  subgraph ${kind}s["${kind}"]`);
    for (const n of [...members].sort((a, b) => compareCodepoints(a.id, b.id))) {
      lines.push(`    ${nodeShape(makeMermaidId(n.id, idMap), n)}`);
    }
    lines.push("  end");
  }

  let linkIdx = 0;
  const linkStyles: string[] = [];
  for (const e of callEdges) {
    const fromId = makeMermaidId(e.from, idMap);
    const toId = makeMermaidId(e.to, idMap);
    const inStr = e.in.length > 0 ? e.in.map((s) => formatObjLabel(s, objById)).join(", ") : "∅";
    const outStr = e.out.length > 0 ? e.out.map((s) => formatObjLabel(s, objById)).join(", ") : "void";
    const parts: string[] = [`${e.via}: ${inStr} -> ${outStr}`];
    if (e.envelope) parts.push(`wire:${displayNameOfSrn(e.envelope)}`);
    if (e.guards && e.guards.length > 0) parts.push(`guards:${e.guards.map(displayNameOfSrn).join(",")}`);
    if (e.open) parts.push("open");
    if (e.trust_anchors) parts.push(`trust:${formatAnchorFormula(e.trust_anchors)}`);

    const isUnanchoredAlarm =
      unanchoredFindingTargets.has(e.id) ||
      findings.some((f) => f.slug === "trust-unanchored-path" && f.message.includes(e.id));
    const carriesIndependent = e.in.some((s) => independentStates.has(stripSrnVersion(s)));
    const isForgeableAlarm =
      (carriesIndependent && e.trust_anchors !== null && isSelfForgeable(e.trust_anchors, estateReads)) ||
      e.in.some((s) => forgeableFindingMessages.some((m) => m.includes(stripSrnVersion(s))));

    if (isUnanchoredAlarm) parts.push("⚠ UNANCHORED");
    if (isForgeableAlarm) parts.push("⚠ SELF-FORGEABLE");

    const arrow = e.via.startsWith("queue:") ? "==>" : "-->";
    lines.push(`  ${fromId} ${arrow}|"${escapeMermaid(parts.join(" · "))}"| ${toId}`);
    if (isUnanchoredAlarm || isForgeableAlarm) {
      linkStyles.push(`  linkStyle ${linkIdx} stroke:#ef4444,stroke-width:2.5px`);
    }
    linkIdx++;
  }

  for (const r of readEdges) {
    lines.push(`  ${makeMermaidId(r.from, idMap)} -.->|"reads"| ${makeMermaidId(r.to, idMap)}`);
    linkIdx++;
  }

  lines.push(...linkStyles);
  return `${lines.join("\n")}\n`;
}

export const renderMermaid = renderV1Mermaid;
