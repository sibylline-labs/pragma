/**
 * Graph lab browser runtime — DOM bindings, pan/zoom viewport, minimap, filter chips, legend, and seam tooltip.
 */

export const RUNTIME_CONTROLS = String.raw`
  const stage = document.getElementById("gl-stage");
  const svg = document.getElementById("gl-svg");
  const viewportG = document.getElementById("gl-viewport");
  const minimapSvg = document.getElementById("gl-minimap");
  const statsEl = document.getElementById("gl-stats");
  const zoomPctEl = document.getElementById("gl-zoom-pct");
  const rootSel = document.getElementById("gl-root");
  const dirSel = document.getElementById("gl-dir");
  const depthSel = document.getElementById("gl-depth");
  const searchIn = document.getElementById("gl-search");
  const filterBar = document.getElementById("gl-filterbar");
  const filterKindsEl = document.getElementById("gl-filter-kinds");
  const filterTypesEl = document.getElementById("gl-filter-types");
  const asideBody = document.getElementById("gl-aside-body");
  const seamTip = document.getElementById("gl-seam-tip");
  const legendBody = document.getElementById("gl-legend-body");
  const legendBtn = document.getElementById("gl-legend-toggle");
  const foldBtn = document.getElementById("gl-fold");
  const diffOnlyBtn = document.getElementById("gl-diff-only");
  const themeBtn = document.getElementById("gl-theme");

  function populateRootSelect() {
    rootSel.innerHTML = "";
    const allOpt = document.createElement("option");
    allOpt.value = "";
    allOpt.textContent = "Whole estate";
    rootSel.append(allOpt);
    const sorted = [...graph.nodes].sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || a.name.localeCompare(b.name));
    for (const n of sorted) {
      const opt = document.createElement("option");
      opt.value = n.id;
      opt.textContent = n.name + " (" + (KIND_WORD[n.kind] || n.kind) + ")";
      if (state.root === n.id) opt.selected = true;
      rootSel.append(opt);
    }
  }
  populateRootSelect();

  const vp = { x: 0, y: 0, k: 1 };
  let curLayout = null, curScene = null, lastSceneKey = "", lastFitKey = "";

  function applyTransform() {
    viewportG.setAttribute("transform", "translate(" + f(vp.x) + "," + f(vp.y) + ") scale(" + vp.k.toFixed(4) + ")");
    viewportG.style.setProperty("--gl-k", String(vp.k));
    zoomPctEl.textContent = Math.round(vp.k * 100) + "%";
    const showChips = vp.k >= 1.3;
    viewportG.querySelectorAll(".graph-lab-chip").forEach((c) => { c.style.display = showChips ? "" : "none"; });
    renderMinimap();
  }

  function fitTo(bounds) {
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const bw = Math.max(1, bounds.maxX - bounds.minX), bh = Math.max(1, bounds.maxY - bounds.minY);
    const k = Math.max(0.08, Math.min(rect.width / bw, rect.height / bh, 1.3));
    vp.k = k;
    vp.x = rect.width / 2 - k * (bounds.minX + bw / 2);
    vp.y = rect.height / 2 - k * (bounds.minY + bh / 2);
    applyTransform();
  }

  function zoomBy(factor, cx, cy) {
    const rect = stage.getBoundingClientRect();
    const mx = cx !== undefined ? cx : rect.width / 2, my = cy !== undefined ? cy : rect.height / 2;
    const k = Math.min(4, Math.max(0.08, vp.k * factor));
    vp.x = mx - ((mx - vp.x) * k) / vp.k;
    vp.y = my - ((my - vp.y) * k) / vp.k;
    vp.k = k;
    applyTransform();
  }

  function centreOn(wx, wy) {
    const rect = stage.getBoundingClientRect();
    vp.x = rect.width / 2 - wx * vp.k;
    vp.y = rect.height / 2 - wy * vp.k;
    applyTransform();
  }

  let drag = null, didDrag = false;
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    const rect = stage.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 0.6) {
      vp.x -= e.deltaX; vp.y -= e.deltaY; applyTransform(); return;
    }
    zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), mx, my);
  }, { passive: false });

  stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, moving: false };
    didDrag = false;
  });
  window.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!drag.moving) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
      drag.moving = true; didDrag = true;
    }
    vp.x += e.clientX - drag.x; vp.y += e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    applyTransform();
  });
  window.addEventListener("pointerup", () => { drag = null; });
  svg.addEventListener("click", (e) => {
    if (didDrag) return;
    if (e.target === svg) { state.selected = null; state.selectedEdge = null; render(); }
  });

  function renderMinimap() {
    if (!curLayout || !curScene) return;
    const W = 168, H = 108, b = curLayout.bounds;
    const bw = Math.max(1, b.maxX - b.minX), bh = Math.max(1, b.maxY - b.minY);
    const s = Math.min(W / bw, H / bh), ox = (W - bw * s) / 2, oy = (H - bh * s) / 2;
    minimapSvg.innerHTML = "";
    for (const n of curScene.nodes.values()) {
      const box = curLayout.boxes.get(n.id);
      if (!box) continue;
      const mark = diffNodeMarks.get(n.id);
      const fill = mark === "added" ? "var(--color-added)" : mark === "removed" ? "var(--color-removed)" : mark === "changed" ? "var(--color-changed)" : n.kind === "service" ? "var(--gl-service)" : "var(--color-ink-3)";
      minimapSvg.append(elSvg("rect", { x: ox + (box.x - b.minX) * s - Math.max(1, (box.w * s) / 2), y: oy + (box.y - b.minY) * s - 1, width: Math.max(2, box.w * s), height: 2, fill, opacity: 0.85 }));
    }
    const rect = stage.getBoundingClientRect();
    if (rect.width && rect.height) {
      const vx = -vp.x / vp.k, vy = -vp.y / vp.k;
      minimapSvg.append(elSvg("rect", {
        x: ox + (vx - b.minX) * s, y: oy + (vy - b.minY) * s,
        width: (rect.width / vp.k) * s, height: (rect.height / vp.k) * s,
        fill: "var(--color-ink)", "fill-opacity": 0.06, stroke: "var(--color-gold)", "stroke-opacity": 0.8,
      }));
    }
  }
  const panMinimap = (e) => {
    if (!curLayout) return;
    const W = 168, H = 108, b = curLayout.bounds;
    const bw = Math.max(1, b.maxX - b.minX), bh = Math.max(1, b.maxY - b.minY);
    const s = Math.min(W / bw, H / bh), ox = (W - bw * s) / 2, oy = (H - bh * s) / 2;
    const r = minimapSvg.getBoundingClientRect();
    centreOn((e.clientX - r.left - ox) / s + b.minX, (e.clientY - r.top - oy) / s + b.minY);
  };
  minimapSvg.addEventListener("pointerdown", (e) => { e.stopPropagation(); panMinimap(e); minimapSvg.setPointerCapture?.(e.pointerId); });
  minimapSvg.addEventListener("pointermove", (e) => { if (e.buttons === 1) { e.stopPropagation(); panMinimap(e); } });

  rootSel.addEventListener("change", () => { state.root = rootSel.value || null; state.open.clear(); render(); });
  dirSel.addEventListener("change", () => { state.dir = dirSel.value; render(); });
  depthSel.addEventListener("change", () => { state.depth = Number(depthSel.value); render(); });
  searchIn.addEventListener("input", () => { state.query = searchIn.value.trim().toLowerCase(); render(); });
  document.querySelectorAll("[data-layout]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.layout = btn.getAttribute("data-layout");
      document.querySelectorAll("[data-layout]").forEach((b) => b.classList.toggle("active", b === btn));
      render();
    });
  });
  document.getElementById("gl-filters-toggle").addEventListener("click", (e) => {
    state.filtersOpen = !state.filtersOpen;
    filterBar.classList.toggle("hidden", !state.filtersOpen);
    e.currentTarget.classList.toggle("active", state.filtersOpen);
  });
  foldBtn.addEventListener("click", () => { state.folding = !state.folding; foldBtn.classList.toggle("active", state.folding); render(); });
  if (diffOnlyBtn) {
    diffOnlyBtn.addEventListener("click", () => {
      state.diffOnly = !state.diffOnly;
      diffOnlyBtn.classList.toggle("active", state.diffOnly);
      diffOnlyBtn.textContent = state.diffOnly ? "Diff only" : "Full graph";
      render();
    });
  }
  themeBtn.addEventListener("click", () => {
    state.dark = !state.dark;
    document.documentElement.setAttribute("data-theme", state.dark ? "dark" : "light");
    themeBtn.textContent = state.dark ? "Paper" : "Night";
  });
  document.getElementById("gl-copy-mmd").addEventListener("click", (e) => {
    navigator.clipboard?.writeText(mermaid);
    const b = e.currentTarget; b.textContent = "Copied"; setTimeout(() => { b.textContent = "Mermaid"; }, 1100);
  });
  document.getElementById("gl-copy-json").addEventListener("click", (e) => {
    navigator.clipboard?.writeText(JSON.stringify(graph, null, 2));
    const b = e.currentTarget; b.textContent = "Copied"; setTimeout(() => { b.textContent = "JSON"; }, 1100);
  });
  document.getElementById("gl-zoom-in").addEventListener("click", () => zoomBy(1.3));
  document.getElementById("gl-zoom-out").addEventListener("click", () => zoomBy(1 / 1.3));
  document.getElementById("gl-fit").addEventListener("click", () => { if (curLayout) fitTo(curLayout.bounds); });
  legendBtn.addEventListener("click", () => {
    state.legendOpen = !state.legendOpen;
    legendBody.classList.toggle("hidden", !state.legendOpen);
    legendBtn.querySelector("span").textContent = state.legendOpen ? "–" : "+";
  });
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tab = btn.getAttribute("data-tab");
      document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b === btn));
      render();
    });
  });
  window.addEventListener("keydown", (e) => {
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || e.target.tagName === "TEXTAREA")) return;
    if (e.key === "f" || e.key === "F") { if (curLayout) fitTo(curLayout.bounds); }
    if (e.key === "Escape") { state.selected = null; state.selectedEdge = null; render(); }
  });
`;
