/**
 * Self-contained single-file interactive HTML architecture explorer.
 * Zero external CDN assets, stylesheets, or network calls. Pure (zero I/O).
 */

import type { EdgeType, GraphIngest, NodeKind } from "../../contracts/graph-schema";
import { renderGraphMermaid } from "./mermaid";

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

/** Node stroke colour per kind. */
export const KIND_COLORS: Record<NodeKind, string> = {
  service: "#38bdf8",
  resource: "#4ade80",
  contract: "#c084fc",
  config_key: "#fbbf24",
  event: "#f472b6",
  entrypoint: "#fb923c",
  flag: "#94a3b8",
  dynamic_config: "#94a3b8",
  pint_scope: "#94a3b8",
  sri_resource: "#94a3b8",
  chain_address: "#94a3b8",
};

/** Edge stroke dash per edge type ("" is solid). */
export const EDGE_DASHES: Record<EdgeType, string> = {
  calls: "",
  emits: "1 3",
  consumes: "4 4",
  provides: "4 4",
  inherits: "4 4",
  shares_resource: "4 4",
  maps_to: "4 4",
};

export function renderGraphHtml(graph: GraphIngest, title?: string): string {
  const heading = escapeHtml(title ?? `Pragma Architecture — ${graph.source}`);
  const mermaid = renderGraphMermaid(graph, { includeConfigKeys: false });
  const payload = safeEmbedJson({ graph, mermaid, colors: KIND_COLORS, dashes: EDGE_DASHES });

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${heading}</title>
<style>
  :root {
    --bg: #0b1020; --panel: #11182c; --border: #24304d; --text: #e6edf7; --muted: #93a4c3;
    --service: #38bdf8; --resource: #4ade80; --contract: #c084fc; --config_key: #fbbf24; --other: #94a3b8;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); display: grid; grid-template-rows: 52px 1fr; height: 100vh; overflow: hidden; }
  header { display: flex; align-items: center; gap: 12px; padding: 0 16px; border-bottom: 1px solid var(--border); background: var(--panel); }
  header h1 { font-size: 14px; font-weight: 600; margin: 0; white-space: nowrap; }
  .pill { font-size: 12px; color: var(--muted); background: #19223c; border: 1px solid var(--border); padding: 3px 8px; border-radius: 999px; }
  input[type="search"] { background: #0a1020; color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; font-size: 13px; width: 240px; }
  button { background: #19223c; color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 5px 10px; font-size: 12px; cursor: pointer; }
  button:hover { border-color: #4f6b9f; }
  .filters { display: flex; gap: 8px; align-items: center; font-size: 12px; color: var(--muted); margin-left: auto; }
  .filters label { display: flex; align-items: center; gap: 4px; cursor: pointer; }
  main { display: grid; grid-template-columns: 1fr 340px; height: calc(100vh - 52px); }
  #stage { position: relative; overflow: hidden; background: radial-gradient(circle at 20% 20%, #131c36 0%, var(--bg) 60%); }
  svg { width: 100%; height: 100%; display: block; cursor: grab; }
  svg:active { cursor: grabbing; }
  aside { border-left: 1px solid var(--border); background: var(--panel); padding: 14px; overflow: auto; font-size: 13px; }
  aside h2 { font-size: 13px; margin: 0 0 8px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.06em; }
  .kv { display: grid; grid-template-columns: 88px 1fr; gap: 4px 8px; margin-bottom: 12px; word-break: break-all; }
  .k { color: var(--muted); font-size: 12px; }
  .list { list-style: none; padding: 0; margin: 6px 0 12px; display: flex; flex-direction: column; gap: 4px; }
  .list li { padding: 6px 8px; border: 1px solid var(--border); border-radius: 6px; background: #0c1326; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 11px; cursor: pointer; }
  .list li:hover { border-color: var(--service); }
  .zoom-controls { position: absolute; bottom: 14px; left: 14px; display: flex; gap: 6px; }
  .node-card { cursor: pointer; }
  .node-card rect { transition: stroke-width 120ms ease, opacity 120ms ease; }
</style>
</head>
<body>
<header>
  <h1>${heading}</h1>
  <span class="pill" id="stats"></span>
  <input id="search" type="search" placeholder="Filter by node name or SRN...">
  <div class="filters" id="kind-filters"></div>
  <button id="copy-mermaid" type="button">Copy Mermaid</button>
  <button id="copy-json" type="button">Copy JSON</button>
</header>
<main>
  <section id="stage">
    <svg id="canvas" viewBox="0 0 1400 900">
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b"></path>
        </marker>
        <marker id="arrow-hi" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8"></path>
        </marker>
      </defs>
      <g id="viewport"></g>
    </svg>
    <div class="zoom-controls">
      <button id="zoom-in" type="button">+</button>
      <button id="zoom-out" type="button">-</button>
      <button id="zoom-reset" type="button">Reset</button>
    </div>
  </section>
  <aside id="inspector">
    <h2>Inspector</h2>
    <p style="color:var(--muted);line-height:1.5">Click any node to inspect its SRN, declarations, incoming callers, and outgoing dependencies.</p>
  </aside>
</main>
<script id="pragma-data" type="application/json">${payload}</script>
<script>
(() => {
  const { graph, mermaid, colors, dashes } = JSON.parse(document.getElementById("pragma-data").textContent);
  const kinds = [...new Set(graph.nodes.map((n) => n.kind))].sort();
  const activeKinds = new Set(kinds.filter((k) => k !== "config_key"));
  if (activeKinds.size === 0) kinds.forEach((k) => activeKinds.add(k));
  let query = "";
  let selectedId = null;
  let scale = 1, tx = 40, ty = 40, dragging = false, sx = 0, sy = 0;

  const statsEl = document.getElementById("stats");
  const filtersEl = document.getElementById("kind-filters");
  const viewport = document.getElementById("viewport");
  const canvas = document.getElementById("canvas");
  const inspector = document.getElementById("inspector");

  const esc = (s) => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  const colorOf = (k) => colors[k] || "#94a3b8";

  for (const kind of kinds) {
    const label = document.createElement("label");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = activeKinds.has(kind);
    cb.addEventListener("change", () => {
      if (cb.checked) activeKinds.add(kind); else activeKinds.delete(kind);
      render();
    });
    label.append(cb, document.createTextNode(kind));
    filtersEl.append(label);
  }

  document.getElementById("search").addEventListener("input", (e) => { query = e.target.value.trim().toLowerCase(); render(); });
  document.getElementById("copy-mermaid").addEventListener("click", () => navigator.clipboard?.writeText(mermaid));
  document.getElementById("copy-json").addEventListener("click", () => navigator.clipboard?.writeText(JSON.stringify(graph, null, 2)));
  document.getElementById("zoom-in").addEventListener("click", () => { scale = Math.min(3, scale * 1.2); applyTransform(); });
  document.getElementById("zoom-out").addEventListener("click", () => { scale = Math.max(0.25, scale / 1.2); applyTransform(); });
  document.getElementById("zoom-reset").addEventListener("click", () => { scale = 1; tx = 40; ty = 40; applyTransform(); });

  canvas.addEventListener("pointerdown", (e) => { if (e.target === canvas) { dragging = true; sx = e.clientX - tx; sy = e.clientY - ty; } });
  window.addEventListener("pointermove", (e) => { if (dragging) { tx = e.clientX - sx; ty = e.clientY - sy; applyTransform(); } });
  window.addEventListener("pointerup", () => { dragging = false; });

  function applyTransform() { viewport.setAttribute("transform", \`translate(\${tx},\${ty}) scale(\${scale})\`); }

  function renderInspector(node) {
    if (!node) return;
    const incoming = graph.edges.filter((e) => e.to === node.id);
    const outgoing = graph.edges.filter((e) => e.from === node.id);
    const edgeItem = (e, target) => \`<li data-jump="\${esc(target)}"><strong>\${esc(e.type)}</strong>\${e.via ? \` (\${esc(e.via)})\` : ""} — \${esc(target)}</li>\`;
    const decls = (node.declarations || []).map((d) => \`<li>\${esc(d.path)}\${d.symbol ? \`#\${esc(d.symbol)}\` : ""}</li>\`).join("");
    inspector.innerHTML = \`
      <h2>\${esc(node.kind)}</h2>
      <div class="kv">
        <span class="k">Name</span><span>\${esc(node.name)}</span>
        <span class="k">SRN</span><span style="font-family:monospace;font-size:11px">\${esc(node.id)}</span>
        \${node.owner ? \`<span class="k">Owner</span><span>\${esc(node.owner)}</span>\` : ""}
        \${node.key_type ? \`<span class="k">Key type</span><span>\${esc(node.key_type)}</span>\` : ""}
        \${node.kind === "entrypoint" ? \`<span class="k">Exposure</span><span>\${esc(node.exposure || "unstated")}</span><span class="k">Auth</span><span>\${esc((node.auth || []).map((a) => a.kind + (a.verified_by ? " → " + a.verified_by : "")).join(", ") || "unstated")}</span><span class="k">Principals</span><span>\${esc((node.principals || []).join(", ") || "unstated")}</span>\` : ""}
      </div>
      <h2>Outgoing (\${outgoing.length})</h2>
      <ul class="list">\${outgoing.map((e) => edgeItem(e, e.to)).join("") || "<li>none</li>"}</ul>
      <h2>Incoming (\${incoming.length})</h2>
      <ul class="list">\${incoming.map((e) => edgeItem(e, e.from)).join("") || "<li>none</li>"}</ul>
      <h2>Declarations (\${(node.declarations || []).length})</h2>
      <ul class="list">\${decls || "<li>none</li>"}</ul>\`;
    inspector.querySelectorAll("[data-jump]").forEach((el) => {
      el.addEventListener("click", () => { selectedId = el.getAttribute("data-jump"); render(); });
    });
  }

  function render() {
    const visibleNodes = graph.nodes.filter((n) => activeKinds.has(n.kind) && (!query || n.name.toLowerCase().includes(query) || n.id.toLowerCase().includes(query)));
    const visibleSet = new Set(visibleNodes.map((n) => n.id));
    const visibleEdges = graph.edges.filter((e) => visibleSet.has(e.from) && visibleSet.has(e.to));
    statsEl.textContent = \`\${visibleNodes.length}/\${graph.nodes.length} nodes · \${visibleEdges.length}/\${graph.edges.length} edges\`;

    const order = ["entrypoint", "service", "event", "contract", "resource", "flag", "dynamic_config", "config_key"];
    const lanes = new Map();
    for (const n of visibleNodes) {
      const k = n.kind;
      if (!lanes.has(k)) lanes.set(k, []);
      lanes.get(k).push(n);
    }
    const sortedLanes = [...lanes.keys()].sort((a, b) => (order.indexOf(a) === -1 ? 99 : order.indexOf(a)) - (order.indexOf(b) === -1 ? 99 : order.indexOf(b)));
    const pos = new Map();
    sortedLanes.forEach((lane, col) => {
      lanes.get(lane).forEach((n, row) => {
        pos.set(n.id, { x: col * 290, y: row * 72, w: 220, h: 46 });
      });
    });

    const ns = "http://www.w3.org/2000/svg";
    viewport.innerHTML = "";
    for (const e of visibleEdges) {
      const a = pos.get(e.from), b = pos.get(e.to);
      if (!a || !b) continue;
      const hi = selectedId !== null && (e.from === selectedId || e.to === selectedId);
      const path = document.createElementNS(ns, "path");
      const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2;
      const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
      path.setAttribute("d", \`M \${x1} \${y1} C \${x1 + dx} \${y1}, \${x2 - dx} \${y2}, \${x2} \${y2}\`);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", hi ? "#38bdf8" : "#334155");
      path.setAttribute("stroke-width", hi ? "2" : "1.2");
      const dash = dashes[e.type] ?? "4 4";
      if (dash) path.setAttribute("stroke-dasharray", dash);
      path.setAttribute("marker-end", hi ? "url(#arrow-hi)" : "url(#arrow)");
      viewport.append(path);
    }
    for (const n of visibleNodes) {
      const p = pos.get(n.id);
      const g = document.createElementNS(ns, "g");
      g.setAttribute("class", "node-card");
      g.setAttribute("transform", \`translate(\${p.x},\${p.y})\`);
      const rect = document.createElementNS(ns, "rect");
      rect.setAttribute("width", String(p.w));
      rect.setAttribute("height", String(p.h));
      rect.setAttribute("rx", "8");
      rect.setAttribute("fill", "#111a33");
      rect.setAttribute("stroke", colorOf(n.kind));
      rect.setAttribute("stroke-width", selectedId === n.id ? "2.5" : "1.2");
      const label = document.createElementNS(ns, "text");
      label.setAttribute("x", "12"); label.setAttribute("y", "21");
      label.setAttribute("fill", "#f1f5f9"); label.setAttribute("font-size", "12"); label.setAttribute("font-weight", "600");
      label.textContent = n.name.length > 26 ? n.name.slice(0, 25) + "…" : n.name;
      const sub = document.createElementNS(ns, "text");
      sub.setAttribute("x", "12"); sub.setAttribute("y", "36");
      sub.setAttribute("fill", "#94a3b8"); sub.setAttribute("font-size", "10");
      sub.textContent = n.kind === "entrypoint" ? n.kind + " · " + (n.exposure || "exposure?") + " · " + ((n.auth || []).map((a) => a.kind).join("+") || "auth?") : n.kind;
      g.append(rect, label, sub);
      g.addEventListener("click", () => { selectedId = n.id; render(); });
      viewport.append(g);
    }
    applyTransform();
    if (selectedId) renderInspector(graph.nodes.find((n) => n.id === selectedId));
  }
  render();
})();
</script>
</body>
</html>
`;
}
