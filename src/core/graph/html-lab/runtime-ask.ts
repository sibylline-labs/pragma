/**
 * Graph lab browser runtime — analytical Ask lenses (Relies, Failure cut, Secrets, Q-Trace, Q-Pipe, G-Liveness, Q-Surface, Q-Reach, Diff).
 */

export const RUNTIME_ASK = String.raw`
  function bfs(start, step, edgeFilter) {
    const seen = new Set([start]), edges = new Set(), q = [start];
    while (q.length > 0) {
      const cur = q.shift();
      const list = (step === "out" ? idx.out.get(cur) : idx.in.get(cur)) || [];
      for (const e of list) {
        if (edgeFilter && !edgeFilter(e)) continue;
        const next = step === "out" ? e.to : e.from;
        edges.add(e.id);
        if (!seen.has(next)) { seen.add(next); q.push(next); }
      }
    }
    return { nodes: seen, edges };
  }

  function computeAsk() {
    const focus = state.selected || state.root;
    if (state.ask === "diff" && diff) {
      const rows = [];
      for (const [id, mark] of diffNodeMarks) rows.push({ id, title: nameOf(id), meta: mark + " · " + (idx.nodes.get(id)?.kind || "node"), badge: mark, targetNode: id });
      for (const [id, mark] of diffEdgeMarks) {
        const e = idx.edges.get(id);
        rows.push({ id, title: e ? nameOf(e.from) + " " + e.type + " " + nameOf(e.to) : id, meta: mark + " edge", badge: mark, targetEdge: id });
      }
      const nSet = new Set(diffTouchedNodes), eSet = new Set(diffEdgeMarks.keys());
      return {
        summary: "Diff: +" + diff.summary.added + " added, -" + diff.summary.removed + " removed, ~" + diff.summary.changed + " changed.",
        rows,
        highlight: nSet.size > 0 || eSet.size > 0 ? { nodes: nSet, edges: eSet } : null,
      };
    }
    if (state.ask === "relies") {
      if (!focus || !idx.nodes.has(focus)) {
        const hubs = [...graph.nodes]
          .filter((n) => n.kind === "service")
          .map((n) => ({ n, deg: (idx.in.get(n.id)?.length || 0) + (idx.out.get(n.id)?.length || 0) }))
          .sort((a, b) => b.deg - a.deg);
        return {
          summary: "Select or re-root on a node to trace its upstream dependents and downstream dependencies. Top services by degree:",
          rows: hubs.map(({ n, deg }) => ({ id: n.id, title: n.name, meta: deg + " seams · " + (idx.in.get(n.id)?.length || 0) + " in / " + (idx.out.get(n.id)?.length || 0) + " out", targetNode: n.id })),
          highlight: null,
        };
      }
      const down = bfs(focus, "out"), up = bfs(focus, "in");
      const nodes = new Set([...down.nodes, ...up.nodes]), edges = new Set([...down.edges, ...up.edges]);
      const rows = [...down.nodes].filter((id) => id !== focus).map((id) => ({ id, title: nameOf(id), meta: "depends on · " + (idx.nodes.get(id)?.kind || ""), targetNode: id }))
        .concat([...up.nodes].filter((id) => id !== focus).map((id) => ({ id, title: nameOf(id), meta: "depended on by · " + (idx.nodes.get(id)?.kind || ""), targetNode: id })));
      return {
        summary: nameOf(focus) + ": " + (down.nodes.size - 1) + " downstream dependencies, " + (up.nodes.size - 1) + " upstream dependents.",
        rows,
        highlight: { nodes, edges },
      };
    }
    if (state.ask === "cut") {
      if (!focus || !idx.nodes.has(focus)) {
        return { summary: "Select or re-root on a node to inspect its failure blast (nodes that depend on it).", rows: [], highlight: null };
      }
      const impact = bfs(focus, "in"), lost = new Set([...impact.nodes].filter((id) => id !== focus));
      const cut = new Set((idx.in.get(focus) || []).map((e) => e.id));
      return {
        summary: "If " + nameOf(focus) + " fails, " + lost.size + " upstream node(s) sit in its blast radius across " + cut.size + " incoming seam(s).",
        rows: [...lost].map((id) => ({ id, title: nameOf(id), meta: "impacted · " + (idx.nodes.get(id)?.kind || ""), targetNode: id })),
        highlight: { nodes: impact.nodes, edges: impact.edges },
        cut,
        lost,
      };
    }
    if (state.ask === "secrets") {
      const secrets = graph.nodes.filter((n) => n.kind === "config_key" && n.key_type === "secret");
      const nodes = new Set(), edges = new Set();
      for (const s of secrets) {
        nodes.add(s.id);
        for (const e of [...(idx.in.get(s.id) || []), ...(idx.out.get(s.id) || [])]) { edges.add(e.id); nodes.add(e.from); nodes.add(e.to); }
      }
      return {
        summary: secrets.length + " secret config key(s) touching " + [...nodes].filter((id) => idx.nodes.get(id)?.kind === "service").length + " service(s).",
        rows: secrets.map((s) => ({ id: s.id, title: s.name, meta: (s.owner || "no owner") + " · " + ((idx.in.get(s.id)?.length || 0) + (idx.out.get(s.id)?.length || 0)) + " holder(s)", targetNode: s.id })),
        highlight: nodes.size ? { nodes, edges } : null,
      };
    }
    if (state.ask === "q-trace") {
      const evs = graph.nodes.filter((n) => n.kind === "event");
      const focused = focus && idx.nodes.get(focus)?.kind === "event" ? [idx.nodes.get(focus)] : evs;
      const nodes = new Set(), edges = new Set();
      for (const ev of focused) {
        nodes.add(ev.id);
        for (const e of [...(idx.in.get(ev.id) || []), ...(idx.out.get(ev.id) || [])]) { edges.add(e.id); nodes.add(e.from); nodes.add(e.to); }
      }
      return {
        summary: "Q-Trace: " + evs.length + " event node(s). Click any event to isolate its emitters and consumers.",
        rows: evs.map((ev) => {
          const em = (idx.in.get(ev.id) || []).filter((e) => e.type === "emits").length;
          const co = (idx.in.get(ev.id) || []).filter((e) => e.type === "consumes").length + (idx.out.get(ev.id) || []).filter((e) => e.type === "consumes").length;
          return { id: ev.id, title: ev.name, meta: em + " emitter(s) · " + co + " consumer(s)", targetNode: ev.id };
        }),
        highlight: nodes.size ? { nodes, edges } : null,
      };
    }
    if (state.ask === "q-pipe") {
      const pipes = graph.edges.filter((e) => Array.isArray(e.events) && e.events.length > 0);
      const nodes = new Set(), edges = new Set();
      for (const e of pipes) { edges.add(e.id); nodes.add(e.from); nodes.add(e.to); }
      return {
        summary: "Q-Pipe: " + pipes.length + " transport edge(s) carrying typed events.",
        rows: pipes.map((e) => ({ id: e.id, title: nameOf(e.from) + " → " + nameOf(e.to), meta: e.type + " · " + e.events.length + " event(s)", targetEdge: e.id })),
        highlight: edges.size ? { nodes, edges } : null,
      };
    }
    if (state.ask === "g-liveness") {
      const evs = graph.nodes.filter((n) => n.kind === "event");
      const findings = [], nodes = new Set();
      for (const ev of evs) {
        const incoming = idx.in.get(ev.id) || [];
        const emitters = incoming.filter((e) => e.type === "emits");
        const consumers = incoming.filter((e) => e.type === "consumes");
        if (emitters.length === 0) {
          nodes.add(ev.id);
          findings.push({ id: ev.id, title: ev.name, meta: "event-unemitted · 0 emitters, " + consumers.length + " consumer(s)", badge: "removed", targetNode: ev.id });
        } else if (consumers.length > 0 && consumers.every((e) => e.role === "archive")) {
          nodes.add(ev.id);
          findings.push({ id: ev.id, title: ev.name, meta: "event-archive-only · " + emitters.length + " emitter(s), archive consumers only", badge: "changed", targetNode: ev.id });
        }
      }
      return { summary: "G-Liveness: " + findings.length + " liveness finding(s) across " + evs.length + " event(s).", rows: findings, highlight: nodes.size ? { nodes, edges: new Set() } : null };
    }
    if (state.ask === "q-surface") {
      const doors = graph.nodes.filter((n) => n.kind === "entrypoint");
      const nodes = new Set(), edges = new Set();
      for (const d of doors) {
        nodes.add(d.id);
        for (const e of [...(idx.in.get(d.id) || []), ...(idx.out.get(d.id) || [])]) { edges.add(e.id); nodes.add(e.from); nodes.add(e.to); }
      }
      return {
        summary: "Q-Surface: " + doors.length + " external door(s).",
        rows: doors.map((d) => ({
          id: d.id, title: d.name,
          meta: [d.exposure || "exposure?", (d.auth || []).map((a) => a.kind).join("+") || "auth?", (d.principals || []).join(",") || "principals?", d.impact_floor].filter(Boolean).join(" · "),
          targetNode: d.id,
        })),
        highlight: nodes.size ? { nodes, edges } : null,
      };
    }
    if (state.ask === "q-reach") {
      const doors = graph.nodes.filter((n) => n.kind === "entrypoint");
      const nodes = new Set(), edges = new Set();
      const targets = focus && idx.nodes.get(focus)?.kind === "entrypoint" ? [idx.nodes.get(focus)] : doors;
      for (const d of targets) {
        const r = bfs(d.id, "out");
        for (const id of r.nodes) nodes.add(id);
        for (const id of r.edges) edges.add(id);
        for (const e of idx.in.get(d.id) || []) {
          if (e.type === "provides") {
            edges.add(e.id); nodes.add(e.from);
            const r2 = bfs(e.from, "out");
            for (const id of r2.nodes) nodes.add(id);
            for (const id of r2.edges) edges.add(id);
          }
        }
      }
      const reachedServices = [...nodes].filter((id) => idx.nodes.get(id)?.kind === "service");
      return {
        summary: "Q-Reach: " + targets.length + " door(s) reach " + reachedServices.length + " service(s) and " + nodes.size + " total node(s).",
        rows: reachedServices.map((id) => ({ id, title: nameOf(id), meta: "reachable service", targetNode: id })),
        highlight: nodes.size ? { nodes, edges } : null,
      };
    }
    return { summary: "", rows: [], highlight: null };
  }
`;
