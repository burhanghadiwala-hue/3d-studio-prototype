// Turns parsed DXF (dxf-parser) or DWG (LibreDWG) data into one simple form:
// flat 2D paths grouped by layer, plus any real 3D faces the file contains.
// Coordinates stay in the file's own units. No DOM, so it runs in a worker and in Node.

// metres per drawing unit for the $INSUNITS header value
const UNIT_METRES = { 1: 0.0254, 2: 0.3048, 4: 0.001, 5: 0.01, 6: 1, 7: 1000, 9: 0.0000254, 10: 0.9144, 14: 0.1 };

const TAU = Math.PI * 2;
const ARC_STEP = Math.PI / 24;
const IGNORED = new Set(['TEXT', 'MTEXT', 'ATTRIB', 'ATTDEF', 'DIMENSION', 'LEADER', 'MULTILEADER', 'MLEADER', 'TOLERANCE',
  'POINT', 'VIEWPORT', 'XLINE', 'RAY', 'WIPEOUT', 'ACAD_TABLE', 'TABLE', 'IMAGE', 'OLE2FRAME', 'SEQEND']);

function arcPoints(cx, cy, r, a0, a1) {
  let sweep = (a1 - a0) % TAU;
  if (sweep <= 1e-9) sweep += TAU;
  const n = Math.max(2, Math.ceil(sweep / ARC_STEP));
  const pts = [];
  for (let i = 0; i <= n; i++) pts.push([cx + r * Math.cos(a0 + (sweep * i) / n), cy + r * Math.sin(a0 + (sweep * i) / n)]);
  return pts;
}

// Polyline with "bulge" arcs between vertices.
function bulgePoints(verts, closed) {
  const out = [];
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const a = verts[i];
    out.push([a.x, a.y]);
    const b = verts[i + 1] ?? (closed ? verts[0] : null);
    const k = a.bulge || 0;
    if (!b || Math.abs(k) < 1e-6) continue;
    const theta = 4 * Math.atan(k);
    const dx = b.x - a.x, dy = b.y - a.y;
    const f = (1 - k * k) / (4 * k);
    const cx = (a.x + b.x) / 2 - dy * f, cy = (a.y + b.y) / 2 + dx * f;
    const r = Math.hypot(a.x - cx, a.y - cy), start = Math.atan2(a.y - cy, a.x - cx);
    const steps = Math.ceil(Math.abs(theta) / ARC_STEP);
    for (let s = 1; s < steps; s++) out.push([cx + r * Math.cos(start + (theta * s) / steps), cy + r * Math.sin(start + (theta * s) / steps)]);
  }
  return out;
}

// De Boor evaluation (rational when weights are given).
function splinePoints(degree, knots, ctrl, weights) {
  const n = ctrl.length;
  if (n < 2) return [];
  if (!knots || knots.length < n + degree + 1) return ctrl.map((p) => [p.x, p.y]);
  const lo = knots[degree], hi = knots[n];
  const steps = Math.min(400, Math.max(16, n * 8));
  const out = [];
  for (let s = 0; s <= steps; s++) {
    const t = lo + ((hi - lo) * s) / steps;
    let k = degree;
    while (k < n - 1 && t >= knots[k + 1]) k++;
    const d = [];
    for (let j = 0; j <= degree; j++) {
      const p = ctrl[j + k - degree], w = weights?.[j + k - degree] || 1;
      d.push([p.x * w, p.y * w, w]);
    }
    for (let r = 1; r <= degree; r++) {
      for (let j = degree; j >= r; j--) {
        const i = j + k - degree;
        const den = knots[i + degree - r + 1] - knots[i];
        const a = den ? (t - knots[i]) / den : 0;
        for (let c = 0; c < 3; c++) d[j][c] = (1 - a) * d[j - 1][c] + a * d[j][c];
      }
    }
    out.push([d[degree][0] / d[degree][2], d[degree][1] / d[degree][2]]);
  }
  return out;
}

// Smooth curve through points, for splines stored as fit points only.
function fitPointCurve(p) {
  if (p.length < 3) return p.map((q) => [q.x, q.y]);
  const out = [];
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i - 1] ?? p[i], b = p[i], c = p[i + 1], d = p[i + 2] ?? c;
    for (let s = 0; s < 8; s++) {
      const t = s / 8, t2 = t * t, t3 = t2 * t;
      const f = (k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t2 + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t3);
      out.push([f('x'), f('y')]);
    }
  }
  out.push([p.at(-1).x, p.at(-1).y]);
  return out;
}

// Mirrored entities are stored in a flipped coordinate system (extrusion Z = -1).
const isFlipped = (e) => (e.extrusionDirection?.z ?? e.extrusionDirectionZ ?? 1) < 0;
const corners = (e) => e.vertices ?? e.points ?? [e.corner1, e.corner2, e.corner3, e.corner4].filter(Boolean);

function entityToGeometry(e) {
  const flip = (pts) => (isFlipped(e) ? pts.map(([x, y]) => [-x, y]) : pts);
  switch (e.type) {
    case 'LINE': {
      const a = e.startPoint ?? e.vertices[0], b = e.endPoint ?? e.vertices[1];
      return { pts: [[a.x, a.y], [b.x, b.y]], closed: false };
    }
    case 'LWPOLYLINE': case 'POLYLINE': case 'POLYLINE2D': case 'POLYLINE3D': {
      if (e.isPolyfaceMesh || e.vertices?.some((v) => v.polyfaceMeshVertex || v.polyfaceIndex0 !== undefined)) return polyface(e);
      if (e.is3dPolygonMesh || e.type === 'POLYLINE' && e.vertices?.some((v) => v.threeDPolylineMesh)) return null;
      const verts = (e.vertices ?? []).filter((v) => !v.splineControlPoint);
      // LibreDWG keeps the raw DWG flags for LWPOLYLINE, where "closed" is 512 and 1 means something else.
      const closed = e.shape ?? !!((e.flag ?? 0) & (e.type === 'LWPOLYLINE' ? 512 : 1));
      if (verts.length < 2) return null;
      return { pts: flip(bulgePoints(verts, closed)), closed };
    }
    case 'ARC': return { pts: flip(arcPoints(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle)), closed: false };
    case 'CIRCLE': return { pts: flip(arcPoints(e.center.x, e.center.y, e.radius, 0, TAU).slice(0, -1)), closed: true };
    case 'ELLIPSE': {
      const { x: mx, y: my } = e.majorAxisEndPoint;
      const s = isFlipped(e) ? -e.axisRatio : e.axisRatio;
      const full = Math.abs(Math.abs(e.endAngle - e.startAngle) - TAU) < 1e-4;
      const pts = arcPoints(0, 0, 1, e.startAngle, e.endAngle).map(([c, d]) => [e.center.x + mx * c - my * s * d, e.center.y + my * c + mx * s * d]);
      if (full) pts.pop();
      return { pts, closed: full };
    }
    case 'SPLINE': {
      const ctrl = e.controlPoints ?? [];
      const pts = ctrl.length ? splinePoints(e.degree ?? e.degreeOfSplineCurve ?? 3, e.knots ?? e.knotValues, ctrl, e.weights) : fitPointCurve(e.fitPoints ?? []);
      if (pts.length < 2) return null;
      const [a, b] = [pts[0], pts.at(-1)];
      return { pts, closed: pts.length > 3 && Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6 * (1 + Math.abs(a[0]) + Math.abs(a[1])) };
    }
    case 'MLINE': { // parallel lines, often used for walls
      const out = [];
      for (let i = 0; i < (e.vertices[0]?.lines.length ?? 0); i++) {
        out.push({ closed: !!(e.flags & 2), pts: e.vertices.map((v) => {
          const d = v.lines[i]?.segmentParams[0] ?? 0;
          return [v.vertex.x + v.miterDirection.x * d, v.vertex.y + v.miterDirection.y * d];
        }) });
      }
      return out.length ? { multi: out } : null;
    }
    case 'SOLID': case 'TRACE': {
      const c = corners(e);
      if (c.length < 3) return null;
      const o = c.length > 3 ? [c[0], c[1], c[3], c[2]] : c; // stored in "bow-tie" order
      return { pts: flip(o.map((p) => [p.x, p.y])), closed: true };
    }
    case '3DFACE': return { faces: [corners(e).slice(0, 4).map((p) => [p.x, p.y, p.z || 0])] };
    default: return null;
  }
}

// Outline of a filled or patterned area, which is how many offices draw walls
function hatchRings(e) {
  const rings = [];
  for (const path of e.boundaryPaths ?? []) {
    let pts = [];
    if (path.vertices) pts = bulgePoints(path.vertices, true);
    else for (const g of path.edges ?? []) {
      let part = [];
      if (g.type === 1) part = [[g.start.x, g.start.y], [g.end.x, g.end.y]];
      if (g.type === 2 || g.type === 3) {
        const cw = g.isCCW === false || g.isCCW === 0, [a, b] = cw ? [-g.endAngle, -g.startAngle] : [g.startAngle, g.endAngle];
        if (g.type === 2) part = arcPoints(g.center.x, g.center.y, g.radius, a, b);
        else { const { x: mx, y: my } = g.end, k = g.lengthOfMinorAxis; part = arcPoints(0, 0, 1, a, b).map(([c, s]) => [g.center.x + mx * c - my * k * s, g.center.y + my * c + mx * k * s]); }
        if (cw) part.reverse();
      }
      if (g.type === 4) part = splinePoints(g.degree, g.knots, g.controlPoints ?? [], null);
      // edges are not always stored in the direction they are walked
      if (pts.length && part.length) { const q = pts.at(-1), d = (p) => Math.hypot(p[0] - q[0], p[1] - q[1]); if (d(part.at(-1)) < d(part[0])) part.reverse(); }
      pts.push(...part);
    }
    if (pts.length > 2) rings.push(pts);
  }
  return isFlipped(e) ? rings.map((r) => r.map(([x, y]) => [-x, y])) : rings;
}

// Text without the formatting codes of MTEXT
const plainText = (t) => String(t ?? '').replace(/\\S([^;]*?)[\^#/]([^;]*);/g, ' $1/$2').replace(/\\[ACcFfHhQTWp][^;]*;/g, '').replace(/\\[LlOoKk]/g, '').replace(/\\P|\\X/g, ' ').replace(/[{}]/g, '').replace(/%%[cdp]/gi, '').trim();

// A straight dimension: how long it is in the drawing, and what is written on it
function dimension(e, blocks) {
  if (((e.dimensionType ?? 0) & 7) > 1) return null; // angles, radii
  const a = e.subDefinitionPoint1 ?? e.linearOrAngularPoint1, b = e.subDefinitionPoint2 ?? e.linearOrAngularPoint2;
  if (!a || !b) return null;
  let length = Math.hypot(b.x - a.x, b.y - a.y);
  if (((e.dimensionType ?? 0) & 7) === 0) { const r = e.rotationAngle ?? ((e.angle ?? 0) * Math.PI) / 180; length = Math.abs((b.x - a.x) * Math.cos(r) + (b.y - a.y) * Math.sin(r)); }
  if (!(length > 0)) return null;
  const drawn = () => { const t = blocks.get(e.block ?? e.name)?.entities.find((q) => q.type === 'MTEXT' || q.type === 'TEXT'); return plainText(t?.text?.text ?? t?.text); };
  const own = plainText(e.text);
  return { length, text: own && !own.includes('<>') ? own : drawn(), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function polyface(e) {
  const face = (v) => [v.faceA ?? v.polyfaceIndex0, v.faceB ?? v.polyfaceIndex1, v.faceC ?? v.polyfaceIndex2, v.faceD ?? v.polyfaceIndex3];
  const pos = e.vertices.filter((v) => !face(v).some(Boolean));
  const faces = [];
  for (const v of e.vertices) {
    const ids = face(v).filter(Boolean).map((i) => pos[Math.abs(i) - 1]);
    if (ids.length >= 3 && ids.every(Boolean)) faces.push(ids.map((p) => [p.x, p.y, p.z || 0]));
  }
  return faces.length ? { faces } : null;
}

// 2D affine [a b c d e f] plus Z scale and offset
const IDENTITY = { m: [1, 0, 0, 1, 0, 0], sz: 1, tz: 0 };
const apply = ({ m }, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
function compose(P, C) {
  const [a, b, c, d, e, f] = P.m, [g, h, i, j, k, l] = C.m;
  return { m: [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f], sz: P.sz * C.sz, tz: P.sz * C.tz + P.tz };
}

function buildDrawing({ entities, blocks, layerInfo, insunits }) {
  const paths = [], faces = [], fills = [], dimensions = [], skipped = {}, layers = new Map();
  const layer = (name) => {
    if (!layers.has(name)) layers.set(name, { name, count: 0, visible: layerInfo.get(name)?.visible ?? true, color: layerInfo.get(name)?.color ?? 0 });
    return layers.get(name);
  };
  const skip = (t) => { skipped[t] = (skipped[t] || 0) + 1; };

  const visit = (list, T, parentLayer, depth, group = null) => {
    for (const e of list ?? []) {
      if (e.isInPaperSpace || e.inPaperSpace || e.visible === false || e.isVisible === false) continue;
      const own = e.layer || '0';
      const name = own === '0' && parentLayer ? parentLayer : own; // layer 0 inside a block takes the block's layer
      if (e.type === 'INSERT') {
        const block = blocks.get(e.name);
        if (!block || depth > 12) { skip('INSERT'); continue; }
        const p = e.insertionPoint ?? e.position;
        const sx = e.xScale || 1, sy = e.yScale || 1, sz = e.zScale || 1;
        const r = e.rotationRad ?? 0, c = Math.cos(r), s = Math.sin(r);
        const cols = Math.min(200, e.columnCount || 1), rows = Math.min(200, e.rowCount || 1);
        for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
          const ox = i * (e.columnSpacing || 0), oy = j * (e.rowSpacing || 0);
          let M = { m: [c * sx, s * sx, -s * sy, c * sy, p.x + c * ox - s * oy, p.y + s * ox + c * oy], sz, tz: p.z || 0 };
          M = compose(M, { m: [1, 0, 0, 1, -block.base.x, -block.base.y], sz: 1, tz: 0 });
          if (isFlipped(e)) M = compose({ m: [-1, 0, 0, 1, 0, 0], sz: 1, tz: 0 }, M);
          visit(block.entities, compose(T, M), name, depth + 1, group ?? { name: e.name });
        }
        continue;
      }
      if (e.type === 'DIMENSION') {
        const d = dimension(e, blocks);
        if (d) { const [x, y] = apply(T, d.x, d.y); dimensions.push({ text: d.text, x, y, length: d.length * Math.sqrt(Math.abs(T.m[0] * T.m[3] - T.m[1] * T.m[2])) }); }
        continue;
      }
      if (e.type === 'HATCH') {
        try {
          const rings = hatchRings(e).map((r) => r.map(([x, y]) => apply(T, x, y))).filter((r) => r.every((p) => p.every(Number.isFinite)));
          if (rings.length) { fills.push({ layer: name, rings, block: group?.name ?? null }); layer(name).count++; }
        } catch { skip('HATCH'); }
        continue;
      }
      if (IGNORED.has(e.type)) continue;
      let g = null;
      try { g = entityToGeometry(e); } catch { /* damaged entity: counted below */ }
      if (!g) { skip(e.type); continue; }
      if (!g.faces) {
        for (const line of g.multi ?? [g]) {
          const pts = line.pts.map(([x, y]) => apply(T, x, y)).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
          if (pts.length > 1) paths.push({ layer: name, closed: line.closed, pts, block: group?.name ?? null });
        }
        layer(name).count++;
      } else {
        for (const f of g.faces) faces.push({ layer: name, pts: f.map(([x, y, z]) => [...apply(T, x, y), z * T.sz + T.tz]) });
        layer(name).count++;
      }
    }
  };
  visit(entities, IDENTITY, null, 0);
  return { paths, faces, fills, dimensions, layers: [...layers.values()], skipped, metresPerUnit: UNIT_METRES[insunits] ?? null };
}

export function drawingFromDxf(dxf) {
  const blocks = new Map();
  const fix = (list) => (list ?? []).map((e) => (e.type === 'INSERT' ? { ...e, rotationRad: ((e.rotation || 0) * Math.PI) / 180 } : e));
  for (const [name, b] of Object.entries(dxf.blocks ?? {})) blocks.set(name, { base: b.position ?? { x: 0, y: 0 }, entities: fix(b.entities) });
  const layerInfo = new Map(Object.values(dxf.tables?.layer?.layers ?? {}).map((l) => [l.name, { visible: l.visible !== false && !l.frozen, color: l.color }]));
  return buildDrawing({ entities: fix(dxf.entities), blocks, layerInfo, insunits: dxf.header?.$INSUNITS });
}

export function drawingFromDwg(db) {
  const blocks = new Map();
  const fix = (list) => (list ?? []).map((e) => (e.type === 'INSERT' ? { ...e, rotationRad: e.rotation || 0 } : e));
  for (const b of db.tables.BLOCK_RECORD.entries) blocks.set(b.name, { base: b.basePoint ?? { x: 0, y: 0 }, entities: fix(b.entities) });
  const layerInfo = new Map(db.tables.LAYER.entries.map((l) => [l.name, { visible: !l.off && !l.frozen, color: l.color }]));
  // db.entities also lists paper-space items; the model space block has only the model
  const model = blocks.get('*Model_Space') ?? blocks.get('*MODEL_SPACE');
  return buildDrawing({ entities: model?.entities?.length ? model.entities : fix(db.entities), blocks, layerInfo, insunits: db.header?.INSUNITS });
}
