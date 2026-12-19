/**
 * Graph lab browser runtime — SVG canvas renderer (guides, seams, pills/dots, diff rings, highlights) and bootstrap.
 */

export const RUNTIME_CANVAS = String.raw`
  function render() {
    dirSel.disabled = state.root === null;
    depthSel.disabled = state.root === null;
    renderFilterChips();

    const sceneKey = [
      state.root || "", state.dir, state.depth, state.layout, state.folding, state.diffOnly,
      state.query, [...state.kinds].sort().join(","), [...state.types].sort().join(","), [...state.open].sort().join(","),
    ].join("|");
    if (sceneKey !== lastSceneKey || !curScene || !curLayout) {
      const reach = walkScene();
      if (!reach) return;
      curScene = buildScene(reach);
      curLayout = computeLayout(curScene, state.layout);
      lastSceneKey = sceneKey;
    }
    const scene = curScene, layout = curLayout;
    statsEl.textContent = scene.nodes.size + "/" + graph.nodes.length + " nodes · " + scene.edges.length + "/" + graph.edges.length + " seams";
    renderLegend(scene);

    const askResult = state.tab === "ask" ? computeAsk() : { summary: "", rows: [], highlight: null };
    let hlNodes = null, hlEdges = null;
    if (state.hoveredNode && scene.nodes.has(state.hoveredNode)) {
      hlNodes = new Set([state.hoveredNode]); hlEdges = new Set();
      for (const e of scene.edges) {
        if (e.from === state.hoveredNode || e.to === state.hoveredNode) { hlEdges.add(e.id); hlNodes.add(e.from); hlNodes.add(e.to); }
      }
    } else if (askResult.highlight) {
      hlNodes = new Set(); hlEdges = new Set();
      for (const id of askResult.highlight.nodes) { const s = scene.memberOf.get(id); if (s) hlNodes.add(s); }
      for (const id of askResult.highlight.edges) { const s = scene.memberOf.get(id); if (s) hlEdges.add(s); }
    } else if (state.selected && scene.nodes.has(state.selected)) {
      hlNodes = new Set([state.selected]); hlEdges = new Set();
      for (const e of scene.edges) {
        if (e.from === state.selected || e.to === state.selected) { hlEdges.add(e.id); hlNodes.add(e.from); hlNodes.add(e.to); }
      }
    }
    const cutSet = askResult.cut ? new Set([...askResult.cut].map((id) => scene.memberOf.get(id)).filter(Boolean)) : null;
    const lostSet = askResult.lost ? new Set([...askResult.lost].map((id) => scene.memberOf.get(id)).filter(Boolean)) : null;

    viewportG.innerHTML = "";

    const guidesG = elSvg("g", { "pointer-events": "none" });
    for (const g of layout.guides) {
      if (g.kind === "ring") {
        guidesG.append(elSvg("circle", { r: g.r, fill: "none", stroke: "var(--color-rule)", "stroke-opacity": 0.65, "stroke-dasharray": "3 7", "vector-effect": "non-scaling-stroke" }));
        const t = elSvg("text", { y: -g.r - 10, "text-anchor": "middle", fill: "var(--color-ink-3)", "font-family": "var(--font-mono)", "font-size": 10.5, "letter-spacing": "0.08em" });
        t.textContent = g.text.toUpperCase();
        guidesG.append(t);
      } else {
        const t = elSvg("text", { x: g.x, y: g.top, "text-anchor": "middle", fill: "var(--color-ink-3)", "font-family": "var(--font-mono)", "font-size": 10.5, "letter-spacing": "0.08em" });
        t.textContent = g.text.toUpperCase();
        guidesG.append(t);
      }
    }
    viewportG.append(guidesG);

    const rank = (e) => (e.role === "cross" ? 0 : e.role === "next" ? 1 : 2);
    for (const e of [...scene.edges].sort((a, b) => rank(a) - rank(b))) {
      const route = layout.routes.get(e.id);
      if (!route) continue;
      const lit = hlEdges === null ? null : hlEdges.has(e.id);
      const isCut = cutSet ? cutSet.has(e.id) : false;
      const mark = diffEdgeMarks.get(e.id);
      const color = isCut ? "var(--color-danger)" : mark === "added" ? "var(--color-added)" : mark === "removed" ? "var(--color-removed)" : mark === "changed" ? "var(--color-changed)" : (typeColors[e.type] || "var(--color-ink-3)");
      const marker = isCut ? "danger" : mark || e.type;
      const opacity = lit === null ? (e.role === "cross" ? 0.65 : 0.9) : lit ? 1 : 0.08;
      const w = widthOf(e.type) * (e.members.length > 1 ? 1.5 : 1) * (lit ? 1.35 : 1) * (state.selectedEdge === e.id ? 1.6 : 1) * (mark ? 1.25 : 1);
      const dash = isCut ? "3 4" : mark === "removed" ? "4 3" : dashOf(e.type, e.edge?.via, e.edge?.provenance);
      const g = elSvg("g", { opacity });
      g.append(elSvg("path", { d: route.d, fill: "none", stroke: color, "stroke-width": w, "stroke-dasharray": dash, "stroke-linecap": "round", "marker-end": "url(#gl-arrow-" + marker + ")" }));
      const hit = elSvg("path", { d: route.d, fill: "none", stroke: "transparent", "stroke-width": 14, "vector-effect": "non-scaling-stroke", style: "cursor:pointer" });
      hit.addEventListener("pointerenter", (ev) => { const r = svg.getBoundingClientRect(); showSeamTip(e, ev.clientX - r.left, ev.clientY - r.top); });
      hit.addEventListener("pointermove", (ev) => { const r = svg.getBoundingClientRect(); showSeamTip(e, ev.clientX - r.left, ev.clientY - r.top); });
      hit.addEventListener("pointerleave", () => seamTip.classList.add("hidden"));
      hit.addEventListener("click", (ev) => { ev.stopPropagation(); state.selectedEdge = e.id; state.selected = null; state.tab = "inspector"; render(); });
      g.append(hit);
      const chipText = [e.members.length > 1 ? "×" + e.members.length : null, e.edge?.via || null, mark ? (mark === "added" ? "+" : mark === "removed" ? "−" : "~") : null].filter(Boolean).join(" · ");
      if (chipText && (lit ?? true)) {
        const cg = elSvg("g", { class: "graph-lab-chip", "pointer-events": "none", style: "--chip-x:" + route.mid.x + "px;--chip-y:" + route.mid.y + "px;" + (vp.k >= 1.3 ? "" : "display:none;") });
        const cw = chipText.length * 6.4 + 14;
        cg.append(elSvg("rect", { x: -cw / 2, y: -8, width: cw, height: 16, rx: 8, fill: "var(--color-panel)", stroke: color, "stroke-opacity": 0.6 }));
        const ct = elSvg("text", { "text-anchor": "middle", "dominant-baseline": "central", "font-size": 10, fill: "var(--color-ink-2)", "font-family": "var(--font-mono)" });
        ct.textContent = chipText;
        cg.append(ct);
        g.append(cg);
      }
      viewportG.append(g);
    }

    const dot = layout.shape === "dot";
    for (const n of scene.nodes.values()) {
      const b = layout.boxes.get(n.id);
      if (!b) continue;
      const isLost = lostSet ? lostSet.has(n.id) : false, lit = hlNodes === null ? null : hlNodes.has(n.id);
      const opacity = isLost ? 1 : lit === null ? 1 : lit ? 1 : 0.16;
      const svc = n.kind === "service", secret = n.secrets > 0, isRoot = n.id === scene.root, isSel = n.id === state.selected;
      const mark = diffNodeMarks.get(n.id);
      const accent = n.kind === "config_key" && secret ? "var(--gl-secret)" : (kindColors[n.kind] || "var(--color-ink-3)");
      const g = elSvg("g", { opacity, style: "cursor:pointer" });

      const addRing = (pad, stroke, dash, fill) => {
        if (dot) g.append(elSvg("circle", { cx: b.x, cy: b.y, r: b.w / 2 + pad, fill: fill || "none", stroke, "stroke-width": 1.6, "stroke-dasharray": dash }));
        else g.append(elSvg("rect", { x: b.x - b.w / 2 - pad, y: b.y - b.h / 2 - pad, width: b.w + pad * 2, height: b.h + pad * 2, rx: svc ? 10 + pad : (b.h + pad * 2) / 2, fill: fill || "none", stroke, "stroke-width": 1.6, "stroke-dasharray": dash }));
      };
      if (isLost) addRing(5, "var(--color-danger)", undefined, "color-mix(in oklab, var(--color-danger) 14%, transparent)");
      if (mark) addRing(3, mark === "added" ? "var(--color-added)" : mark === "removed" ? "var(--color-removed)" : "var(--color-changed)", mark === "removed" ? "4 3" : undefined);
      if (isSel) addRing(5, "var(--color-ink)", "4 3");

      if (dot) {
        g.append(elSvg("circle", { cx: b.x, cy: b.y, r: b.w / 2, fill: svc ? accent : "var(--color-panel)", stroke: isRoot ? "var(--color-gold)" : accent, "stroke-width": isRoot ? 3 : 1.4, "stroke-dasharray": n.fold ? "3 2" : undefined }));
        const lbl = layout.labels.get(n.id);
        if (lbl) {
          const t = elSvg("text", {
            x: b.x, y: b.y, dx: lbl.anchor === "start" ? b.w / 2 + 6 : -(b.w / 2 + 6),
            "text-anchor": lbl.anchor, "dominant-baseline": "central",
            transform: "rotate(" + lbl.angle + " " + b.x + " " + b.y + ")",
            "font-size": isRoot ? 16 : svc ? 13 : 11, "font-weight": svc ? 600 : 400,
            fill: svc ? "var(--color-ink)" : "var(--color-ink-2)", "paint-order": "stroke", stroke: "var(--color-ground)", "stroke-width": 4,
          });
          t.textContent = trunc(n.name, 30) + (n.fold && secret ? " · " + n.secrets + " secret" : "");
          g.append(t);
        }
      } else {
        g.append(elSvg("rect", {
          x: b.x - b.w / 2, y: b.y - b.h / 2, width: b.w, height: b.h, rx: svc ? 10 : b.h / 2,
          fill: "var(--color-panel)",
          stroke: isRoot ? "var(--color-gold)" : svc ? "color-mix(in oklab, var(--gl-service) 45%, transparent)" : "var(--color-hairline-strong)",
          "stroke-width": isRoot ? 2 : 1, "stroke-dasharray": n.fold ? "4 3" : undefined,
        }));
        if (svc) g.append(elSvg("rect", { x: b.x - b.w / 2, y: b.y - b.h / 2 + 8, width: 3, height: b.h - 16, rx: 1.5, fill: accent }));
        const iconKey = n.fold ? "fold" : n.kind === "config_key" && secret ? "secret" : (ICON_PATHS[n.kind] ? n.kind : "other");
        const iconSize = svc ? 14 : 12;
        const iconSvg = elSvg("svg", { x: b.x - b.w / 2 + (svc ? 12 : 10), y: b.y - iconSize / 2, width: iconSize, height: iconSize, viewBox: "0 0 24 24", fill: "none", stroke: accent, "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round" });
        iconSvg.innerHTML = ICON_PATHS[iconKey];
        g.append(iconSvg);
        const t = elSvg("text", {
          x: b.x - b.w / 2 + (svc ? 32 : 27), y: b.y, "dominant-baseline": "central",
          "font-size": svc ? 13 : 11.5, "font-weight": svc ? 600 : 400, fill: svc ? "var(--color-ink)" : "var(--color-ink-2)",
        });
        t.textContent = trunc(n.name, Math.floor((b.w - (svc ? 44 : 38)) / (svc ? 7.4 : 6.4)));
        g.append(t);
        if (n.fold && secret) {
          const st = elSvg("text", { x: b.x + b.w / 2 - 10, y: b.y, "text-anchor": "end", "dominant-baseline": "central", "font-size": 10, fill: "var(--gl-secret)" });
          st.textContent = String(n.secrets);
          g.append(st);
        }
      }
      g.addEventListener("pointerenter", () => { state.hoveredNode = n.id; render(); });
      g.addEventListener("pointerleave", () => { if (state.hoveredNode === n.id) { state.hoveredNode = null; render(); } });
      g.addEventListener("click", (ev) => {
        ev.stopPropagation(); if (didDrag) return;
        state.selected = n.id; state.selectedEdge = null; state.tab = "inspector"; render();
      });
      g.addEventListener("dblclick", (ev) => {
        ev.stopPropagation();
        if (n.fold) { state.open.add(n.id); state.selected = null; render(); return; }
        state.root = state.root === n.id ? null : n.id; rootSel.value = state.root || ""; state.open.clear(); render();
      });
      viewportG.append(g);
    }

    renderAside(scene, askResult);

    if (sceneKey !== lastFitKey) { lastFitKey = sceneKey; fitTo(layout.bounds); }
    else { applyTransform(); }
  }

  window.addEventListener("resize", () => { if (curLayout) applyTransform(); });
  render();
`;
