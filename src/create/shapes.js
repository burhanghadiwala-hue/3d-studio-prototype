// Polygon operations shared by every source. Shapes are [{ outer: ring, holes: [ring] }], Y up.
import ClipperLib from 'clipper-lib';
import { ringArea } from './trace.js';

const { Clipper, ClipperOffset, JoinType, EndType, PolyType, ClipType, PolyFillType, PolyTree } = ClipperLib;

// Integer grid sized to the data: fine enough for small parts, small enough for fast maths.
export class Region {
  constructor(extent) { this.S = 2e7 / Math.max(extent, 1e-9); }

  toInt(ring) { return ring.map(([x, y]) => ({ X: Math.round(x * this.S), Y: Math.round(y * this.S) })); }

  union(paths, evenOdd = false) {
    const c = new Clipper(), out = [];
    c.AddPaths(paths, PolyType.ptSubject, true);
    const f = evenOdd ? PolyFillType.pftEvenOdd : PolyFillType.pftNonZero;
    c.Execute(ClipType.ctUnion, out, f, f);
    return out;
  }

  fromRings(rings) { return this.union(rings.map((r) => this.toInt(r)), true); }

  clip(type, a, b) {
    const c = new Clipper(), out = [];
    c.AddPaths(a, PolyType.ptSubject, true);
    c.AddPaths(b, PolyType.ptClip, true);
    c.Execute(type, out, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
    return out;
  }
  intersect(a, b) { return this.clip(ClipType.ctIntersection, a, b); }
  difference(a, b) { return this.clip(ClipType.ctDifference, a, b); }

  // Average width of thin drawn lines
  lineWidth(paths) {
    let len = 0;
    for (const p of paths) p.forEach((a, i) => { const b = p[(i + 1) % p.length]; len += Math.hypot(b.X - a.X, b.Y - a.Y); });
    return len ? (2 * Math.abs(this.area(paths))) / (len / this.S) : 0;
  }

  offset(paths, d) {
    if (!paths.length) return [];
    const co = new ClipperOffset(2, 0.25), out = [];
    co.AddPaths(paths, JoinType.jtMiter, EndType.etClosedPolygon);
    co.Execute(out, d * this.S);
    return out;
  }

  strokes(lines, halfWidth) {
    const co = new ClipperOffset(2, 0.25), out = [];
    for (const { pts, closed } of lines) {
      const p = Clipper.CleanPolygon(this.toInt(pts), 0);
      const q = p.length >= 2 ? p : this.toInt(pts);
      co.AddPath(q, JoinType.jtMiter, closed && q.length > 2 ? EndType.etClosedLine : EndType.etOpenSquare);
    }
    co.Execute(out, halfWidth * this.S);
    return out;
  }

  // Drop connected pieces whose longest side or area is too small
  dropSmall(paths, minSide, minArea = 0) {
    return paths.length ? this.shapesInt(paths).filter(({ outer }) => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of outer) { x0 = Math.min(x0, p.X); x1 = Math.max(x1, p.X); y0 = Math.min(y0, p.Y); y1 = Math.max(y1, p.Y); }
      return Math.max(x1 - x0, y1 - y0) >= minSide * this.S && Math.abs(Clipper.Area(outer)) >= minArea * this.S * this.S;
    }).flatMap((s) => [s.outer, ...s.holes]) : [];
  }

  area(paths) { return paths.reduce((a, p) => a + Clipper.Area(p), 0) / (this.S * this.S); }

  shapesInt(paths) {
    const c = new Clipper(), tree = new PolyTree(), out = [];
    c.StrictlySimple = true; // the triangulator needs rings that never touch themselves
    c.AddPaths(paths, PolyType.ptSubject, true);
    c.Execute(ClipType.ctUnion, tree, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
    const walk = (node) => {
      for (const child of node.Childs()) {
        out.push({ outer: child.Contour(), holes: child.Childs().map((x) => x.Contour()) });
        for (const hole of child.Childs()) walk(hole);
      }
    };
    walk(tree);
    return out;
  }

  shapes(paths, tolerance = 0) {
    const back = (r) => Clipper.CleanPolygon(r, Math.max(1.415, tolerance * this.S)).map((p) => [p.X / this.S, p.Y / this.S]);
    return this.shapesInt(paths).map((s) => ({ outer: back(s.outer), holes: s.holes.map(back).filter((x) => x.length > 2) })).filter((s) => s.outer.length > 2);
  }
}

// --- floor plans ---------------------------------------------------------------
// `ink` = the drawn lines as filled areas; `lines` = the same as centre lines (CAD and vector PDF);
// `filled` = the ink also contains solid areas.
// All lengths in metres.
//  solid : walls drawn filled in       -> keep what is thicker than minWall
//  double: walls drawn as two lines    -> fill gaps up to maxWall, then as above
//  single: walls drawn as one line     -> thicken every line to `thickness`
export function findWalls(R, { ink, lines, solid: given, inkWidth = 0, filled = !lines }, { style = 'auto', minWall = 0.06, maxWall = 0.35, thickness = 0.12, minLength = 0.4 }) {
  const open = (p) => R.offset(R.offset(p, -minWall / 2), minWall / 2);
  // exact lines were given a small width for the maths; take it off again
  const solid = () => R.offset(R.dropSmall(open(ink), Math.min(minLength, maxWall * 0.6)), lines ? -inkWidth / 2 : 0);
  const double = () => {
    const big = R.dropSmall(ink, minLength); // removes text before its letters can be bridged into bars
    const filled = R.offset(R.offset(big, maxWall / 2), -(maxWall / 2 + inkWidth / 2));
    return R.dropSmall(open(filled), minLength);
  };
  const single = () => (lines ? R.dropSmall(R.strokes(lines, thickness / 2), minLength) : R.offset(R.dropSmall(ink, minLength), Math.max(0, thickness / 2 - inkWidth / 2)));
  if (style !== 'auto') return { style, walls: { solid, double, single }[style]() };

  const s = filled ? solid() : [], d = double();
  // hatched walls from a CAD file are certain; add the walls that are only drawn as two lines
  if (given?.length) return { style: 'solid', walls: R.union([...given, ...d]) };
  const aS = R.area(s), aD = R.area(d);
  if (aS > 0 && aS > aD * 0.35) return { style: 'solid', walls: s };
  const one = single();
  return aD > R.area(one) * 0.2 ? { style: 'double', walls: d } : { style: 'single', walls: one };
}

// Floor area enclosed by the walls: seal door openings, keep the outside edge only.
export function findFloor(R, walls) {
  const wallArea = R.area(walls);
  if (!(wallArea > 0)) return [];
  let result = [], area = 0;
  for (const seal of [0.6, 1.1, 2]) {
    const outers = R.offset(walls, seal).filter((p) => Clipper.Area(p) > 0);
    const next = R.dropSmall(R.offset(R.union(outers), -seal), 1, 1), a = R.area(next);
    if (a > area * 1.25) { result = next; area = a; } // a wider gap had to be closed to enclose a room
  }
  return result;
}

// --- flat parts ----------------------------------------------------------------
// Join loose lines and arcs end to end into closed loops.
export function chainLoops(paths, tol) {
  const loops = paths.filter((p) => p.closed && p.pts.length > 2).map((p) => p.pts);
  const open = paths.filter((p) => !p.closed).map((p) => p.pts);
  const cell = (v) => Math.round(v / tol);
  const grid = new Map();
  const add = (pt, i, end) => { const k = `${cell(pt[0])},${cell(pt[1])}`; if (!grid.has(k)) grid.set(k, []); grid.get(k).push([i, end]); };
  open.forEach((p, i) => { add(p[0], i, 0); add(p.at(-1), i, 1); });
  const used = new Uint8Array(open.length);
  const find = (pt) => {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const [i, end] of grid.get(`${cell(pt[0]) + dx},${cell(pt[1]) + dy}`) ?? []) {
        const q = end ? open[i].at(-1) : open[i][0];
        if (!used[i] && Math.hypot(q[0] - pt[0], q[1] - pt[1]) <= tol) return [i, end];
      }
    }
    return null;
  };
  for (let i = 0; i < open.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain = open[i].slice();
    const isClosed = () => chain.length > 2 && Math.hypot(chain[0][0] - chain.at(-1)[0], chain[0][1] - chain.at(-1)[1]) <= tol;
    while (!isClosed()) {
      const hit = find(chain.at(-1));
      if (!hit) break;
      used[hit[0]] = 1;
      const seg = hit[1] ? open[hit[0]].toReversed() : open[hit[0]];
      for (let k = 1; k < seg.length; k++) chain.push(seg[k]);
    }
    if (isClosed()) { chain.pop(); if (chain.length > 2 && Math.abs(ringArea(chain)) > tol * tol) loops.push(chain); }
  }
  return loops;
}

export function bounds(rings) {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const r of rings) for (const [x, y] of r) {
    if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x;
    if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
  }
  return b;
}

export function pointInRing(x, y, r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if ((r[i][1] > y) !== (r[j][1] > y) && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
  }
  return inside;
}
export const pointInShape = (x, y, s) => pointInRing(x, y, s.outer) && !s.holes.some((h) => pointInRing(x, y, h));

// Widest distance from the axis at each height, for turned objects.
export function revolveProfile(shapes, axis, rows = 160) {
  const rings = shapes.flatMap((s) => [s.outer, ...s.holes]);
  const b = bounds(rings), H = b.y1 - b.y0, out = [];
  for (let i = 0; i <= rows; i++) {
    const y = b.y0 + H * Math.min(1 - 1e-4, Math.max(1e-4, i / rows));
    let r = 0;
    for (const ring of rings) for (let k = 0, j = ring.length - 1; k < ring.length; j = k++) {
      const [ax, ay] = ring[j], [bx, by] = ring[k];
      if ((ay > y) !== (by > y)) r = Math.max(r, Math.abs(ax + ((y - ay) * (bx - ax)) / (by - ay) - axis));
    }
    out.push([r, b.y0 + (H * i) / rows]);
  }
  return out;
}

// Coverage (0..1) of shapes on a grid of cells, even-odd
export function rasterize(shapes, x0, y0, cell, nx, ny) {
  const out = new Float32Array(nx * ny), SUB = 4;
  const rings = shapes.flatMap((s) => [s.outer, ...s.holes]);
  const rows = Array.from({ length: ny * SUB }, () => []);
  for (const r of rings) for (let k = 0, j = r.length - 1; k < r.length; j = k++) {
    let [ax, ay] = r[j], [bx, by] = r[k];
    ax = (ax - x0) / cell; bx = (bx - x0) / cell; ay = ((ay - y0) / cell) * SUB; by = ((by - y0) / cell) * SUB;
    if (ay > by) [ax, ay, bx, by] = [bx, by, ax, ay];
    for (let s = Math.max(0, Math.ceil(ay - 0.5)); s < Math.min(rows.length, Math.ceil(by - 0.5)); s++) rows[s].push(ax + ((s + 0.5 - ay) * (bx - ax)) / (by - ay));
  }
  rows.forEach((xs, s) => {
    xs.sort((a, b) => a - b);
    const o = Math.floor(s / SUB) * nx;
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const a = Math.max(0, xs[i]), b = Math.min(nx, xs[i + 1]);
      for (let x = Math.floor(a); x < b; x++) out[o + x] += (Math.min(b, x + 1) - Math.max(a, x)) / SUB;
    }
  });
  return out;
}
