/**
 * Self-contained single-file HTML explorer renderer for pragma 1.0.0-alpha1.
 * Zero CDN dependencies; embeds deterministic graph JSON, Mermaid diagram, and
 * findings with XSS escaping. Zero I/O.
 */

import type { GraphV1, V1Finding } from "../../../contracts/v1/index";
import { V1_HTML_CSS, V1_HTML_RUNTIME } from "./html-assets";
import { renderV1Mermaid } from "./mermaid";

export function safeEmbedJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderV1Html(graph: GraphV1, findings: readonly V1Finding[] = [], title?: string): string {
  const heading = escapeHtml(title ?? `Pragma v1 — ${graph.source}`);
  const errCount = findings.filter((f) => f.tier === "error").length;
  const warnCount = findings.filter((f) => f.tier === "warn").length;
  const payload = safeEmbedJson({
    graph,
    findings,
    mermaid: renderV1Mermaid(graph, findings),
  });

  const statusPill =
    errCount > 0
      ? `<span class="pill err">${errCount} error(s)${warnCount ? ` · ${warnCount} warn` : ""}</span>`
      : `<span class="pill ok">0 errors${warnCount ? ` · ${warnCount} warn` : ""}</span>`;

  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${heading}</title>
<style>${V1_HTML_CSS}</style>
</head>
<body>
<header class="bar">
  <h1>${heading}</h1>
  <span class="pill">${escapeHtml(graph.schema_version)}</span>
  <span class="pill">${graph.nodes.length} nodes · ${graph.edges.length} edges</span>
  ${statusPill}
  <div class="controls">
    <input id="search" class="input" type="search" placeholder="Filter SRN or name...">
    <button id="toggle-reads" type="button" class="btn">Reads</button>
    <button id="toggle-theme" type="button" class="btn">Light</button>
    <button id="copy-mmd" type="button" class="btn">Copy Mermaid</button>
    <button id="copy-json" type="button" class="btn">Copy JSON</button>
  </div>
</header>
<main class="main">
  <section class="stage">
    <svg id="canvas" role="img" aria-label="Pragma v1 Architecture Graph">
      <defs>
        <marker id="arrow-ok" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0,1 L 9,5 L 0,9 z" fill="var(--accent)"/>
        </marker>
        <marker id="arrow-err" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0,1 L 9,5 L 0,9 z" fill="var(--err)"/>
        </marker>
      </defs>
      <g id="viewport"></g>
    </svg>
    <div class="zoom">
      <button id="z-out" type="button" class="btn">−</button>
      <button id="z-fit" type="button" class="btn">Reset</button>
      <button id="z-in" type="button" class="btn">+</button>
    </div>
  </section>
  <aside class="aside">
    <div class="tabs">
      <button type="button" data-tab="inspector" class="${findings.length ? "" : "active"}">Inspector</button>
      <button type="button" data-tab="findings" class="${findings.length ? "active" : ""}">Findings (${findings.length})</button>
    </div>
    <div id="panel" class="panel"></div>
  </aside>
</main>
<script id="pragma-v1-data" type="application/json">${payload}</script>
<script>${V1_HTML_RUNTIME}</script>
</body>
</html>
`;
}

export const renderHtml = renderV1Html;
