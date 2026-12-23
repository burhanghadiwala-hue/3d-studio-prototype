// Shapes -> 3D geometry. Everything is in metres with Y up, sitting on Y = 0.
import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { bounds, rasterize, revolveProfile } from './shapes.js';

const toShape = ({ outer, holes }) => {
  const v = (r) => r.map(([x, y]) => new THREE.Vector2(x, y));
  const s = new THREE.Shape(v(outer));
  s.holes = holes.map((h) => new THREE.Path(v(h)));
  return s;
};

// Drawing plane becomes the ground (north = -Z).
export function extrudeUp(shapes, height, base = 0) {
  const g = new THREE.ExtrudeGeometry(shapes.map(toShape), { depth: height, bevelEnabled: false });
  g.rotateX(-Math.PI / 2);
  g.translate(0, base, 0);
  return g;
}

// Wall above doors, wall below and above windows, plus glass and door panels.
export function openingParts(openings, { wallHeight: H, doorHeight, sill, windowTop, doorPanels }) {
  const walls = [], glass = [], doors = [];
  const slab = (o, thick) => { // same opening, thinner
    const h = thick / 2, d = o.width / 2, p = (l, c) => [o.x + o.ux * l - o.uy * c, o.y + o.uy * l + o.ux * c];
    return { outer: [p(-d, -h), p(d, -h), p(d, h), p(-d, h)], holes: [] };
  };
  const put = (list, shape, from, to) => { if (to - from > 0.005) list.push(extrudeUp([shape], to - from, from)); };
  for (const o of openings) {
    if (o.type === 'wall') put(walls, o, 0, H);
    if (o.type === 'door') {
      put(walls, o, doorHeight, H);
      if (doorPanels && o.swing) put(doors, slab(o, Math.min(0.04, o.thickness * 0.6)), 0, Math.min(doorHeight, H));
    }
    if (o.type === 'window') {
      const top = Math.min(windowTop, H), low = Math.min(sill, top);
      put(walls, o, 0, low); put(walls, o, top, H);
      put(glass, slab(o, Math.min(0.02, o.thickness * 0.4)), low, top);
    }
  }
  return { walls, glass, doors };
}

// uvAt(x, y) maps the drawing plane to the picture; used to keep the photo on the model.
function planarUV(g, uvAt) {
  const p = g.attributes.position, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) uv.set(uvAt(p.getX(i), p.getY(i)), i * 2);
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

export function floorSlab(shapes, thickness, uvAt) {
  const g = new THREE.ExtrudeGeometry(shapes.map(toShape), { depth: thickness, bevelEnabled: false });
  if (uvAt) planarUV(g, uvAt);
  g.rotateX(-Math.PI / 2);
  g.translate(0, -thickness, 0);
  return g;
}

// Upright flat part, optionally with rounded edges
export function extrudePart(shapes, depth, bevel, uvAt) {
  const b = bounds(shapes.map((s) => s.outer));
  const r = bevel ? Math.min(depth * 0.25, Math.max(b.x1 - b.x0, b.y1 - b.y0) * 0.01) : 0;
  let g = new THREE.ExtrudeGeometry(shapes.map(toShape), {
    depth: depth - 2 * r, bevelEnabled: r > 0, bevelSize: r, bevelThickness: r, bevelOffset: -r, bevelSegments: 3,
  });
  if (uvAt) planarUV(g, uvAt);
  g = toCreasedNormals(g, THREE.MathUtils.degToRad(32)); // smooth curves, crisp corners
  g.translate(0, -b.y0, 0);
  return g;
}

export function revolve(shapes, axisMode, uvAt) {
  const b = bounds(shapes.map((s) => s.outer));
  const axis = axisMode === 'left' ? b.x0 : axisMode === 'right' ? b.x1 : (b.x0 + b.x1) / 2;
  const profile = revolveProfile(shapes, axis);
  const pts = [new THREE.Vector2(0, profile[0][1]), ...profile.map(([r, y]) => new THREE.Vector2(Math.max(r, 1e-6), y)), new THREE.Vector2(0, profile.at(-1)[1])];
  let g = new THREE.LatheGeometry(pts, 96);
  if (uvAt) {
    // project the photo from the front; the back repeats it, so there is no hard seam
    const p = g.attributes.position, uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, ...uvAt(axis + p.getX(i) * 0.98, p.getY(i)));
  }
  g = toCreasedNormals(g, THREE.MathUtils.degToRad(40));
  g.translate(0, -b.y0, 0);
  return g;
}

// How far along the edge from inside node a to outside node b the outline is crossed
const crossing = (mask, a, b) => Math.min(0.98, Math.max(0.02, (mask[a] - 0.5) / (mask[a] - mask[b])));

// Balloon height: solve lap(u) = -4 inside the mask, height = sqrt(u). A disc gives an exact half sphere.
// Uses the true distance to the outline next to the edge, otherwise the rim shows the grid as ripples.
export function inflateHeights(mask, nx, ny, iterations = 400) {
  const u = new Float32Array(nx * ny), sides = [[-1, 1], [-nx, nx]], edge = new Map();
  for (let i = nx; i < u.length - nx; i++) {
    if (mask[i] <= 0.5) continue;
    if (!sides.some(([p, q]) => mask[i + p] <= 0.5 || mask[i + q] <= 0.5)) continue;
    const w = [];
    let sum = 0;
    for (const [p, q] of sides) {
      const a = mask[i + p] > 0.5 ? 1 : crossing(mask, i, i + p), b = mask[i + q] > 0.5 ? 1 : crossing(mask, i, i + q);
      w.push(a === 1 ? 2 / (a * (a + b)) : 0, b === 1 ? 2 / (b * (a + b)) : 0);
      sum += 2 / (a * b);
    }
    edge.set(i, [...w, sum]);
  }
  const w = 2 / (1 + Math.sin(Math.PI / Math.max(nx, ny))); // over-relaxation converges in about n steps
  for (let it = 0; it < iterations; it++) {
    for (let parity = 0; parity < 2; parity++) for (let y = 1; y < ny - 1; y++) for (let x = 1 + ((y + parity) & 1); x < nx - 1; x += 2) {
      const i = y * nx + x;
      if (mask[i] <= 0.5) continue;
      const e = edge.get(i);
      const target = e ? (e[0] * u[i - 1] + e[1] * u[i + 1] + e[2] * u[i - nx] + e[3] * u[i + nx] + 4) / e[4]
        : (u[i - 1] + u[i + 1] + u[i - nx] + u[i + nx] + 4) / 4;
      u[i] += w * (target - u[i]);
    }
  }
  for (let i = 0; i < u.length; i++) u[i] = Math.sqrt(Math.max(0, u[i]));
  return u; // in cells
}

// Closed mesh from a front and back height per grid node, cut cleanly along the mask outline.
// front(i)/back(i) are only read inside the mask; `rim(inside, side)` gives the height on the outline.
function sheetMesh(mask, nx, ny, pos, front, back, rim, uvAt) {
  const P = [], UV = [], I = [];
  const add = (x, y, z) => { P.push(x, y, z); UV.push(...uvAt(x, y)); return P.length / 3 - 1; };
  const inside = (i) => mask[i] > 0.5;
  const nodes = new Map(), cuts = new Map(), wall = new Map();
  const node = (i) => {
    if (!nodes.has(i)) { const [x, y] = pos(i % nx, (i / nx) | 0); nodes.set(i, [add(x, y, front(i)), add(x, y, back(i))]); }
    return nodes.get(i);
  };
  const cut = (a, b) => {
    const k = a < b ? a * nx * ny + b : b * nx * ny + a;
    if (!cuts.has(k)) {
      const t = inside(a) ? crossing(mask, a, b) : 1 - crossing(mask, b, a);
      const [x, y] = pos((a % nx) * (1 - t) + (b % nx) * t, ((a / nx) | 0) * (1 - t) + ((b / nx) | 0) * t);
      const i = inside(a) ? a : b, zf = rim(i, 0), zb = rim(i, 1);
      const f = add(x, y, zf);
      cuts.set(k, [f, zf - zb > 1e-9 ? add(x, y, zb) : f, x, y, zf, zb]);
    }
    return cuts.get(k);
  };
  const wallVert = (c) => { // separate vertices give the side a sharp edge
    if (!wall.has(c)) wall.set(c, [add(c[2], c[3], c[4]), add(c[2], c[3], c[5])]);
    return wall.get(c);
  };
  for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
    const c = [y * nx + x, y * nx + x + 1, (y + 1) * nx + x + 1, (y + 1) * nx + x];
    const on = c.map(inside), n = on.filter(Boolean).length;
    if (!n) continue;
    // walk round the cell; opposite-corner cells become two separate corners
    const polys = [];
    if (n === 2 && on[0] === on[2]) for (let k = 0; k < 4; k++) { if (on[k]) polys.push([cut(c[(k + 3) % 4], c[k]), node(c[k]), cut(c[k], c[(k + 1) % 4])]); }
    else {
      const poly = [];
      for (let k = 0; k < 4; k++) { const m = (k + 1) % 4; if (on[k]) poly.push(node(c[k])); if (on[k] !== on[m]) poly.push(cut(c[k], c[m])); }
      polys.push(poly);
    }
    for (const p of polys) {
      for (let k = 1; k < p.length - 1; k++) I.push(p[0][0], p[k][0], p[k + 1][0], p[0][1], p[k + 1][1], p[k][1]);
      for (let k = 0; k < p.length; k++) {
        const a = p[k], b = p[(k + 1) % p.length];
        if (a.length < 6 || b.length < 6 || a[0] === a[1] || b[0] === b[1]) continue;
        const A = wallVert(a), B = wallVert(b);
        I.push(A[0], A[1], B[1], A[0], B[1], B[0]);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  g.setIndex(I);
  g.computeVertexNormals();
  return g;
}

function gridFor(shapes, detail) {
  const b = bounds(shapes.map((s) => s.outer));
  const cell = Math.max(b.x1 - b.x0, b.y1 - b.y0) / detail;
  const nx = Math.ceil((b.x1 - b.x0) / cell) + 4, ny = Math.ceil((b.y1 - b.y0) / cell) + 4;
  const x0 = b.x0 - 2 * cell, y0 = b.y0 - 2 * cell;
  const at = (gx, gy) => [x0 + (gx + 0.5) * cell, y0 + (gy + 0.5) * cell];
  return { b, cell, nx, ny, at, mask: rasterize(shapes, x0, y0, cell, nx, ny) };
}

// Rounded solid from a silhouette. depthAt(x, y) (0..1, from AI depth) reshapes the front if given.
export function inflate(shapes, { fullness = 1, detail = 180, depthAt = null }, uvAt = (x, y) => [x, y]) {
  const { b, cell, nx, ny, at, mask } = gridFor(shapes, detail);
  const h = inflateHeights(mask, nx, ny);
  let top = 0;
  for (const v of h) top = Math.max(top, v);
  const front = (i) => {
    const round = h[i] * cell * fullness;
    if (!depthAt) return round;
    const d = depthAt(...at(i % nx, (i / nx) | 0));
    const edge = Math.min(1, h[i] / (top * 0.45)); // keep the outline closed
    return (0.25 * h[i] + 1.5 * top * d * edge) * cell * fullness;
  };
  const g = sheetMesh(mask, nx, ny, at, front, (i) => -h[i] * cell * fullness * (depthAt ? 0.7 : 1), () => 0, uvAt);
  g.translate(0, -b.y0, 0);
  return g;
}

// Picture as a raised panel: heightAt(x, y) is 0..1
export function relief(shapes, { height, base, detail = 300, heightAt }, uvAt) {
  const { b, nx, ny, at, mask } = gridFor(shapes, detail);
  const z = (i) => base + height * heightAt(...at(i % nx, (i / nx) | 0));
  const g = sheetMesh(mask, nx, ny, at, z, () => 0, (i, side) => (side ? 0 : z(i)), uvAt);
  g.translate(0, -b.y0, 0);
  return g;
}

// 3D faces stored in a DWG/DXF (Z up in the file)
export function facesGeometry(faces) {
  const P = [];
  for (const { pts } of faces) for (let k = 1; k < pts.length - 1; k++) for (const p of [pts[0], pts[k], pts[k + 1]]) P.push(p[0], p[2], -p[1]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((P.length / 3) * 2), 2));
  g.computeVertexNormals();
  return toCreasedNormals(g, THREE.MathUtils.degToRad(30));
}
