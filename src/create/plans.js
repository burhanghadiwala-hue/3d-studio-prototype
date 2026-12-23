// A CAD file often holds several drawings side by side: floors, sections, details, stray items far away.
// Groups what is drawn into separate drawings and puts the most plan-like one first.
import { bounds } from './shapes.js';
import { quarterArc } from './scale.js';

const GAP = 1.5; // metres of empty space between two drawings

// paths: [{ pts, layer }] in drawing units, unit: metres per unit. Returns [{ x0, y0, x1, y1, count, doors }]
export function findPlans(paths, unit, isWall = () => false) {
  const cell = GAP / unit, groups = new Map(), parent = [], owner = [];
  const root = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const at = (x, y) => {
    const k = `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
    if (!groups.has(k)) { groups.set(k, parent.length); parent.push(parent.length); }
    return groups.get(k);
  };
  const boxes = paths.map((p) => bounds([p.pts]));
  paths.forEach(({ pts, closed }, i) => {
    const b = boxes[i], size = Math.max(b.x1 - b.x0, b.y1 - b.y0) * unit;
    // a rectangle around everything is a sheet border, and endless lines belong to nothing
    if (size > 400 || (closed && pts.length <= 5 && size > 60)) { owner[i] = -1; return; }
    let first = -1;
    const join = (x, y) => { const c = at(x, y); if (first < 0) first = c; else parent[root(c)] = root(first); };
    join(...pts[0]);
    for (let k = closed ? 0 : 1; k < pts.length; k++) {
      const a = pts[(k || pts.length) - 1], c = pts[k], n = Math.ceil((Math.hypot(c[0] - a[0], c[1] - a[1]) / cell) * 2);
      for (let s = 1; s <= n; s++) join(a[0] + ((c[0] - a[0]) * s) / n, a[1] + ((c[1] - a[1]) * s) / n);
    }
    owner[i] = first;
  });
  for (const [k, i] of groups) {
    const [x, y] = k.split(',').map(Number);
    for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) { const j = groups.get(`${x + dx},${y + dy}`); if (j !== undefined) parent[root(i)] = root(j); }
  }
  const found = new Map();
  paths.forEach((p, i) => {
    if (owner[i] < 0) return;
    const r = root(owner[i]), b = boxes[i];
    if (!found.has(r)) found.set(r, { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, count: 0, doors: 0, wall: 0 });
    const g = found.get(r);
    g.x0 = Math.min(g.x0, b.x0); g.y0 = Math.min(g.y0, b.y0); g.x1 = Math.max(g.x1, b.x1); g.y1 = Math.max(g.y1, b.y1);
    g.count++;
    const arc = quarterArc(p) * unit;
    if (arc > 0.5 && arc < 1.3) g.doors++;
    if (isWall(p.layer)) g.wall += Math.min(50, p.pts.length);
  });
  const all = [...found.values()], most = Math.max(...all.map((g) => g.count), 0);
  const score = (g) => g.doors * 40 + g.wall * 4 + g.count;
  return all.filter((g) => Math.min(g.x1 - g.x0, g.y1 - g.y0) * unit > 2 && (g.count >= Math.max(4, most * 0.03) || g.doors)).sort((a, b) => score(b) - score(a));
}
