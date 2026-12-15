/**
 * Mermaid diagram renderers for architecture graphs, architecture diffs,
 * and sticky pull-request Markdown comments. Pure (zero I/O).
 */

import { compareCodepoints } from "../../contracts/errors";
import type { Edge, EdgeType, GraphIngest, Node, NodeKind } from "../../contracts/graph-schema";
import type { GraphDiffBody } from "./target-diff";

export const PR_COMMENT_MARKER = "<!-- pragma-architecture-diff -->";

function mermaidId(srn: string, index: Map<string, string>): string {
  const existing = index.get(srn);
  if (existing) return existing;
  const safe = srn.replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+/, "n_");
  let candidate = safe || `n_${index.size}`;
  let suffix = 1;
  while ([...index.values()].includes(candidate)) {
    candidate = `${safe}_${suffix++}`;
  }
  index.set(srn, candidate);
  return candidate;
}

function escapeLabel(text: string): string {
  return text.replace(/"/g, "'").replace(/[\r\n]+/g, " ");
}

/** The Mermaid node shape for each kind, as `[open, close]` around the quoted label. */
export const NODE_SHAPES: Record<NodeKind, readonly [string, string]> = {
  service: ["[", "]"],
  resource: ["[(", ")]"],
  config_key: ["{{", "}}"],
  contract: ["([", "])"],
  flag: ["(", ")"],
  dynamic_config: ["(", ")"],
  pint_scope: ["(", ")"],
  sri_resource: ["(", ")"],
  chain_address: ["(", ")"],
  event: [">", "]"],
  entrypoint: ["[/", "/]"],
};

/** The Mermaid link for each edge type: solid for synchronous calls, dotted for the rest. */
export const EDGE_LINKS: Record<EdgeType, string> = {
  calls: "-->",
  consumes: "-.->",
  provides: "-.->",
  inherits: "-.->",
  shares_resource: "-.->",
  maps_to: "-.->",
  emits: "==>",
};

/** A door's badge: `exposure · auth kinds`, with `auth?` when auth is unstated. */
export function doorBadge(node: Pick<Node, "exposure" | "auth">): string {
  const auth = node.auth === undefined ? "auth?" : [...new Set(node.auth.map((a) => a.kind))].join("+");
  return `${node.exposure ?? "exposure?"} · ${auth}`;
}

function nodeShape(id: string, node: Pick<Node, "kind" | "name" | "exposure" | "auth">): string {
  const [open, close] = NODE_SHAPES[node.kind];
  const label = node.kind === "entrypoint" ? `${node.name} · ${doorBadge(node)}` : node.name;
  return `${id}${open}"${escapeLabel(label)}"${close}`;
}

/** `type (via)`, plus the event count a hop carries (`calls (queue) · 2 events`). */
function edgeLabel(edge: Pick<Edge, "type" | "via" | "events">): string {
  const base = edge.via ? `${edge.type} (${edge.via})` : edge.type;
  const n = edge.events?.length ?? 0;
  return n === 0 ? base : `${base} · ${n} event${n === 1 ? "" : "s"}`;
}

function edgeArrow(edge: Pick<Edge, "type" | "via" | "events">): string {
  const label = edgeLabel(edge);
  return `${EDGE_LINKS[edge.type]}|"${escapeLabel(label)}"|`;
}

export interface MermaidOptions {
  readonly direction?: "LR" | "TB";
  readonly includeConfigKeys?: boolean;
}

/** Render a full architecture graph as a grouped Mermaid flowchart. */
export function renderGraphMermaid(graph: GraphIngest, opts: MermaidOptions = {}): string {
  const dir = opts.direction ?? "LR";
  const includeKeys = opts.includeConfigKeys ?? false;
  const nodes = graph.nodes.filter((n) => includeKeys || n.kind !== "config_key");
  const visible = new Set(nodes.map((n) => n.id));
  const edges = graph.edges.filter((e) => visible.has(e.from) && visible.has(e.to));

  const idMap = new Map<string, string>();
  const lines: string[] = [
    `flowchart ${dir}`,
    "  classDef service fill:#1e3a5f,stroke:#60a5fa,color:#f8fafc",
    "  classDef resource fill:#1f3d2b,stroke:#4ade80,color:#f8fafc",
    "  classDef contract fill:#3b2754,stroke:#c084fc,color:#f8fafc",
    "  classDef config_key fill:#423117,stroke:#fbbf24,color:#fef3c7",
    "  classDef event fill:#4a1d33,stroke:#f472b6,color:#fce7f3",
    "  classDef entrypoint fill:#3f2a12,stroke:#fb923c,color:#ffedd5",
    "  classDef other fill:#27272a,stroke:#a1a1aa,color:#f4f4f5",
  ];

  const groups = new Map<string, Node[]>();
  for (const n of nodes) {
    const arr = groups.get(n.kind) ?? [];
    arr.push(n);
    groups.set(n.kind, arr);
  }
  const knownClasses = new Set(["service", "resource", "contract", "config_key", "event", "entrypoint"]);
  for (const kind of [...groups.keys()].sort(compareCodepoints)) {
    const members = groups.get(kind)!;
    lines.push(`  subgraph ${kind}s["${kind}"]`);
    for (const n of members) {
      const mid = mermaidId(n.id, idMap);
      const cls = knownClasses.has(n.kind) ? n.kind : "other";
      lines.push(`    ${nodeShape(mid, n)}:::${cls}`);
    }
    lines.push("  end");
  }

  for (const e of edges) {
    const from = mermaidId(e.from, idMap);
    const to = mermaidId(e.to, idMap);
    lines.push(`  ${from} ${edgeArrow(e)} ${to}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Render a graph diff (baseline -> target or base -> head) as a color-coded Mermaid diagram.
 *  An added edge keeps its type's link (`emits` is thick, `consumes` dotted); a removed one is always dashed red. */
export function renderDiffMermaid(
  diff: GraphDiffBody,
  contextGraph?: Pick<GraphIngest, "nodes">,
): string {
  const nodeLookup = new Map<string, Pick<Node, "id" | "kind" | "name">>();
  for (const n of contextGraph?.nodes ?? []) nodeLookup.set(n.id, n);
  for (const n of diff.nodes.added) nodeLookup.set(n.id, n);
  for (const n of diff.nodes.removed) nodeLookup.set(n.id, n);

  const addedNodes = new Set(diff.nodes.added.map((n) => n.id));
  const removedNodes = new Set(diff.nodes.removed.map((n) => n.id));
  const changedNodes = new Set(diff.nodes.changed.map((c) => c.id));

  const touchedIds = new Set<string>([...addedNodes, ...removedNodes, ...changedNodes]);
  for (const e of [...diff.edges.added, ...diff.edges.removed]) {
    touchedIds.add(e.from);
    touchedIds.add(e.to);
  }

  if (touchedIds.size === 0 && diff.edges.changed.length === 0) {
    return 'flowchart LR\n  empty["No architecture changes"]\n';
  }

  const idMap = new Map<string, string>();
  const lines: string[] = [
    "flowchart LR",
    "  classDef added fill:#14532d,stroke:#22c55e,color:#dcfce7,stroke-width:2px",
    "  classDef removed fill:#7f1d1d,stroke:#ef4444,color:#fee2e2,stroke-dasharray:5 5",
    "  classDef changed fill:#78350f,stroke:#f59e0b,color:#fef3c7,stroke-width:2px",
    "  classDef unchanged fill:#1e293b,stroke:#64748b,color:#e2e8f0",
  ];

  for (const srn of [...touchedIds].sort(compareCodepoints)) {
    const info = nodeLookup.get(srn) ?? {
      id: srn,
      kind: "resource" as const,
      name: srn.split("/").at(-1) ?? srn,
    };
    const mid = mermaidId(srn, idMap);
    const cls = addedNodes.has(srn)
      ? "added"
      : removedNodes.has(srn)
        ? "removed"
        : changedNodes.has(srn)
          ? "changed"
          : "unchanged";
    const prefix = cls === "added" ? "+ " : cls === "removed" ? "- " : cls === "changed" ? "~ " : "";
    lines.push(`  ${nodeShape(mid, { kind: info.kind, name: `${prefix}${info.name}` })}:::${cls}`);
  }

  let edgeIdx = 0;
  const linkStyles: string[] = [];
  for (const e of diff.edges.added) {
    lines.push(`  ${mermaidId(e.from, idMap)} ${EDGE_LINKS[e.type]}|"+ ${escapeLabel(edgeLabel(e))}"| ${mermaidId(e.to, idMap)}`);
    linkStyles.push(`  linkStyle ${edgeIdx++} stroke:#22c55e,stroke-width:2px`);
  }
  for (const e of diff.edges.removed) {
    lines.push(`  ${mermaidId(e.from, idMap)} -.->|"- ${escapeLabel(edgeLabel(e))}"| ${mermaidId(e.to, idMap)}`);
    linkStyles.push(`  linkStyle ${edgeIdx++} stroke:#ef4444,stroke-width:2px,stroke-dasharray:5 5`);
  }
  lines.push(...linkStyles);
  return `${lines.join("\n")}\n`;
}

export interface PrCommentInput {
  readonly lintErrorCount: number;
  readonly boundaryFindingCount: number;
  readonly diff: GraphDiffBody;
  readonly mermaidDiff: string;
  readonly findingsSummary: readonly string[];
}

/** A table row counting external doors the diff adds, removes or changes; none when untouched. */
function doorRow(diff: GraphDiffBody): string[] {
  const door = (id: string) => id.startsWith("srn:entrypoint:");
  const a = diff.nodes.added.filter((n) => door(n.id)).length;
  const r = diff.nodes.removed.filter((n) => door(n.id)).length;
  const c = diff.nodes.changed.filter((n) => door(n.id)).length;
  return a + r + c === 0 ? [] : [`| External doors | +${a} / -${r} / ~${c} (posture findings listed below) |`];
}

export function renderPrCommentMarkdown(input: PrCommentInput): string {
  const statusIcon =
    input.lintErrorCount === 0 && input.boundaryFindingCount === 0 ? "PASS" : "FAIL";
  const lines: string[] = [
    PR_COMMENT_MARKER,
    `## Pragma Architecture Check — ${statusIcon}`,
    "",
    "| Check | Result |",
    "|---|---|",
    `| Pragma lint | ${input.lintErrorCount === 0 ? "clean (0 errors)" : `${input.lintErrorCount} error(s)`} |`,
    `| Boundary policy | ${input.boundaryFindingCount === 0 ? "clean (0 findings)" : `${input.boundaryFindingCount} finding(s)`} |`,
    ...doorRow(input.diff),
    `| Architecture diff | nodes +${input.diff.nodes.added.length} / -${input.diff.nodes.removed.length} / ~${input.diff.nodes.changed.length}, edges +${input.diff.edges.added.length} / -${input.diff.edges.removed.length} / ~${input.diff.edges.changed.length} |`,
    "",
    "```mermaid",
    input.mermaidDiff.trimEnd(),
    "```",
  ];
  if (input.findingsSummary.length > 0) {
    lines.push("", "<details><summary>Findings</summary>", "", "```text");
    lines.push(...input.findingsSummary.slice(0, 50));
    if (input.findingsSummary.length > 50) {
      lines.push(`... and ${input.findingsSummary.length - 50} more`);
    }
    lines.push("```", "</details>");
  }
  lines.push("");
  return lines.join("\n");
}
