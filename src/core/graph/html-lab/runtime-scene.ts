/**
 * Graph lab browser runtime — root-centered scene walk, topological layering, and leaf-fan folding.
 */

export const RUNTIME_SCENE = String.raw`
  function layers(ids, edges) {
    const indeg = new Map(ids.map((id) => [id, 0]));
    const succ = new Map();
    for (const e of edges) {
      if (e.from === e.to) continue;
      indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
      append(succ, e.from, e.to);
    }
    const layer = new Map();
    const queue = ids.filter((id) => indeg.get(id) === 0);
    let head = 0;
    for (const id of queue) layer.set(id, 0);
    const remaining = new Map(indeg);
    const done = new Set();
    for (;;) {
      while (head < queue.length) {
        const id = queue[head++];
        if (done.has(id)) continue;
        done.add(id);
        for (const s of succ.get(id) || []) {
          if (done.has(s)) continue;
          layer.set(s, Math.max(layer.get(s) || 0, (layer.get(id) || 0) + 1));
          const left = (remaining.get(s) || 1) - 1;
          remaining.set(s, left);
          if (left === 0) queue.push(s);
        }
      }
      const stuck = ids
        .filter((id) => !done.has(id))
        .sort((a, b) => (remaining.get(a) || 0) - (remaining.get(b) || 0) || (layer.get(b) || 0) - (layer.get(a) || 0) || a.localeCompare(b));
      const next = stuck[0];
      if (next === undefined) break;
      if (!layer.has(next)) layer.set(next, 0);
      queue.push(next);
    }
    return layer;
  }

  function admitted(id) {
    const n = idx.nodes.get(id);
    if (!n) return false;
    if (id !== state.root && !state.kinds.has(n.kind)) return false;
    if (state.diffOnly && diff && !diffTouchedNodes.has(id)) return false;
    if (state.query) {
      const q = state.query;
      if (!n.name.toLowerCase().includes(q) && !n.id.toLowerCase().includes(q) && !n.kind.toLowerCase().includes(q)) {
        if (id !== state.root) return false;
      }
    }
    return true;
  }

  function walkFrom(root, step, maxDepth) {
    const depth = new Map([[root, 0]]);
    const parent = new Map();
    let frontier = [root];
    let d = 0;
    while (frontier.length > 0 && (maxDepth === 0 || d < maxDepth)) {
      d += 1;
      const next = [];
      for (const cur of frontier) {
        const seams = (step === "out" ? idx.out.get(cur) : idx.in.get(cur)) || [];
        for (const e of seams) {
          if (!state.types.has(e.type)) continue;
          const other = step === "out" ? e.to : e.from;
          if (depth.has(other) || !admitted(other)) continue;
          depth.set(other, d);
          parent.set(other, { node: cur, edge: e.id });
          next.push(other);
        }
      }
      frontier = next;
    }
    return { depth, parent };
  }

  function walkScene() {
    if (state.root === null) {
      const ids = graph.nodes.filter((n) => admitted(n.id)).map((n) => n.id);
      const set = new Set(ids);
      const edges = graph.edges.filter((e) => state.types.has(e.type) && set.has(e.from) && set.has(e.to));
      const depth = layers(ids, edges);
      return {
        root: null,
        depth,
        side: new Map(ids.map((id) => [id, 1])),
        parent: new Map(),
        edges,
        maxDepth: Math.max(0, ...depth.values()),
      };
    }
    if (!idx.nodes.has(state.root)) return null;
    const outWalk = state.dir === "in" ? null : walkFrom(state.root, "out", state.depth);
    const inWalk = state.dir === "out" ? null : walkFrom(state.root, "in", state.depth);
    const depth = new Map(), side = new Map(), parent = new Map();
    for (const [w, s] of [[outWalk, 1], [inWalk, -1]]) {
      if (!w) continue;
      for (const [id, d] of w.depth) {
        if (depth.has(id)) continue;
        depth.set(id, d);
        side.set(id, id === state.root ? 0 : s);
        const p = w.parent.get(id);
        if (p) parent.set(id, p);
      }
    }
    const edges = graph.edges.filter((e) => state.types.has(e.type) && depth.has(e.from) && depth.has(e.to));
    return { root: state.root, depth, side, parent, edges, maxDepth: Math.max(0, ...depth.values()) };
  }

  const FAN_MIN = 3;
  function buildScene(reach) {
    const root = reach.root;
    const roleOf = (e) => {
      const p = reach.parent.get(e.to)?.edge === e.id || reach.parent.get(e.from)?.edge === e.id;
      if (p) return "tree";
      const a = reach.depth.get(e.from) || 0, b = reach.depth.get(e.to) || 0;
      return Math.abs(a - b) === 1 ? "next" : "cross";
    };
    const degree = new Map();
    for (const e of reach.edges) { append(degree, e.from, e); append(degree, e.to, e); }
    const groups = new Map();
    if (state.folding) {
      for (const [id] of reach.depth) {
        const n = idx.nodes.get(id);
        const seams = degree.get(id) || [];
        const others = new Set(seams.map((e) => (e.from === id ? e.to : e.from)));
        if (!n || id === root || n.kind === "service" || diffNodeMarks.has(id) || others.size !== 1 || others.has(id)) continue;
        if (seams.some((e) => diffEdgeMarks.has(e.id))) continue;
        const neighbour = [...others][0];
        const key = "fold:" + n.kind + ":" + neighbour;
        const g = groups.get(key) || { neighbour, kind: n.kind, leaves: [], seams: [] };
        g.leaves.push(id);
        g.seams.push(...seams);
        groups.set(key, g);
      }
    }
    const memberOf = new Map(), nodes = new Map(), edges = [];
    for (const [key, g] of groups) {
      if (g.leaves.length < FAN_MIN || state.open.has(key)) continue;
      const leaves = g.leaves.sort();
      for (const l of leaves) memberOf.set(l, key);
      for (const s of g.seams) memberOf.set(s.id, key);
      const first = leaves[0];
      nodes.set(key, {
        id: key, kind: g.kind, fold: true,
        name: leaves.length + " " + (KIND_PLURAL[g.kind] || g.kind),
        depth: Math.max(...leaves.map((l) => reach.depth.get(l) || 0)),
        side: reach.side.get(first) ?? 1,
        parent: reach.parent.has(first) ? g.neighbour : null,
        members: leaves,
        secrets: leaves.filter((l) => idx.nodes.get(l)?.key_type === "secret").length,
      });
      const outward = g.seams.filter((s) => s.from === g.neighbour).length >= g.seams.length / 2;
      const tCounts = new Map();
      for (const s of g.seams) tCounts.set(s.type, (tCounts.get(s.type) || 0) + 1);
      const type = [...tCounts].sort((a, b) => b[1] - a[1])[0]?.[0] || "consumes";
      edges.push({
        id: key, from: outward ? g.neighbour : key, to: outward ? key : g.neighbour,
        type, role: reach.parent.has(first) ? "tree" : "next", members: g.seams.map((s) => s.id).sort(),
      });
    }
    for (const [id, d] of reach.depth) {
      if (memberOf.has(id)) continue;
      const n = idx.nodes.get(id);
      nodes.set(id, {
        id, kind: n.kind, fold: false, name: n.name, depth: d,
        side: reach.side.get(id) ?? 1, parent: reach.parent.get(id)?.node || null,
        node: n, members: [id], secrets: n.key_type === "secret" ? 1 : 0,
      });
      memberOf.set(id, id);
    }
    for (const e of reach.edges) {
      if (memberOf.has(e.id)) continue;
      memberOf.set(e.id, e.id);
      edges.push({ id: e.id, from: e.from, to: e.to, type: e.type, role: roleOf(e), edge: e, members: [e.id] });
    }
    return { reach, root, nodes, edges, memberOf };
  }
`;
