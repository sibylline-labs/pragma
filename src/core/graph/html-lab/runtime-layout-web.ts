/**
 * Graph lab browser runtime — deterministic Web (force-settled + overlap-resolved) layout and dispatcher.
 */

export const RUNTIME_LAYOUT_WEB = String.raw`
  function clipBox(b, p) {
    const dx = p.x - b.x, dy = p.y - b.y;
    if (dx === 0 && dy === 0) return { x: b.x, y: b.y };
    const sx = dx === 0 ? Infinity : b.w / 2 / Math.abs(dx);
    const sy = dy === 0 ? Infinity : b.h / 2 / Math.abs(dy);
    const s = Math.min(sx, sy, 1);
    return { x: b.x + dx * s, y: b.y + dy * s };
  }

  function layoutWeb(scene) {
    const seed = layoutRadial(scene);
    const ids = [...scene.nodes.keys()];
    const size = new Map(ids.map((id) => [id, pillSize(scene.nodes.get(id))]));
    const pos = ids.map((id) => {
      const b = seed.boxes.get(id);
      return { x: b.x * 0.6, y: b.y * 0.6, vx: 0, vy: 0 };
    });
    const at = new Map(ids.map((id, i) => [id, i]));
    const springs = scene.edges.flatMap((e) => {
      const i = at.get(e.from), j = at.get(e.to);
      return i === undefined || j === undefined || i === j ? [] : [{ i, j, rest: scene.nodes.get(e.to)?.kind === "service" && scene.nodes.get(e.from)?.kind === "service" ? 300 : 170 }];
    });
    const pinned = scene.root === null ? -1 : (at.get(scene.root) ?? -1);
    const N = ids.length, REPEL_RANGE = 1200, CELL = 300, REACH = 4;
    const cellKey = (cx, cy) => (cx + 8192) * 16384 + (cy + 8192);
    for (let it = 0; it < 360; it++) {
      const cool = 1 - it / 360;
      const cells = new Map();
      for (let i = 0; i < N; i++) {
        const p = pos[i], key = cellKey(Math.floor(p.x / CELL), Math.floor(p.y / CELL));
        const cell = cells.get(key);
        if (!cell) cells.set(key, { x: p.x, y: p.y, n: 1, members: [i] });
        else { cell.x += p.x; cell.y += p.y; cell.n += 1; cell.members.push(i); }
      }
      for (let i = 0; i < N; i++) {
        const pi = pos[i], cx = Math.floor(pi.x / CELL), cy = Math.floor(pi.y / CELL);
        for (let gx = cx - REACH; gx <= cx + REACH; gx++) {
          for (let gy = cy - REACH; gy <= cy + REACH; gy++) {
            const cell = cells.get(cellKey(gx, gy));
            if (!cell) continue;
            if (Math.abs(gx - cx) > 1 || Math.abs(gy - cy) > 1) {
              const dx = pi.x - cell.x / cell.n, dy = pi.y - cell.y / cell.n, d2 = dx * dx + dy * dy;
              if (d2 > REPEL_RANGE * REPEL_RANGE || d2 < 0.01) continue;
              const force = (16000 * cell.n) / d2, d = Math.sqrt(d2);
              pi.vx += (dx / d) * force; pi.vy += (dy / d) * force;
              continue;
            }
            for (const j of cell.members) {
              if (j <= i) continue;
              const pj = pos[j];
              let dx = pi.x - pj.x, dy = pi.y - pj.y, d2 = dx * dx + dy * dy;
              if (d2 < 1) { dx = (i - j) * 0.5; dy = 0.5; d2 = 1; }
              if (d2 > REPEL_RANGE * REPEL_RANGE) continue;
              const force = 16000 / d2, d = Math.sqrt(d2);
              pi.vx += (dx / d) * force; pi.vy += (dy / d) * force;
              pj.vx -= (dx / d) * force; pj.vy -= (dy / d) * force;
            }
          }
        }
      }
      for (const s of springs) {
        const a = pos[s.i], b = pos[s.j], dx = b.x - a.x, dy = b.y - a.y, d = Math.max(1, Math.hypot(dx, dy));
        const k = (d - s.rest) * 0.035;
        a.vx += (dx / d) * k; a.vy += (dy / d) * k;
        b.vx -= (dx / d) * k; b.vy -= (dy / d) * k;
      }
      for (let i = 0; i < N; i++) {
        const p = pos[i];
        p.vx -= p.x * 0.004; p.vy -= p.y * 0.004;
        if (i === pinned) { p.x = 0; p.y = 0; p.vx = 0; p.vy = 0; continue; }
        const v = Math.hypot(p.vx, p.vy), cap = 40 * cool + 2;
        if (v > cap) { p.vx = (p.vx / v) * cap; p.vy = (p.vy / v) * cap; }
        p.x += p.vx; p.y += p.vy; p.vx *= 0.6; p.vy *= 0.6;
      }
    }
    const sizes = ids.map((id) => size.get(id)), widest = Math.max(0, ...sizes.map((z) => z.w));
    const byX = Array.from({ length: N }, (_, i) => i);
    for (let pass = 0; pass < 80; pass++) {
      let moved = false;
      byX.sort((p, q) => pos[p].x - pos[q].x);
      for (let u = 0; u < N; u++) {
        for (let v = u + 1; v < N; v++) {
          const p = byX[u], q = byX[v];
          if (pos[q].x - pos[p].x >= widest + 10) break;
          const i = Math.min(p, q), j = Math.max(p, q), a = pos[i], b = pos[j], sa = sizes[i], sb = sizes[j];
          const ox = (sa.w + sb.w) / 2 + 10 - Math.abs(a.x - b.x);
          const oy = (sa.h + sb.h) / 2 + 8 - Math.abs(a.y - b.y);
          if (ox <= 0 || oy <= 0) continue;
          moved = true;
          const wa = i === pinned ? 0 : j === pinned ? 1 : 0.5;
          if (oy < ox) {
            const s = a.y <= b.y ? -1 : 1;
            a.y += s * oy * wa; b.y -= s * oy * (1 - wa);
          } else {
            const s = a.x <= b.x ? -1 : 1;
            a.x += s * ox * wa; b.x -= s * ox * (1 - wa);
          }
        }
      }
      if (!moved) break;
    }
    const boxes = new Map();
    ids.forEach((id, i) => boxes.set(id, { x: pos[i].x, y: pos[i].y, w: sizes[i].w, h: sizes[i].h }));
    const routes = new Map();
    for (const e of scene.edges) {
      const a = boxes.get(e.from), b = boxes.get(e.to);
      if (!a || !b || e.from === e.to) continue;
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, len = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
      const c = { x: mx - ((b.y - a.y) / len) * len * 0.08, y: my + ((b.x - a.x) / len) * len * 0.08 };
      const p0 = clipBox(a, c), p1 = clipBox(b, c);
      routes.set(e.id, {
        d: "M" + f(p0.x) + "," + f(p0.y) + " Q" + f(c.x) + "," + f(c.y) + " " + f(p1.x) + "," + f(p1.y),
        mid: { x: (p0.x + 2 * c.x + p1.x) / 4, y: (p0.y + 2 * c.y + p1.y) / 4 },
      });
    }
    return { kind: "web", shape: "pill", boxes, routes, labels: new Map(), guides: [], bounds: boundsOf(boxes, 80) };
  }

  function computeLayout(scene, kind) {
    if (kind === "radial") return layoutRadial(scene);
    if (kind === "web") return layoutWeb(scene);
    return layoutBands(scene);
  }
`;
