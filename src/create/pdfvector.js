// Reads the exact lines out of a PDF page, so CAD exports don't have to be traced from pixels.
// Coordinates are page pixels (Y down), the same as the rendered page. No DOM.
const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
const at = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const light = (c) => {
  if (typeof c !== 'string' || c[0] !== '#') return false;
  const n = parseInt(c.slice(1, 7), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
};
const MAX_PATHS = 80000;

// Returns { lines: [{ pts, closed, width }], fills: [[ring]] } or null when the page has too much or too little to use.
export function pdfVectors({ fnArray, argsArray }, OPS, viewTransform, isVisible = () => true) {
  const lines = [], fills = [];
  let g = { m: viewTransform, width: 1, stroke: 0, fill: 0 };
  const stack = [], hidden = [];
  for (let i = 0; i < fnArray.length; i++) {
    const a = argsArray[i];
    switch (fnArray[i]) {
      case OPS.save: stack.push({ ...g }); break;
      case OPS.restore: if (stack.length) g = stack.pop(); break;
      case OPS.transform: g.m = mul(g.m, a); break;
      case OPS.paintFormXObjectBegin: stack.push({ ...g }); if (a?.[0]) g.m = mul(g.m, a[0]); break;
      case OPS.paintFormXObjectEnd: if (stack.length) g = stack.pop(); break;
      case OPS.setLineWidth: g.width = a[0]; break;
      case OPS.setGState: for (const [k, v] of a[0]) if (k === 'LW') g.width = v; break;
      case OPS.setStrokeRGBColor: g.stroke = light(a[0]) || 0; break;
      case OPS.setFillRGBColor: g.fill = light(a[0]) || 0; break;
      case OPS.setFillColorN: case OPS.shadingFill: g.fill = 255; break; // patterns are not walls
      case OPS.beginMarkedContentProps: hidden.push(a[0] === 'OC' && !isVisible(a[1])); break;
      case OPS.beginMarkedContent: hidden.push(false); break;
      case OPS.endMarkedContent: hidden.pop(); break;
      case OPS.constructPath: {
        const op = a[0], data = a[1]?.[0];
        const strokes = [OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].includes(op) && g.stroke < 235;
        const fillsIt = [OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].includes(op) && g.fill < 170;
        if (!data?.length || hidden.includes(true) || (!strokes && !fillsIt)) break;
        const subs = flatten(data, g.m);
        if ([OPS.closeStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].includes(op) && subs.length) subs.at(-1).closed = true;
        const width = g.width * Math.sqrt(Math.abs(g.m[0] * g.m[3] - g.m[1] * g.m[2]));
        if (strokes) for (const p of subs) if (p.pts.length > 1) lines.push({ ...p, width });
        if (fillsIt) { const rings = subs.map((p) => p.pts).filter((r) => r.length > 2); if (rings.length) fills.push(rings); }
        if (lines.length + fills.length > MAX_PATHS) return null;
        break;
      }
      default:
    }
  }
  return lines.length + fills.length >= 8 ? { lines: joinSegments(lines), fills } : null;
}

function flatten(d, m) {
  const subs = [];
  let cur = null, x = 0, y = 0;
  const curve = (x1, y1, x2, y2, x3, y3) => {
    for (let k = 1; k <= 12; k++) {
      const t = k / 12, u = 1 - t;
      cur.pts.push(at(m, u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3));
    }
    x = x3; y = y3;
  };
  for (let i = 0; i < d.length;) {
    const c = d[i++];
    if (c === 0) { x = d[i++]; y = d[i++]; cur = { pts: [at(m, x, y)], closed: false }; subs.push(cur); continue; }
    if (!cur) return subs;
    if (c === 1) { x = d[i++]; y = d[i++]; cur.pts.push(at(m, x, y)); }
    else if (c === 2) { curve(d[i], d[i + 1], d[i + 2], d[i + 3], d[i + 4], d[i + 5]); i += 6; }
    else if (c === 3) { const [qx, qy, ex, ey] = [d[i], d[i + 1], d[i + 2], d[i + 3]]; i += 4; curve(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey); }
    else if (c === 4) cur.closed = true;
    else return subs;
  }
  return subs;
}

// Curves are often written as many tiny pieces; join pieces drawn one after another.
function joinSegments(lines) {
  const out = [];
  for (const l of lines) {
    const p = out.at(-1);
    if (p && !p.closed && !l.closed && p.width === l.width && Math.hypot(p.pts.at(-1)[0] - l.pts[0][0], p.pts.at(-1)[1] - l.pts[0][1]) < 1e-3) {
      const [a, b] = [p.pts.at(-2), p.pts.at(-1)], c = l.pts[1];
      const turn = Math.abs(Math.atan2((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]), (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])));
      if (turn < 0.35) { for (let k = 1; k < l.pts.length; k++) p.pts.push(l.pts[k]); continue; }
    }
    out.push({ ...l, pts: l.pts.slice() });
  }
  return out;
}
