/**
 * Graph lab browser runtime — deterministic Bands (layered columns) and Radial (concentric rings) layouts.
 */

export const RUNTIME_LAYOUT_BANDS = String.raw`
  const SERVICE_H = 36, LEAF_H = 26;
  const pillSize = (n) => {
    const svc = n.kind === "service";
    const text = n.name.length * (svc ? 7.6 : 6.6) + (svc ? 50 : 40) + (n.fold ? 10 : 0);
    return { w: Math.round(Math.min(svc ? 250 : 230, Math.max(svc ? 120 : 84, text))), h: svc ? SERVICE_H : LEAF_H };
  };
  const dotRadius = (n) => (n.kind === "service" ? 9 : n.fold ? 7 : 5);
  const byKindName = (a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || Number(a.fold) - Number(b.fold) || a.name.localeCompare(b.name);
  function boundsOf(boxes, pad, extra) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const b of boxes.values()) {
      minX = Math.min(minX, b.x - b.w / 2); maxX = Math.max(maxX, b.x + b.w / 2);
      minY = Math.min(minY, b.y - b.h / 2); maxY = Math.max(maxY, b.y + b.h / 2);
    }
    for (const p of extra || []) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    if (!Number.isFinite(minX)) return { minX: -120, minY: -120, maxX: 120, maxY: 120 };
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  }
  function neighbours(scene) {
    const out = new Map();
    for (const e of scene.edges) {
      if (e.from === e.to) continue;
      append(out, e.from, e.to);
      append(out, e.to, e.from);
    }
    return out;
  }

  function layoutBands(scene) {
    const COLUMN_GAP = 150, WRAP_GAP = 28, ROW_GAP = 12, WRAP_AT = 16;
    const cols = new Map();
    for (const n of scene.nodes.values()) append(cols, n.side * n.depth, n);
    const keys = [...cols.keys()].sort((a, b) => a - b);
    const near = neighbours(scene);
    const y = new Map();
    const size = new Map([...scene.nodes.values()].map((n) => [n.id, pillSize(n)]));
    const stack = (list) => {
      let total = 0;
      for (const n of list) total += (size.get(n.id)?.h || LEAF_H) + ROW_GAP;
      let at = -total / 2;
      for (const n of list) {
        const h = size.get(n.id)?.h || LEAF_H;
        y.set(n.id, at + h / 2);
        at += h + ROW_GAP;
      }
    };
    for (const k of keys) {
      const list = (cols.get(k) || []).sort(byKindName);
      cols.set(k, list);
      stack(list);
    }
    const bary = (n, fromSet) => {
      const ys = (near.get(n.id) || []).flatMap((m) => {
        const o = scene.nodes.get(m);
        return o && fromSet.has(o.side * o.depth) ? [y.get(m) || 0] : [];
      });
      return ys.length === 0 ? (y.get(n.id) || 0) : ys.reduce((a, b) => a + b, 0) / ys.length;
    };
    const centre = keys.indexOf(0) === -1 ? 0 : keys.indexOf(0);
    for (let pass = 0; pass < 4; pass++) {
      const order = pass % 2 === 0 ? [...keys.slice(centre + 1), ...keys.slice(0, centre).reverse()] : [...keys].reverse();
      for (const k of order) {
        const towardRoot = new Set([k > 0 ? k - 1 : k + 1, k + (pass % 2 === 0 ? 0 : k > 0 ? 1 : -1)]);
        const scored = (cols.get(k) || []).map((n) => ({ n, b: bary(n, towardRoot) }));
        scored.sort((a, b) => a.b - b.b || byKindName(a.n, b.n));
        const sorted = scored.map((s) => s.n);
        cols.set(k, sorted);
        stack(sorted);
      }
    }
    const boxes = new Map(), guides = [];
    const colWidth = (k) => {
      const list = cols.get(k) || [];
      const subs = Math.ceil(list.length / WRAP_AT);
      const w = Math.max(100, ...list.map((n) => size.get(n.id)?.w || 100));
      return { subs, w, total: subs * w + (subs - 1) * WRAP_GAP };
    };
    const xOf = new Map();
    const rootKey = keys.includes(0) ? 0 : (keys[0] ?? 0);
    xOf.set(rootKey, 0);
    for (const dirn of [1, -1]) {
      let prev = rootKey;
      const seq = dirn === 1 ? keys.filter((k) => k > rootKey) : keys.filter((k) => k < rootKey).reverse();
      for (const k of seq) {
        xOf.set(k, (xOf.get(prev) || 0) + dirn * (colWidth(prev).total / 2 + COLUMN_GAP + colWidth(k).total / 2));
        prev = k;
      }
    }
    let top = 0;
    for (const k of keys) {
      const list = cols.get(k) || [];
      const { subs, w, total } = colWidth(k);
      const cx = xOf.get(k) || 0;
      for (let s = 0; s < subs; s++) {
        const part = list.slice(s * WRAP_AT, (s + 1) * WRAP_AT);
        stack(part);
        const sx = cx - total / 2 + w / 2 + s * (w + WRAP_GAP);
        for (const n of part) {
          const sz = size.get(n.id) || { w: 100, h: LEAF_H };
          boxes.set(n.id, { x: sx, y: y.get(n.id) || 0, w: sz.w, h: sz.h });
          top = Math.min(top, (y.get(n.id) || 0) - sz.h / 2);
        }
      }
    }
    for (const k of keys) {
      const hop = Math.abs(k);
      const text = scene.root === null ? "layer " + hop : k === 0 ? "root" : (k > 0 ? "depends on" : "depended on by") + " · hop " + hop;
      guides.push({ kind: "column", x: xOf.get(k) || 0, top: top - 34, text: text + " · " + (cols.get(k) || []).length });
    }
    const routes = new Map();
    for (const e of scene.edges) {
      const a = boxes.get(e.from), b = boxes.get(e.to);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      if (Math.abs(dx) < Math.max(a.w, b.w) / 2 + 4) {
        const x0 = a.x + a.w / 2, x1 = b.x + b.w / 2;
        const bulge = Math.max(x0, x1) + 30 + Math.min(80, Math.abs(b.y - a.y) * 0.25);
        routes.set(e.id, {
          d: "M" + f(x0) + "," + f(a.y) + " C" + f(bulge) + "," + f(a.y) + " " + f(bulge) + "," + f(b.y) + " " + f(x1) + "," + f(b.y),
          mid: { x: cubicMid(x0, bulge, bulge, x1), y: (a.y + b.y) / 2 },
        });
        continue;
      }
      const s = Math.sign(dx), x0 = a.x + (s * a.w) / 2, x1 = b.x - (s * b.w) / 2, h = (x1 - x0) / 2;
      routes.set(e.id, {
        d: "M" + f(x0) + "," + f(a.y) + " C" + f(x0 + h) + "," + f(a.y) + " " + f(x1 - h) + "," + f(b.y) + " " + f(x1) + "," + f(b.y),
        mid: { x: (x0 + x1) / 2, y: (a.y + b.y) / 2 },
      });
    }
    return { kind: "bands", shape: "pill", boxes, routes, labels: new Map(), guides, bounds: boundsOf(boxes, 80, [{ x: 0, y: top - 50 }]) };
  }

  const VIRTUAL = "\u0000centre";
  function treeOf(scene) {
    const parent = new Map(), near = neighbours(scene);
    for (const n of scene.nodes.values()) {
      if (n.id === scene.root) continue;
      if (n.parent !== null && scene.nodes.has(n.parent)) { parent.set(n.id, n.parent); continue; }
      const up = (near.get(n.id) || []).map((m) => scene.nodes.get(m)).find((m) => m && m.depth === n.depth - 1 && m.side * n.side >= 0);
      parent.set(n.id, up ? up.id : (scene.root || VIRTUAL));
    }
    return parent;
  }

  function layoutRadial(scene) {
    const parent = treeOf(scene), centre = scene.root || VIRTUAL, kids = new Map();
    for (const [c, p] of parent) { const n = scene.nodes.get(c); if (n) append(kids, p, n); }
    for (const list of kids.values()) list.sort((a, b) => b.side - a.side || byKindName(a, b));
    const weight = new Map();
    const weigh = (id, seen) => {
      if (seen.has(id)) return 1;
      seen.add(id);
      const own = 1 + 0.6 * (kids.get(id) || []).reduce((s, k) => s + weigh(k.id, seen), 0);
      weight.set(id, own);
      return own;
    };
    weigh(centre, new Set());
    const depthOf = (id) => (id === VIRTUAL ? 0 : (scene.nodes.get(id)?.depth || 0) + (scene.root === null ? 1 : 0));
    const count = new Map();
    for (const n of scene.nodes.values()) count.set(depthOf(n.id), (count.get(depthOf(n.id)) || 0) + 1);
    const maxD = Math.max(0, ...count.keys());
    const radius = new Map([[0, 0]]);
    for (let d = 1; d <= maxD; d++) radius.set(d, Math.max((radius.get(d - 1) || 0) + (d === 1 ? 230 : 260), ((count.get(d) || 0) * 26) / (2 * Math.PI)));
    const angle = new Map();
    const place = (id, a0, a1) => {
      angle.set(id, (a0 + a1) / 2);
      const list = kids.get(id) || [], total = list.reduce((s, k) => s + (weight.get(k.id) || 1), 0);
      let at = a0;
      for (const k of list) {
        const span = ((a1 - a0) * (weight.get(k.id) || 1)) / Math.max(1, total);
        if (!angle.has(k.id)) place(k.id, at, at + span);
        at += span;
      }
    };
    place(centre, -Math.PI / 2, (3 * Math.PI) / 2);
    const boxes = new Map(), labels = new Map(), polar = (r, a) => ({ x: r * Math.cos(a), y: r * Math.sin(a) });
    for (const n of scene.nodes.values()) {
      const a = angle.get(n.id) || 0, r = radius.get(depthOf(n.id)) || 0, p = polar(r, a);
      const rr = (n.id === scene.root ? 14 : dotRadius(n)) * 2;
      boxes.set(n.id, { x: p.x, y: p.y, w: rr, h: rr });
      const deg = ((((a * 180) / Math.PI) % 360) + 360) % 360, flip = deg > 90 && deg < 270;
      labels.set(n.id, n.id === scene.root ? { angle: 0, anchor: "start" } : { angle: flip ? deg + 180 : deg, anchor: flip ? "end" : "start" });
    }
    const routes = new Map();
    for (const e of scene.edges) {
      const a = boxes.get(e.from), b = boxes.get(e.to);
      if (!a || !b) continue;
      if (parent.get(e.to) === e.from || parent.get(e.from) === e.to) {
        const [pa, ch] = parent.get(e.to) === e.from ? [e.from, e.to] : [e.to, e.from];
        const mr = ((radius.get(depthOf(pa)) || 0) + (radius.get(depthOf(ch)) || 0)) / 2;
        const c1 = polar(mr, angle.get(pa) || 0), c2 = polar(mr, angle.get(ch) || 0);
        const [p0, q1, q2, p1] = pa === e.from ? [a, c1, c2, b] : [a, c2, c1, b];
        routes.set(e.id, {
          d: "M" + f(p0.x) + "," + f(p0.y) + " C" + f(q1.x) + "," + f(q1.y) + " " + f(q2.x) + "," + f(q2.y) + " " + f(p1.x) + "," + f(p1.y),
          mid: { x: cubicMid(p0.x, q1.x, q2.x, p1.x), y: cubicMid(p0.y, q1.y, q2.y, p1.y) },
        });
      } else {
        const c = { x: (a.x + b.x) * 0.3, y: (a.y + b.y) * 0.3 };
        routes.set(e.id, {
          d: "M" + f(a.x) + "," + f(a.y) + " Q" + f(c.x) + "," + f(c.y) + " " + f(b.x) + "," + f(b.y),
          mid: { x: (a.x + 2 * c.x + b.x) / 4, y: (a.y + 2 * c.y + b.y) / 4 },
        });
      }
    }
    const guides = [];
    for (let d = 1; d <= maxD; d++) guides.push({ kind: "ring", r: radius.get(d) || 0, text: (scene.root === null ? "layer " + (d - 1) : "hop " + d) + " · " + (count.get(d) || 0) });
    const R = radius.get(maxD) || 0;
    return { kind: "radial", shape: "dot", boxes, routes, labels, guides, bounds: boundsOf(boxes, 220, [{ x: -R, y: -R }, { x: R, y: R }]) };
  }
`;
