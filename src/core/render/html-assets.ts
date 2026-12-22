/**
 * Inline CSS and client-side interactive SVG explorer runtime for `renderV1Html`.
 * Self-contained with zero CDN assets or external network requests. Zero I/O.
 */

export const V1_HTML_CSS = `
:root {
  --bg: #0c1017; --surface: #141a24; --surface-2: #1c2432; --border: #283347;
  --text: #e6edf3; --muted: #8b949e; --accent: #58a6ff;
  --door: #fb923c; --svc: #60a5fa; --res: #4ade80; --secret: #fbbf24;
  --obj: #c084fc; --wire: #38bdf8; --flag: #a78bfa; --config: #94a3b8;
  --err: #f85149; --warn: #d29922; --ok: #3fb950;
}
[data-theme="light"] {
  --bg: #f6f8fa; --surface: #ffffff; --surface-2: #eef2f6; --border: #d0d7de;
  --text: #1f2328; --muted: #57606a; --accent: #0969da;
}
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text); font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
body { display: flex; flex-direction: column; overflow: hidden; }
.bar { display: flex; align-items: center; gap: 10px; padding: 10px 14px; background: var(--surface); border-bottom: 1px solid var(--border); flex-wrap: wrap; }
.bar h1 { margin: 0; font-size: 14px; font-weight: 600; }
.pill { padding: 2px 8px; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--border); font-size: 11px; color: var(--muted); }
.pill.err { border-color: var(--err); color: var(--err); }
.pill.ok { border-color: var(--ok); color: var(--ok); }
.controls { display: flex; gap: 6px; margin-left: auto; align-items: center; }
.input, .btn { background: var(--surface-2); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 5px 9px; font-size: 12px; }
.btn { cursor: pointer; }
.btn:hover, .btn.active { border-color: var(--accent); color: var(--accent); }
.main { flex: 1; display: grid; grid-template-columns: 1fr 370px; min-height: 0; }
.stage { position: relative; overflow: hidden; background: radial-gradient(circle at 20% 20%, rgba(88,166,255,0.06), transparent 45%), var(--bg); }
svg#canvas { width: 100%; height: 100%; cursor: grab; display: block; }
svg#canvas:active { cursor: grabbing; }
.node-g { cursor: pointer; }
.node-rect { stroke-width: 1.5; rx: 8; ry: 8; fill: var(--surface); }
.node-g.selected .node-rect { stroke-width: 2.8; filter: drop-shadow(0 0 6px rgba(88,166,255,0.45)); }
.node-title { fill: var(--text); font-size: 12px; font-weight: 600; }
.node-sub { fill: var(--muted); font-size: 10px; }
.edge-path { fill: none; stroke-width: 1.8; cursor: pointer; }
.edge-path.selected { stroke-width: 3.2; }
.edge-path.alarm { stroke: var(--err) !important; stroke-width: 2.6; }
.edge-lbl { fill: var(--muted); font-size: 10px; pointer-events: none; }
.edge-lbl.alarm { fill: var(--err); font-weight: 700; }
.aside { display: flex; flex-direction: column; border-left: 1px solid var(--border); background: var(--surface); min-height: 0; }
.tabs { display: flex; border-bottom: 1px solid var(--border); }
.tabs button { flex: 1; padding: 9px; background: none; border: 0; color: var(--muted); cursor: pointer; font-weight: 600; border-bottom: 2px solid transparent; }
.tabs button.active { color: var(--accent); border-bottom-color: var(--accent); }
.panel { flex: 1; overflow: auto; padding: 12px 14px; }
.kv { margin: 0 0 10px; }
.kv dt { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin-top: 8px; }
.kv dd { margin: 2px 0 0; word-break: break-word; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 11px; margin: 2px 4px 2px 0; background: var(--surface-2); border: 1px solid var(--border); }
.badge.err { border-color: var(--err); color: var(--err); }
.badge.warn { border-color: var(--warn); color: var(--warn); }
.badge.ok { border-color: var(--ok); color: var(--ok); }
.finding { padding: 9px 10px; border: 1px solid var(--border); border-radius: 6px; margin-bottom: 8px; background: var(--surface-2); }
.finding.error { border-left: 3px solid var(--err); }
.finding.warn { border-left: 3px solid var(--warn); }
.finding-head { display: flex; justify-content: space-between; gap: 6px; font-size: 11px; font-weight: 600; margin-bottom: 4px; }
.finding-msg { font-size: 12px; margin: 4px 0; }
.finding-fix { font-size: 11px; color: var(--muted); }
.zoom { position: absolute; right: 12px; bottom: 12px; display: flex; gap: 4px; }
`;

export const V1_HTML_RUNTIME = `
(() => {
  const data = JSON.parse(document.getElementById("pragma-v1-data").textContent);
  const { graph, findings, mermaid } = data;
  const svg = document.getElementById("canvas");
  const vp = document.getElementById("viewport");
  const panel = document.getElementById("panel");
  const searchEl = document.getElementById("search");
  const readsBtn = document.getElementById("toggle-reads");
  const themeBtn = document.getElementById("toggle-theme");

  const COLORS = {
    door: "var(--door)", svc: "var(--svc)", res: "var(--res)", secret: "var(--secret)",
    obj: "var(--obj)", wire: "var(--wire)", flag: "var(--flag)", config: "var(--config)"
  };
  const COL = { door: 0, svc: 1, res: 2, secret: 3, flag: 3, config: 3, obj: 4, wire: 4 };
  const esc = (s) => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");

  const state = { showReads: false, tab: findings.length ? "findings" : "inspector", selected: null, q: "", tx: 30, ty: 30, scale: 1 };
  const readTargets = new Set(graph.edges.filter((e) => e.type === "reads").map((e) => e.to));
  const objAliases = new Map(graph.nodes.filter((n) => n.kind === "obj" && n.alias).map((n) => [n.id, n.alias]));

  function fmtAnchor(expr) {
    if (!expr) return "none";
    if (expr.srn) {
      const held = expr.srn.startsWith("srn:secret:") || readTargets.has(expr.srn);
      const tag = held ? "estate" : "external";
      return expr.srn.replace(/^srn:/, "") + " [" + tag + (expr.env ? "," + expr.env : "") + (expr.observed === false ? ",UNOBSERVED" : "") + "]";
    }
    if (expr.allOf) return "allOf(" + expr.allOf.map(fmtAnchor).join(" & ") + ")";
    if (expr.anyOf) return "anyOf(" + expr.anyOf.map(fmtAnchor).join(" | ") + ")";
    return "none";
  }

  function hasAlarm(edge) {
    return findings.some((f) => (f.slug === "trust-unanchored-path" || f.slug === "trust-self-forgeable") && (f.symbol === edge.id || f.message.includes(edge.id)));
  }

  function visibleGraph() {
    const allowed = new Set(["door", "svc", "res"]);
    if (state.showReads) { allowed.add("secret"); allowed.add("flag"); allowed.add("config"); }
    const q = state.q.trim().toLowerCase();
    const nodes = graph.nodes.filter((n) => allowed.has(n.kind) && (!q || n.id.toLowerCase().includes(q) || n.name.toLowerCase().includes(q)));
    const ids = new Set(nodes.map((n) => n.id));
    const edges = graph.edges.filter((e) => (e.type === "calls" || state.showReads) && ids.has(e.from) && ids.has(e.to));
    return { nodes, edges };
  }

  function renderGraph() {
    const { nodes, edges } = visibleGraph();
    const cols = [[], [], [], [], []];
    for (const n of nodes) {
      const c = n.kind === "door" && (n.exposure === "binding" || n.exposure === "queue" || n.exposure === "cron") ? 2 : (COL[n.kind] ?? 1);
      cols[c].push(n);
    }
    const pos = new Map();
    const W = 210, H = 56, GX = 280, GY = 82;
    cols.forEach((col, ci) => {
      col.forEach((n, ri) => pos.set(n.id, { x: ci * GX, y: ri * GY, w: W, h: H }));
    });

    const ns = "http://www.w3.org/2000/svg";
    vp.innerHTML = "";
    const edgeLayer = document.createElementNS(ns, "g");
    const nodeLayer = document.createElementNS(ns, "g");
    vp.append(edgeLayer, nodeLayer);

    for (const e of edges) {
      const a = pos.get(e.from), b = pos.get(e.to);
      if (!a || !b) continue;
      const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2;
      const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
      const d = "M" + x1 + "," + y1 + " C" + (x1 + dx) + "," + y1 + " " + (x2 - dx) + "," + y2 + " " + x2 + "," + y2;
      const alarm = e.type === "calls" && hasAlarm(e);
      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", d);
      path.setAttribute("class", "edge-path" + (alarm ? " alarm" : "") + (state.selected?.id === e.id ? " selected" : ""));
      path.setAttribute("stroke", e.type === "reads" ? "var(--secret)" : "var(--accent)");
      if (e.type === "reads") path.setAttribute("stroke-dasharray", "5 4");
      path.setAttribute("marker-end", alarm ? "url(#arrow-err)" : "url(#arrow-ok)");
      path.addEventListener("click", () => { state.selected = { kind: "edge", id: e.id, item: e }; state.tab = "inspector"; update(); });
      edgeLayer.appendChild(path);

      const lbl = document.createElementNS(ns, "text");
      lbl.setAttribute("x", String((x1 + x2) / 2));
      lbl.setAttribute("y", String((y1 + y2) / 2 - 5));
      lbl.setAttribute("text-anchor", "middle");
      lbl.setAttribute("class", "edge-lbl" + (alarm ? " alarm" : ""));
      lbl.textContent = e.type === "calls" ? (e.via + (alarm ? " ⚠" : "")) : "reads";
      edgeLayer.appendChild(lbl);
    }

    for (const n of nodes) {
      const p = pos.get(n.id);
      const g = document.createElementNS(ns, "g");
      g.setAttribute("transform", "translate(" + p.x + "," + p.y + ")");
      g.setAttribute("class", "node-g" + (state.selected?.id === n.id ? " selected" : ""));
      const rect = document.createElementNS(ns, "rect");
      rect.setAttribute("width", String(p.w));
      rect.setAttribute("height", String(p.h));
      rect.setAttribute("class", "node-rect");
      rect.setAttribute("stroke", COLORS[n.kind] || "var(--border)");
      const t1 = document.createElementNS(ns, "text");
      t1.setAttribute("x", "12"); t1.setAttribute("y", "23"); t1.setAttribute("class", "node-title");
      t1.textContent = n.name.slice(0, 26);
      const t2 = document.createElementNS(ns, "text");
      t2.setAttribute("x", "12"); t2.setAttribute("y", "41"); t2.setAttribute("class", "node-sub");
      t2.textContent = n.kind + (n.exposure ? " · " + n.exposure : "") + (n.open ? " · open" : "");
      g.append(rect, t1, t2);
      g.addEventListener("click", () => { state.selected = { kind: "node", id: n.id, item: n }; state.tab = "inspector"; update(); });
      nodeLayer.appendChild(g);
    }
    vp.setAttribute("transform", "translate(" + state.tx + "," + state.ty + ") scale(" + state.scale + ")");
  }

  function renderPanel() {
    document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.tab));
    if (state.tab === "findings") {
      if (!findings.length) { panel.innerHTML = '<p class="pill ok">0 findings — all 6 gates clean.</p>'; return; }
      panel.innerHTML = findings.map((f) => (
        '<div class="finding ' + esc(f.tier) + '">' +
        '<div class="finding-head"><span>' + esc(f.gate) + ' · ' + esc(f.slug) + '</span><span>' + esc(f.tier.toUpperCase()) + '</span></div>' +
        '<div class="node-sub">' + esc(f.file) + ':' + f.line + ' (' + esc(f.symbol) + ')</div>' +
        '<div class="finding-msg">' + esc(f.message) + '</div>' +
        '<div class="finding-fix">Fix: ' + esc(f.fix) + '</div></div>'
      )).join("");
      return;
    }
    if (!state.selected) {
      panel.innerHTML = '<p style="color:var(--muted)">Click any node or edge to inspect in/out objects, wire envelope, guards, and derived trust anchors.</p>' +
        '<dl class="kv"><dt>Schema</dt><dd>' + esc(graph.schema_version) + '</dd><dt>Nodes</dt><dd>' + graph.nodes.length + '</dd><dt>Edges</dt><dd>' + graph.edges.length + '</dd><dt>Transitions</dt><dd>' + graph.transitions.length + '</dd></dl>';
      return;
    }
    const it = state.selected.item;
    if (state.selected.kind === "edge") {
      const fmtObj = (s) => { const base = s.split("#")[0].split("@")[0]; const al = objAliases.get(base); return al ? s + " (" + al + ")" : s; };
      panel.innerHTML = '<dl class="kv">' +
        '<dt>Edge</dt><dd>' + esc(it.id) + '</dd>' +
        '<dt>Type / Via</dt><dd>' + esc(it.type) + (it.via ? " · " + esc(it.via) : "") + '</dd>' +
        (it.type === "calls" ? (
          '<dt>In</dt><dd>' + (it.in.length ? it.in.map((s) => '<span class="badge">' + esc(fmtObj(s)) + '</span>').join("") : "∅") + '</dd>' +
          '<dt>Out</dt><dd>' + (it.out.length ? it.out.map((s) => '<span class="badge">' + esc(fmtObj(s)) + '</span>').join("") : "void") + '</dd>' +
          '<dt>Envelope</dt><dd>' + esc(it.envelope || "none") + '</dd>' +
          '<dt>Guards</dt><dd>' + (it.guards === undefined ? "unstated" : it.guards.length === 0 ? "[] (explicitly none)" : it.guards.map(esc).join(", ")) + '</dd>' +
          (it.open ? '<dt>Open</dt><dd>' + esc(it.open.because) + '</dd>' : "") +
          '<dt>Derived Trust Anchors</dt><dd>' + esc(fmtAnchor(it.trust_anchors)) + '</dd>'
        ) : '<dt>Required</dt><dd>' + String(Boolean(it.required)) + '</dd>') +
        '<dt>Declarations</dt><dd>' + it.declarations.map((d) => esc(d.path + ":" + d.line)).join("<br>") + '</dd></dl>';
    } else {
      panel.innerHTML = '<dl class="kv">' +
        '<dt>SRN</dt><dd>' + esc(it.id) + '</dd>' +
        '<dt>Kind / Owner</dt><dd>' + esc(it.kind) + ' · ' + esc(it.owner) + '</dd>' +
        (it.exposure ? '<dt>Exposure</dt><dd>' + esc(it.exposure) + '</dd>' : "") +
        (it.accepts ? '<dt>Accepts</dt><dd>' + it.accepts.map((s) => '<span class="badge">' + esc(s) + '</span>').join("") + '</dd>' : "") +
        (it.returns ? '<dt>Returns</dt><dd>' + it.returns.map((s) => '<span class="badge">' + esc(s) + '</span>').join("") + '</dd>' : "") +
        (it.envelope ? '<dt>Envelope</dt><dd>' + esc(it.envelope) + '</dd>' : "") +
        (it.guards !== undefined ? '<dt>Guards</dt><dd>' + (it.guards.length ? it.guards.map(esc).join(", ") : "[]") + '</dd>' : "") +
        (it.open ? '<dt>Open</dt><dd>' + esc(it.open.because) + '</dd>' : "") +
        (it.probe ? '<dt>Probe</dt><dd>' + esc(it.probe) + '</dd>' : "") +
        '<dt>Declarations</dt><dd>' + (it.declarations.length ? it.declarations.map((d) => esc(d.path + ":" + d.line)).join("<br>") : "derived") + '</dd></dl>';
    }
  }

  function update() { renderGraph(); renderPanel(); }

  let drag = null;
  svg.addEventListener("mousedown", (ev) => { if (ev.target === svg) drag = { x: ev.clientX - state.tx, y: ev.clientY - state.ty }; });
  window.addEventListener("mousemove", (ev) => { if (drag) { state.tx = ev.clientX - drag.x; state.ty = ev.clientY - drag.y; vp.setAttribute("transform", "translate(" + state.tx + "," + state.ty + ") scale(" + state.scale + ")"); } });
  window.addEventListener("mouseup", () => { drag = null; });
  document.getElementById("z-in").onclick = () => { state.scale = Math.min(2.5, state.scale * 1.2); update(); };
  document.getElementById("z-out").onclick = () => { state.scale = Math.max(0.35, state.scale / 1.2); update(); };
  document.getElementById("z-fit").onclick = () => { state.tx = 30; state.ty = 30; state.scale = 1; update(); };
  searchEl.oninput = () => { state.q = searchEl.value; renderGraph(); };
  readsBtn.onclick = () => { state.showReads = !state.showReads; readsBtn.classList.toggle("active", state.showReads); renderGraph(); };
  themeBtn.onclick = () => { const cur = document.documentElement.dataset.theme === "light" ? "dark" : "light"; document.documentElement.dataset.theme = cur; themeBtn.textContent = cur === "light" ? "Dark" : "Light"; };
  document.getElementById("copy-json").onclick = () => navigator.clipboard?.writeText(JSON.stringify(graph, null, 2));
  document.getElementById("copy-mmd").onclick = () => navigator.clipboard?.writeText(mermaid);
  document.querySelectorAll(".tabs button").forEach((b) => { b.onclick = () => { state.tab = b.dataset.tab; renderPanel(); }; });

  update();
})();
`;
