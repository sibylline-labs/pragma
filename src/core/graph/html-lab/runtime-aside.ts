/**
 * Graph lab browser runtime — filter chips, legend, seam hover card, and Inspector/Ask sidebar.
 */

export const RUNTIME_ASIDE = String.raw`
  function renderFilterChips() {
    const kCounts = new Map();
    for (const n of graph.nodes) kCounts.set(n.kind, (kCounts.get(n.kind) || 0) + 1);
    filterKindsEl.innerHTML = '<span class="gl-filter-label">Nodes</span>';
    for (const k of presentKinds) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "gl-chip" + (state.kinds.has(k) ? "" : " off");
      chip.innerHTML = '<span class="gl-chip-dot" style="background:' + (kindColors[k] || "var(--color-ink-3)") + '"></span>' + esc(asLabel(KIND_PLURAL[k] || k)) + ' <span class="gl-chip-count">' + (kCounts.get(k) || 0) + "</span>";
      chip.addEventListener("click", () => { if (state.kinds.has(k)) state.kinds.delete(k); else state.kinds.add(k); render(); });
      filterKindsEl.append(chip);
    }
    const tCounts = new Map();
    for (const e of graph.edges) tCounts.set(e.type, (tCounts.get(e.type) || 0) + 1);
    filterTypesEl.innerHTML = '<span class="gl-filter-label">Seams</span>';
    for (const t of presentTypes) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "gl-chip" + (state.types.has(t) ? "" : " off");
      chip.innerHTML = '<span class="gl-chip-dot" style="background:' + (typeColors[t] || "var(--color-ink-3)") + '"></span>' + esc(asLabel(TYPE_WORD[t] || t)) + ' <span class="gl-chip-count">' + (tCounts.get(t) || 0) + "</span>";
      chip.addEventListener("click", () => { if (state.types.has(t)) state.types.delete(t); else state.types.add(t); render(); });
      filterTypesEl.append(chip);
    }
  }

  function renderLegend(scene) {
    const types = [...new Set(scene.edges.map((e) => e.type))];
    const vias = [...new Set(scene.edges.flatMap((e) => (e.edge && e.edge.via ? [e.edge.via] : [])))].sort();
    const derived = scene.edges.some((e) => e.edge && e.edge.provenance !== "authored" && e.type !== "inherits");
    const lineSvg = (color, dash, w) => '<svg width="26" height="8" aria-hidden="true"><line x1="1" y1="4" x2="25" y2="4" stroke="' + color + '" stroke-width="' + (w || 1.6) + '"' + (dash ? ' stroke-dasharray="' + dash + '"' : "") + ' stroke-linecap="round"/></svg>';
    let html = "";
    for (const t of types) html += '<div class="gl-legend-row">' + lineSvg(typeColors[t] || "var(--color-ink-3)", t === "inherits" ? "5 3" : "", widthOf(t)) + "<span>" + esc(asLabel(TYPE_WORD[t] || t)) + "</span></div>";
    for (const v of vias) html += '<div class="gl-legend-row">' + lineSvg("var(--color-ink-3)", dashOf("calls", v, "authored"), 1.5) + "<span>Via " + esc(v) + "</span></div>";
    if (derived) html += '<div class="gl-legend-row">' + lineSvg("var(--color-ink-3)", "2 4", 1.5) + "<span>Derived, not authored</span></div>";
    if (diff) {
      html += '<div class="gl-legend-row">' + lineSvg("var(--color-added)", "", 2) + "<span>Added</span></div>";
      html += '<div class="gl-legend-row">' + lineSvg("var(--color-removed)", "4 3", 2) + "<span>Removed</span></div>";
      html += '<div class="gl-legend-row">' + lineSvg("var(--color-changed)", "", 2) + "<span>Changed</span></div>";
    }
    html += '<div class="gl-legend-hint">Click to inspect · double-click to walk from it · F to fit</div>';
    legendBody.innerHTML = html;
  }

  function showSeamTip(e, cx, cy) {
    const s = e.edge, mark = diffEdgeMarks.get(e.id);
    const facts = s ? [
      mark ? mark.toUpperCase() : null,
      s.via ? "via " + s.via : null,
      s.provenance && s.provenance !== "authored" ? s.provenance : null,
      s.gated_by === undefined ? "states no gate" : s.gated_by.length === 0 ? "stated ungated" : "gated by " + s.gated_by.length,
      s.contract ? "contract" : null,
      s.events && s.events.length ? s.events.length + " event(s)" : null,
      s.role ? "role " + s.role : null,
    ].filter(Boolean) : [e.members.length + " seams, folded"];
    const decl = s && s.declarations && s.declarations[0];
    seamTip.innerHTML =
      '<div class="gl-seam-tip-title">' + esc(nameOf(e.from)) + ' <span style="color:' + (typeColors[e.type] || "var(--color-ink)") + '">' + esc(e.type.replace(/_/g, " ")) + "</span> " + esc(nameOf(e.to)) + "</div>" +
      '<div class="gl-seam-tip-meta">' + esc(facts.join(" · ")) + "</div>" +
      (decl ? '<div class="gl-seam-tip-site">' + esc(decl.path + (decl.symbol ? "#" + decl.symbol : "")) + "</div>" : "");
    seamTip.style.left = Math.min(stage.clientWidth - 260, cx + 14) + "px";
    seamTip.style.top = Math.min(stage.clientHeight - 90, cy + 14) + "px";
    seamTip.classList.remove("hidden");
  }

  function renderFieldDiffs(fields) {
    if (!fields || !fields.length) return "";
    return '<h2>Changed fields (' + fields.length + ')</h2><ul class="gl-list">' + fields.map((fc) =>
      '<li class="static"><div class="gl-field-diff"><span class="gl-field-name">' + esc(fc.field) + "</span>" +
      '<span class="gl-field-old">− ' + esc(Object.prototype.hasOwnProperty.call(fc, "left") ? JSON.stringify(fc.left) : "(absent)") + "</span>" +
      '<span class="gl-field-new">+ ' + esc(Object.prototype.hasOwnProperty.call(fc, "right") ? JSON.stringify(fc.right) : "(absent)") + "</span></div></li>"
    ).join("") + "</ul>";
  }

  function renderAside(scene, askResult) {
    document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-tab") === state.tab));
    if (state.tab === "ask") {
      const lenses = [
        ...(diff ? [{ id: "diff", label: "Diff" }] : []),
        { id: "relies", label: "Relies on" }, { id: "cut", label: "Failure cut" }, { id: "secrets", label: "Secrets" },
        ...(graph.nodes.some((n) => n.kind === "event") ? [{ id: "q-trace", label: "Q-Trace" }, { id: "g-liveness", label: "G-Liveness" }] : []),
        ...(graph.edges.some((e) => e.events && e.events.length) ? [{ id: "q-pipe", label: "Q-Pipe" }] : []),
        ...(graph.nodes.some((n) => n.kind === "entrypoint") ? [{ id: "q-surface", label: "Q-Surface" }, { id: "q-reach", label: "Q-Reach" }] : []),
      ];
      let html = '<div class="gl-ask-btns">' + lenses.map((l) => '<button type="button" class="gl-ask-btn' + (state.ask === l.id ? " active" : "") + '" data-ask="' + l.id + '">' + esc(l.label) + "</button>").join("") + "</div>";
      html += '<p class="gl-ask-summary">' + esc(askResult.summary) + "</p>";
      html += '<ul class="gl-list">' + (askResult.rows.length
        ? askResult.rows.map((r) => '<li data-jump-node="' + esc(r.targetNode || "") + '" data-jump-edge="' + esc(r.targetEdge || "") + '"><div>' + (r.badge ? '<span class="gl-badge gl-badge-' + r.badge + '">' + esc(r.badge) + "</span> " : "") + "<strong>" + esc(r.title) + '</strong></div><span class="gl-list-meta">' + esc(r.meta) + "</span></li>").join("")
        : '<li class="static"><span class="gl-list-meta">No matching rows</span></li>') + "</ul>";
      asideBody.innerHTML = html;
      asideBody.querySelectorAll("[data-ask]").forEach((b) => b.addEventListener("click", () => { state.ask = b.getAttribute("data-ask"); render(); }));
      asideBody.querySelectorAll("[data-jump-node]").forEach((li) => li.addEventListener("click", () => {
        const nid = li.getAttribute("data-jump-node"), eid = li.getAttribute("data-jump-edge");
        if (nid) { state.selected = nid; state.selectedEdge = null; state.tab = "inspector"; render(); }
        else if (eid) { state.selectedEdge = eid; state.selected = null; state.tab = "inspector"; render(); }
      }));
      return;
    }
    if (state.selectedEdge) {
      const e = idx.edges.get(state.selectedEdge), se = scene.edges.find((x) => x.id === state.selectedEdge);
      if (!e && se) {
        asideBody.innerHTML = '<h2>Folded seams (' + se.members.length + ')</h2><ul class="gl-list">' + se.members.map((mid) => {
          const me = idx.edges.get(mid);
          return '<li class="static"><strong>' + esc(me ? nameOf(me.from) + " → " + nameOf(me.to) : mid) + '</strong><span class="gl-list-meta">' + esc(me ? me.type : "") + "</span></li>";
        }).join("") + "</ul>";
        return;
      }
      if (e) {
        const mark = diffEdgeMarks.get(e.id);
        const decls = (e.declarations || []).map((d) => '<li class="static gl-mono">' + esc(d.path + (d.symbol ? "#" + d.symbol : "")) + "</li>").join("");
        asideBody.innerHTML =
          '<h2>Seam ' + (mark ? '<span class="gl-badge gl-badge-' + mark + '">' + esc(mark) + "</span>" : "") + '</h2><div class="gl-kv">' +
          '<span class="gl-k">Type</span><span>' + esc(e.type) + '</span><span class="gl-k">From</span><span class="gl-mono">' + esc(e.from) + '</span><span class="gl-k">To</span><span class="gl-mono">' + esc(e.to) + "</span>" +
          (e.via ? '<span class="gl-k">Via</span><span>' + esc(e.via) + "</span>" : "") +
          (e.contract ? '<span class="gl-k">Contract</span><span class="gl-mono">' + esc(e.contract) + "</span>" : "") +
          '<span class="gl-k">Gate</span><span>' + esc(e.gated_by === undefined ? "unstated" : e.gated_by.length === 0 ? "open (stated [])" : e.gated_by.join(", ")) + "</span>" +
          (e.events && e.events.length ? '<span class="gl-k">Events</span><span class="gl-mono">' + esc(e.events.join(", ")) + "</span>" : "") +
          (e.subjects && e.subjects.length ? '<span class="gl-k">Subjects</span><span class="gl-mono">' + esc(e.subjects.join(", ")) + "</span>" : "") +
          (e.role ? '<span class="gl-k">Role</span><span>' + esc(e.role) + "</span>" : "") +
          (e.carries && e.carries.length ? '<span class="gl-k">Carries</span><span class="gl-mono">' + esc(e.carries.map((c) => c.object + "@" + c.form).join(", ")) + "</span>" : "") +
          '</div><div class="gl-actions-row"><button type="button" class="gl-btn" data-jump="' + esc(e.from) + '">Inspect ' + esc(nameOf(e.from)) + '</button><button type="button" class="gl-btn" data-jump="' + esc(e.to) + '">Inspect ' + esc(nameOf(e.to)) + "</button></div>" +
          renderFieldDiffs(diffEdgeFields.get(e.id)) +
          "<h2>Declarations (" + (e.declarations || []).length + ')</h2><ul class="gl-list">' + (decls || '<li class="static gl-list-meta">none</li>') + "</ul>";
        asideBody.querySelectorAll("[data-jump]").forEach((b) => b.addEventListener("click", () => { state.selected = b.getAttribute("data-jump"); state.selectedEdge = null; render(); }));
        return;
      }
    }
    if (state.selected && scene.nodes.get(state.selected)?.fold) {
      const fn = scene.nodes.get(state.selected);
      asideBody.innerHTML =
        "<h2>Folded " + esc(KIND_PLURAL[fn.kind] || fn.kind) + " (" + fn.members.length + ')</h2><div class="gl-actions-row"><button type="button" class="gl-btn active" id="gl-unfold-btn">Expand fan on canvas</button></div><ul class="gl-list">' +
        fn.members.map((id) => '<li data-jump="' + esc(id) + '"><strong>' + esc(nameOf(id)) + '</strong><span class="gl-list-meta">' + esc(id) + "</span></li>").join("") + "</ul>";
      document.getElementById("gl-unfold-btn").addEventListener("click", () => { state.open.add(fn.id); state.selected = null; render(); });
      asideBody.querySelectorAll("[data-jump]").forEach((li) => li.addEventListener("click", () => { state.open.add(fn.id); state.selected = li.getAttribute("data-jump"); render(); }));
      return;
    }
    const node = state.selected ? idx.nodes.get(state.selected) : null;
    if (!node) {
      asideBody.innerHTML = '<h2>Inspector</h2><p class="gl-ask-summary">Click any node or seam to inspect its SRN, metadata, declarations, and neighbours. Double-click a node to walk from it, or switch to <strong>Ask</strong> for graph lenses.</p>';
      return;
    }
    const incoming = idx.in.get(node.id) || [], outgoing = idx.out.get(node.id) || [], mark = diffNodeMarks.get(node.id);
    const edgeLi = (e, target) => '<li data-jump="' + esc(target) + '"><div><strong>' + esc(e.type) + "</strong>" + (e.via ? " (" + esc(e.via) + ")" : "") + " — " + esc(nameOf(target)) + '</div><span class="gl-list-meta">' + esc(target) + "</span></li>";
    const decls = (node.declarations || []).map((d) => '<li class="static gl-mono">' + esc(d.path + (d.symbol ? "#" + d.symbol : "")) + "</li>").join("");
    asideBody.innerHTML =
      "<h2>" + esc(asLabel(KIND_WORD[node.kind] || node.kind)) + " " + (mark ? '<span class="gl-badge gl-badge-' + mark + '">' + esc(mark) + "</span>" : "") +
      '</h2><div class="gl-actions-row"><button type="button" class="gl-btn" id="gl-reroot-btn">' + (state.root === node.id ? "Reset to whole estate" : "Walk from this node") + '</button></div><div class="gl-kv">' +
      '<span class="gl-k">Name</span><span>' + esc(node.name) + '</span><span class="gl-k">SRN</span><span class="gl-mono">' + esc(node.id) + "</span>" +
      (node.owner ? '<span class="gl-k">Owner</span><span>' + esc(node.owner) + "</span>" : "") +
      (node.key_type ? '<span class="gl-k">Key type</span><span>' + esc(node.key_type) + "</span>" : "") +
      (node.category ? '<span class="gl-k">Category</span><span>' + esc(node.category) + "</span>" : "") +
      (node.trust_boundary ? '<span class="gl-k">Boundary</span><span>' + esc(node.trust_boundary) + "</span>" : "") +
      (node.envelope ? '<span class="gl-k">Envelope</span><span class="gl-mono">' + esc(node.envelope) + "</span>" : "") +
      (node.kind === "entrypoint" ? (
        '<span class="gl-k">Exposure</span><span>' + esc(node.exposure || "unstated") + "</span>" +
        '<span class="gl-k">Auth</span><span>' + esc((node.auth || []).map((a) => a.kind + (a.verified_by ? " → " + a.verified_by : "") + (a.because ? " (" + a.because + ")" : "")).join(", ") || "unstated") + "</span>" +
        '<span class="gl-k">Principals</span><span>' + esc((node.principals || []).join(", ") || "unstated") + "</span>" +
        (node.impact_floor ? '<span class="gl-k">Impact floor</span><span class="gl-mono">' + esc(node.impact_floor) + "</span>" : "")
      ) : "") +
      "</div>" + renderFieldDiffs(diffNodeFields.get(node.id)) +
      "<h2>Outgoing (" + outgoing.length + ')</h2><ul class="gl-list">' + (outgoing.map((e) => edgeLi(e, e.to)).join("") || '<li class="static gl-list-meta">none</li>') + "</ul>" +
      "<h2>Incoming (" + incoming.length + ')</h2><ul class="gl-list">' + (incoming.map((e) => edgeLi(e, e.from)).join("") || '<li class="static gl-list-meta">none</li>') + "</ul>" +
      "<h2>Declarations (" + (node.declarations || []).length + ')</h2><ul class="gl-list">' + (decls || '<li class="static gl-list-meta">none</li>') + "</ul>";
    document.getElementById("gl-reroot-btn").addEventListener("click", () => {
      state.root = state.root === node.id ? null : node.id; rootSel.value = state.root || ""; state.open.clear(); render();
    });
    asideBody.querySelectorAll("[data-jump]").forEach((li) => li.addEventListener("click", () => { state.selected = li.getAttribute("data-jump"); state.selectedEdge = null; render(); }));
  }
`;
