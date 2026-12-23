// Finds doors and windows in a plan: gaps between wall ends, and window lines drawn inside a wall.
import { simplifyRing } from './trace.js';
import { bounds } from './shapes.js';

// Grid that answers "is anything drawn here?"
function inkGrid(b, { lines, pixels }) {
  if (pixels) return pixels;
  const pad = 1.5, w = b.x1 - b.x0 + 2 * pad, h = b.y1 - b.y0 + 2 * pad;
  const cell = Math.max(0.02, Math.max(w, h) / 2400), nx = Math.ceil(w / cell), ny = Math.ceil(h / cell);
  const x0 = b.x0 - pad, y0 = b.y0 - pad;
  const g = new Uint8Array(nx * ny);
  for (const { pts, closed } of lines) for (let i = closed ? 0 : 1; i < pts.length; i++) {
    const a = pts[(i || pts.length) - 1], c = pts[i];
    const n = Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / cell * 1.5) + 1;
    if (n > 20000) continue;
    for (let k = 0; k <= n; k++) {
      const x = Math.floor((a[0] + ((c[0] - a[0]) * k) / n - x0) / cell), y = Math.floor((a[1] + ((c[1] - a[1]) * k) / n - y0) / cell);
      if (x >= 0 && y >= 0 && x < nx && y < ny) g[y * nx + x] = 1;
    }
  }
  const at = (x, y) => {
    const i = Math.floor((x - x0) / cell), j = Math.floor((y - y0) / cell);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (i + dx >= 0 && i + dx < nx && j + dy >= 0 && j + dy < ny && g[(j + dy) * nx + i + dx]) return true;
    return false;
  };
  return { at, cell };
}

// Simplifying always keeps the first point, so start at a real corner
function fromCorner(r) {
  let k = 0;
  r.forEach((p, i) => { if (p[0] + p[1] * 0.37 > r[k][0] + r[k][1] * 0.37) k = i; });
  return [...r.slice(k), ...r.slice(0, k)];
}

function edgesOf(shapes, tol) {
  const edges = [];
  for (const s of shapes) for (const ring of [s.outer, ...s.holes]) {
    const r = tol ? simplifyRing(fromCorner(ring), tol) : ring;
    const n = r.length;
    if (n < 3) continue;
    const e = r.map((a, i) => { const b = r[(i + 1) % n], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9; return { a, b, L, ux: (b[0] - a[0]) / L, uy: (b[1] - a[1]) / L }; });
    e.forEach((x, i) => { x.prev = e[(i + n - 1) % n]; x.next = e[(i + 1) % n]; });
    edges.push(...e);
  }
  return edges;
}

// The wall keeps to the left of its edges, so "outwards" is to the right
const isCap = (e, max) => {
  const turn = (p, q) => [p.ux * q.uy - p.uy * q.ux, Math.abs(p.ux * q.ux + p.uy * q.uy)];
  const [c1, d1] = turn(e.prev, e), [c2, d2] = turn(e, e.next);
  return e.L >= 0.04 && e.L <= max && c1 > 0 && c2 > 0 && d1 < 0.3 && d2 < 0.3 && e.prev.L > 0.05 && e.next.L > 0.05;
};

function cast(edges, x, y, dx, dy, from) {
  let best = null, d = Infinity;
  for (const e of edges) {
    const den = dx * e.uy - dy * e.ux;
    if (Math.abs(den) < 1e-9) continue;
    const ox = e.a[0] - x, oy = e.a[1] - y;
    const t = (ox * e.uy - oy * e.ux) / den, u = (ox * dy - oy * dx) / den;
    if (t > from && t < d && u >= -1e-6 && u <= e.L + 1e-6) { d = t; best = e; }
  }
  return best && { d, e: best, square: Math.abs(dx * e2n(best)[0] + dy * e2n(best)[1]) > 0.95 };
}
const e2n = (e) => [e.uy, -e.ux];

function evidence(grid, x, y, nx, ny, d, t) {
  const tx = -ny, ty = nx, at = (l, o) => grid.at(x + nx * l + tx * o, y + ny * l + ty * o);
  const share = (n, f) => { let k = 0; for (let i = 0; i < n; i++) if (f((i + 0.5) / n)) k++; return k / n; };
  const swing = (hinge, dir, r, side) => {
    for (const o of [side * t / 2, 0, -side * t / 2]) for (const f of [1, 0.95, 1.05]) {
      if (share(24, (q) => { const a = (12 + 66 * q) * Math.PI / 180; return at(hinge + dir * r * f * Math.cos(a), o + side * r * f * Math.sin(a)); }) >= 0.85) return true;
    }
    return false;
  };
  for (const side of [1, -1]) {
    if (swing(0, 1, d, side) || swing(d, -1, d, side)) return 'door';
    if (d > 1 && swing(0, 1, d / 2, side) && swing(d, -1, d / 2, side)) return 'door';
  }
  for (let o = -t / 2; o <= t / 2 + 1e-9; o += Math.max(grid.cell / 2, t / 24)) if (share(Math.ceil(d / grid.cell), (q) => at(d * (0.04 + 0.92 * q), o)) > 0.93) return 'window';
  return null;
}

const quad = (x, y, nx, ny, d, t) => { const h = t / 2; return [[x + ny * h, y - nx * h], [x + nx * d + ny * h, y + ny * d - nx * h], [x + nx * d - ny * h, y + ny * d + nx * h], [x - ny * h, y + nx * h]]; };
// x, y = middle of the opening
export const makeOpening = (type, x, y, ux, uy, width, thickness, swing) => opening(type, x - (ux * width) / 2, y - (uy * width) / 2, ux, uy, width, thickness, swing);
const opening = (type, x, y, nx, ny, d, t, swing) => ({ type, width: d, thickness: t, swing, x: x + (nx * d) / 2, y: y + (ny * d) / 2, ux: nx, uy: ny, outer: quad(x, y, nx, ny, d, t), holes: [] });

// Windows drawn across an unbroken wall: a thin line between the two wall faces.
function windowsInWalls(R, walls, inkPaths, maxWall, inkWidth) {
  const inside = R.intersect(R.offset(walls, -0.025), inkPaths);
  const shapes = R.shapes(walls), edges = edgesOf(shapes, 0), found = [];
  for (const s of R.shapes(inside)) {
    const r = s.outer;
    let L = 0, ux = 1, uy = 0;
    r.forEach((a, i) => { const b = r[(i + 1) % r.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > L) { L = l; ux = (b[0] - a[0]) / l; uy = (b[1] - a[1]) / l; } });
    const along = r.map(([x, y]) => x * ux + y * uy), across = r.map(([x, y]) => -x * uy + y * ux);
    const a0 = Math.min(...along) + inkWidth / 2, a1 = Math.max(...along) - inkWidth / 2, c0 = Math.min(...across), c1 = Math.max(...across);
    const d = a1 - a0;
    if (d < 0.35 || d > 3.6 || L < d * 0.6 || c1 - c0 > maxWall) continue;
    const m = (a0 + a1) / 2, c = (c0 + c1) / 2, x = ux * m - uy * c, y = uy * m + ux * c;
    const up = cast(edges, x, y, -uy, ux, 1e-4), down = cast(edges, x, y, uy, -ux, 1e-4);
    if (!up || !down || !up.square || !down.square) continue;
    const t = up.d + down.d, area = Math.abs(R.area([R.toInt(r), ...s.holes.map((h) => R.toInt(h))]));
    if (t > maxWall * 1.3 || area > d * t * 0.4) continue;
    const mid = (up.d - down.d) / 2;
    found.push(opening('window', x - uy * mid - (ux * d) / 2, y + ux * mid - (uy * d) / 2, ux, uy, d, t));
  }
  // several glass lines make one window
  return found.sort((p, q) => q.width - p.width).filter((p, i) => !found.slice(0, i).some((q) => Math.abs((p.x - q.x) * q.ux + (p.y - q.y) * q.uy) < (q.width + p.width) / 2 - 0.02 && Math.abs(-(p.x - q.x) * q.uy + (p.y - q.y) * q.ux) < q.thickness / 2));
}

// walls: integer paths. drawn: { lines } or { pixels: { at, cell } } = everything on the plan. Metres.
export function findOpenings(R, walls, { drawn, inkPaths, style, maxWall, inkWidth = 0, tolerance = 0 }) {
  const b = bounds(R.shapes(walls).map((s) => s.outer));
  if (!Number.isFinite(b.x0) || Math.max(b.x1 - b.x0, b.y1 - b.y0) > 400) return { openings: [], walls };
  const windows = style === 'double' && inkPaths ? windowsInWalls(R, walls, inkPaths, maxWall, inkWidth) : [];
  if (windows.length) walls = R.difference(walls, windows.map((w) => R.toInt(quad(w.x - (w.ux * w.width) / 2, w.y - (w.uy * w.width) / 2, w.ux, w.uy, w.width, w.thickness + 0.02))));

  const max = maxWall * 1.25, grid = inkGrid(b, drawn);
  const edges = edgesOf(R.shapes(walls, 0.002), tolerance), found = [...windows];
  const covered = (o) => found.some((q) => Math.hypot(q.x - o.x, q.y - o.y) < Math.max(0.15, Math.min(q.width, o.width) * 0.5));
  for (const e of edges) {
    if (!isCap(e, max)) continue;
    const x = (e.a[0] + e.b[0]) / 2, y = (e.a[1] + e.b[1]) / 2, [nx, ny] = e2n(e);
    const hit = cast(edges, x, y, nx, ny, 0.02);
    if (!hit || !hit.square || hit.d < 0.4 || hit.d > 4) continue;
    const facing = isCap(hit.e, max), sign = evidence(grid, x, y, nx, ny, hit.d, e.L);
    if (!facing && !sign) continue; // a wall ending across a corridor is not a door
    const type = sign === 'door' && hit.d > 2.6 ? 'open' : sign ?? (hit.d <= 1.3 ? 'door' : 'open');
    const o = opening(type, x, y, nx, ny, hit.d, e.L, sign === 'door');
    if (!covered(o)) found.push(o);
  }
  return { openings: found, walls };
}
