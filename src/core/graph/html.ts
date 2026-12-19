/**
 * Self-contained single-file interactive HTML graph lab explorer.
 * Renders GraphIngest snapshots (`renderGraphHtml`) and structural diffs (`renderDiffHtml`)
 * with zero external CDN assets, stylesheets, or network calls. Pure (zero I/O).
 */

import type { Edge, EdgeType, GraphIngest, Node, NodeKind } from "../../contracts/graph-schema";
import { GRAPH_LAB_RUNTIME } from "./html-runtime";
import { GRAPH_LAB_CSS } from "./html-styles";
import { renderDiffMermaid, renderGraphMermaid } from "./mermaid";
import type { FieldChange, GraphDiffBody } from "./target-diff";

function safeEmbedJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Categorical OKLCH CSS token per node kind (exhaustive over `NodeKind`). */
export const KIND_COLORS: Record<NodeKind, string> = {
  service: "var(--gl-service)",
  resource: "var(--gl-resource)",
  config_key: "var(--gl-key)",
  flag: "var(--gl-flag)",
  dynamic_config: "var(--gl-var)",
  contract: "var(--gl-inherits)",
  pint_scope: "var(--gl-maps)",
  sri_resource: "var(--gl-provides)",
  chain_address: "var(--gl-shares)",
  event: "var(--gl-emits)",
  entrypoint: "var(--gl-entrypoint)",
};

/** Categorical OKLCH CSS token per edge type (exhaustive over `EdgeType`). */
export const TYPE_COLORS: Record<EdgeType, string> = {
  calls: "var(--gl-calls)",
  consumes: "var(--gl-consumes)",
  inherits: "var(--gl-inherits)",
  shares_resource: "var(--gl-shares)",
  maps_to: "var(--gl-maps)",
  provides: "var(--gl-provides)",
  emits: "var(--gl-emits)",
};

/** Default stroke dash per edge type ("" is solid; exhaustive over `EdgeType`). */
export const EDGE_DASHES: Record<EdgeType, string> = {
  calls: "",
  emits: "1.5 4",
  consumes: "",
  provides: "",
  inherits: "5 3",
  shares_resource: "",
  maps_to: "",
};

type DiffMark = "added" | "removed" | "changed";

interface DiffOverlay {
  readonly status: "same" | "differs";
  readonly summary: { readonly added: number; readonly removed: number; readonly changed: number };
  readonly nodes: Record<string, DiffMark>;
  readonly edges: Record<string, DiffMark>;
  readonly nodeFields: Record<string, readonly FieldChange[]>;
  readonly edgeFields: Record<string, readonly FieldChange[]>;
}

const EDGE_ARROW_DEFS = (Object.keys(TYPE_COLORS) as EdgeType[])
  .map(
    (t) =>
      `<marker id="gl-arrow-${t}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0,1 L 9,5 L 0,9 z" fill="${TYPE_COLORS[t]}"/></marker>`,
  )
  .concat([
    `<marker id="gl-arrow-danger" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0,1 L 9,5 L 0,9 z" fill="var(--color-danger)"/></marker>`,
    `<marker id="gl-arrow-added" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0,1 L 9,5 L 0,9 z" fill="var(--color-added)"/></marker>`,
    `<marker id="gl-arrow-removed" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0,1 L 9,5 L 0,9 z" fill="var(--color-removed)"/></marker>`,
    `<marker id="gl-arrow-changed" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0,1 L 9,5 L 0,9 z" fill="var(--color-changed)"/></marker>`,
  ])
  .join("\n        ");

function renderDocument(opts: {
  readonly graph: GraphIngest;
  readonly mermaid: string;
  readonly title: string;
  readonly diff: DiffOverlay | null;
}): string {
  const heading = escapeHtml(opts.title);
  const payload = safeEmbedJson({
    graph: opts.graph,
    mermaid: opts.mermaid,
    diff: opts.diff,
    kindColors: KIND_COLORS,
    typeColors: TYPE_COLORS,
    edgeDashes: EDGE_DASHES,
  });
  const diffPill = opts.diff
    ? `<span class="gl-pill gl-pill-diff"><span class="gl-diff-add">+${opts.diff.summary.added}</span><span class="gl-diff-rem">-${opts.diff.summary.removed}</span><span class="gl-diff-chg">~${opts.diff.summary.changed}</span></span>`
    : "";
  const diffToggle = opts.diff
    ? `<button id="gl-diff-only" type="button" class="gl-btn active" title="Toggle between touched diff nodes and full graph">Diff only</button>`
    : "";

  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${heading}</title>
<style>${GRAPH_LAB_CSS}</style>
</head>
<body class="graph-lab">
<header class="gl-header">
  <h1 class="gl-title">${heading}</h1>
  <span class="gl-pill" id="gl-stats"></span>
  ${diffPill}
  <div class="gl-controls">
    <input id="gl-search" class="gl-input" type="search" placeholder="Filter by name or SRN...">
    <select id="gl-root" class="gl-select" aria-label="Root node"></select>
    <select id="gl-dir" class="gl-select" aria-label="Walk direction" style="width:112px">
      <option value="both" selected>Both ways</option>
      <option value="out">Depends on</option>
      <option value="in">Depended on</option>
    </select>
    <select id="gl-depth" class="gl-select" aria-label="Hop depth" style="width:92px">
      <option value="1">1 hop</option>
      <option value="2" selected>2 hops</option>
      <option value="3">3 hops</option>
      <option value="0">All hops</option>
    </select>
    <div class="gl-seg" role="group" aria-label="Layout">
      <button type="button" data-layout="bands" class="active">Bands</button>
      <button type="button" data-layout="radial">Radial</button>
      <button type="button" data-layout="web">Web</button>
    </div>
    ${diffToggle}
    <button id="gl-fold" type="button" class="gl-btn active" title="Fold fans of 3+ leaves into counted stand-ins">Fold</button>
    <button id="gl-filters-toggle" type="button" class="gl-btn">Filters</button>
    <button id="gl-theme" type="button" class="gl-btn">Night</button>
    <button id="gl-copy-mmd" type="button" class="gl-btn">Mermaid</button>
    <button id="gl-copy-json" type="button" class="gl-btn">JSON</button>
  </div>
</header>
<div id="gl-filterbar" class="gl-filterbar hidden">
  <div id="gl-filter-kinds" class="gl-filter-group"></div>
  <div id="gl-filter-types" class="gl-filter-group"></div>
</div>
<main class="gl-main">
  <section id="gl-stage" class="graph-lab-canvas">
    <svg id="gl-svg" role="img" aria-label="Architecture graph">
      <defs>
        ${EDGE_ARROW_DEFS}
      </defs>
      <g id="gl-viewport"></g>
    </svg>
    <div id="gl-seam-tip" class="gl-seam-tip hidden"></div>
    <div class="gl-corner-br">
      <svg id="gl-minimap" class="gl-minimap" viewBox="0 0 168 108" role="img" aria-label="Overview"></svg>
      <div class="gl-zoom-bar">
        <button id="gl-zoom-out" type="button" aria-label="Zoom out">−</button>
        <span id="gl-zoom-pct" class="gl-zoom-pct">100%</span>
        <button id="gl-zoom-in" type="button" aria-label="Zoom in">+</button>
        <button id="gl-fit" type="button" aria-label="Fit graph (F)" title="Fit (F)">⊡</button>
      </div>
    </div>
    <div class="gl-legend">
      <button id="gl-legend-toggle" class="gl-legend-toggle" type="button" aria-expanded="false">Key <span>+</span></button>
      <div id="gl-legend-body" class="gl-legend-body hidden"></div>
    </div>
  </section>
  <aside class="gl-aside">
    <div class="gl-aside-tabs">
      <button type="button" data-tab="inspector" class="${opts.diff ? "" : "active"}">Inspector</button>
      <button type="button" data-tab="ask" class="${opts.diff ? "active" : ""}">Ask</button>
    </div>
    <div id="gl-aside-body" class="gl-aside-body"></div>
  </aside>
</main>
<script id="pragma-data" type="application/json">${payload}</script>
<script>${GRAPH_LAB_RUNTIME}</script>
</body>
</html>
`;
}

/** Render a GraphIngest snapshot as a self-contained interactive graph lab HTML document. */
export function renderGraphHtml(graph: GraphIngest, title?: string): string {
  return renderDocument({
    graph,
    mermaid: renderGraphMermaid(graph, { includeConfigKeys: false }),
    title: title ?? `Pragma Graph — ${graph.source}`,
    diff: null,
  });
}

/** Build the union graph of `left` and `right` and render a self-contained interactive diff HTML document. */
export function renderDiffHtml(
  body: GraphDiffBody,
  left: GraphIngest,
  right: GraphIngest,
  title?: string,
): string {
  const nodeMap = new Map<string, Node>();
  for (const n of left.nodes) nodeMap.set(n.id, n);
  for (const n of right.nodes) nodeMap.set(n.id, n);
  for (const n of body.nodes.removed) if (!nodeMap.has(n.id)) nodeMap.set(n.id, n);
  for (const n of body.nodes.added) nodeMap.set(n.id, n);

  const edgeMap = new Map<string, Edge>();
  for (const e of left.edges) edgeMap.set(e.id, e);
  for (const e of right.edges) edgeMap.set(e.id, e);
  for (const e of body.edges.removed) if (!edgeMap.has(e.id)) edgeMap.set(e.id, e);
  for (const e of body.edges.added) edgeMap.set(e.id, e);

  const merged: GraphIngest = {
    ...right,
    nodes: [...nodeMap.values()],
    edges: [...edgeMap.values()],
  };

  const nodeMarks: Record<string, DiffMark> = {};
  for (const n of body.nodes.added) nodeMarks[n.id] = "added";
  for (const n of body.nodes.removed) nodeMarks[n.id] = "removed";
  const nodeFields: Record<string, readonly FieldChange[]> = {};
  for (const c of body.nodes.changed) {
    nodeMarks[c.id] = "changed";
    nodeFields[c.id] = c.fields;
  }

  const edgeMarks: Record<string, DiffMark> = {};
  for (const e of body.edges.added) edgeMarks[e.id] = "added";
  for (const e of body.edges.removed) edgeMarks[e.id] = "removed";
  const edgeFields: Record<string, readonly FieldChange[]> = {};
  for (const c of body.edges.changed) {
    edgeMarks[c.id] = "changed";
    edgeFields[c.id] = c.fields;
  }

  const diffOverlay: DiffOverlay = {
    status: body.status,
    summary: {
      added: body.nodes.added.length + body.edges.added.length,
      removed: body.nodes.removed.length + body.edges.removed.length,
      changed: body.nodes.changed.length + body.edges.changed.length,
    },
    nodes: nodeMarks,
    edges: edgeMarks,
    nodeFields,
    edgeFields,
  };

  return renderDocument({
    graph: merged,
    mermaid: renderDiffMermaid(body, merged),
    title: title ?? `Pragma Diff — ${right.source}`,
    diff: diffOverlay,
  });
}
