// Turns what the plan network sees (wall, door, window per pixel) into straight walls and openings,
// and works out the scale from the writing on the plan. Pure functions, no browser needed.
import { traceField } from './trace.js';
import { readLength } from './scale.js';

export const WALL = 1, DOOR = 2, WINDOW = 3;
const STEP = 32;

// Grey picture, ink 1 and paper 0 whatever the exposure, at `k` times the size
export function planInput({ width: W, height: H, data }, k) {
  const w = Math.max(8, Math.round(W * k)), h = Math.max(8, Math.round(H * k)), nw = Math.ceil(w / STEP) * STEP, nh = Math.ceil(h / STEP) * STEP;
  const grey = new Float32Array(W * H);
  for (let i = 0; i < grey.length; i++) { const j = i * 4, a = data[j + 3] / 255; grey[i] = 255 - a * (255 - (0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2])); }
  const out = new Float32Array(nw * nh), sx = W / w, sy = H / h;
  const small = new Float32Array(w * h);
  // average over the covered area when shrinking, blend when enlarging
  const span = (i, s, n) => {
    if (s <= 1) { const c = Math.min(n - 1, Math.max(0, (i + 0.5) * s - 0.5)), a = Math.floor(c), b = Math.min(n - 1, a + 1); return [[a, 1 - (c - a)], [b, c - a]]; }
    const r = [];
    for (let q = Math.floor(i * s); q < Math.min(n, Math.ceil((i + 1) * s)); q++) r.push([q, (Math.min(q + 1, (i + 1) * s) - Math.max(q, i * s)) / s]);
    return r;
  };
  const cols = Array.from({ length: w }, (_, x) => span(x, sx, W)), half = new Float32Array(w * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < w; x++) { let v = 0; for (const [q, f] of cols[x]) v += grey[y * W + q] * f; half[y * w + x] = v; }
  for (let y = 0; y < h; y++) for (const [q, f] of span(y, sy, H)) for (let x = 0; x < w; x++) small[y * w + x] += half[q * w + x] * f;
  const hist = new Uint32Array(256);
  for (const v of small) hist[Math.min(255, Math.max(0, Math.round(v)))]++;
  const at = (p) => { let n = 0; for (let v = 0; v < 256; v++) { n += hist[v]; if (n >= p * small.length) return v; } return 255; };
  const hi = at(0.9), lo = at(0.01), range = Math.max(30, hi - lo);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * nw + x] = Math.min(1.2, Math.max(0, (hi - small[y * w + x]) / range));
  return { data: out, w, h, nw, nh };
}

// Scores of the network [4, nh, nw] -> chance of wall, door and window per pixel
export function planScores(raw, { w, h, nw, nh }) {
  const n = nw * nh, out = [0, 1, 2, 3].map(() => new Float32Array(w * h));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * nw + x, e = [0, 1, 2, 3].map((c) => Math.exp(raw[c * n + i])), t = e[0] + e[1] + e[2] + e[3];
    for (let c = 0; c < 4; c++) out[c][y * w + x] = e[c] / t;
  }
  return { w, h, wall: out[1], door: out[2], window: out[3] };
}

// Connected areas where test(i) holds
export function blobs(w, h, test) {
  const id = new Int32Array(w * h).fill(-1), list = [], stack = [];
  for (let s = 0; s < id.length; s++) {
    if (id[s] >= 0 || !test(s)) continue;
    const b = { n: 0, x0: w, y0: h, x1: 0, y1: 0, sx: 0, sy: 0, cells: [] }, me = list.push(b) - 1;
    id[s] = me; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % w, y = (i - x) / w;
      b.n++; b.sx += x; b.sy += y; b.cells.push(i);
      if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
      for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) for (let k = Math.max(0, x - 1); k <= Math.min(w - 1, x + 1); k++) {
        const q = j * w + k;
        if (id[q] < 0 && test(q)) { id[q] = me; stack.push(q); }
      }
    }
  }
  return { id, list };
}

const rot = (c, s) => ([x, y]) => [x * c + y * s, -x * s + y * c];

// The direction most walls follow, 0..90 degrees, in radians
function mainAngle(rings) {
  const votes = new Float64Array(360);
  const each = (f) => { for (const r of rings) r.forEach((a, i) => { const b = r[(i + 1) % r.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L > 6) f((((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI) % 90 + 90) % 90, L); }); };
  each((d, L) => { for (let k = -4; k <= 4; k++) votes[(Math.round(d * 4) + k + 360) % 360] += L * (5 - Math.abs(k)); });
  const best = votes.indexOf(Math.max(...votes)) / 4;
  let sum = 0, n = 0;
  each((d, L) => { const e = ((d - best + 135) % 90) - 45; if (Math.abs(e) < 2) { sum += e * L * L; n += L * L; } });
  return ((best + (n ? sum / n : 0)) * Math.PI) / 180;
}

function thin(r, tol) {
  const keep = new Uint8Array(r.length), far = (a, b) => {
    const [ax, ay] = r[a], [bx, by] = r[b % r.length], L = Math.hypot(bx - ax, by - ay) || 1e-9;
    let k = -1, d = tol;
    for (let i = a + 1; i < b; i++) { const e = L < 1e-6 ? Math.hypot(r[i][0] - ax, r[i][1] - ay) : Math.abs((r[i][0] - ax) * (by - ay) - (r[i][1] - ay) * (bx - ax)) / L; if (e > d) { d = e; k = i; } }
    if (k > 0) { keep[k] = 1; far(a, k); far(k, b); }
  };
  // start at an extreme point and the one opposite, both real corners
  let s = 0; r.forEach((p, i) => { if (p[0] + 0.37 * p[1] > r[s][0] + 0.37 * r[s][1]) s = i; });
  r = [...r.slice(s), ...r.slice(0, s)];
  let o = 0; r.forEach((p, i) => { if (Math.hypot(p[0] - r[0][0], p[1] - r[0][1]) > Math.hypot(r[o][0] - r[0][0], r[o][1] - r[0][1])) o = i; });
  keep[0] = keep[o] = 1; far(0, o); far(o, r.length);
  return r.filter((_, i) => keep[i]);
}

// Straightens wall outlines: nearly square edges become exactly square, and edges on one line share it.
function straighten(rings, tol) {
  const axis = { 0: [], 1: [] }, sides = [];
  for (const ring of rings) {
    const r = thin(ring, tol);
    if (r.length < 3) continue;
    let edges = r.map((a, i) => {
      const b = r[(i + 1) % r.length], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
      const dir = Math.abs(dy) < Math.max(0.12 * Math.abs(dx), L < 14 ? tol * 1.5 : 0) && Math.abs(dx) > Math.abs(dy) ? 0 : Math.abs(dx) < Math.max(0.12 * Math.abs(dy), L < 14 ? tol * 1.5 : 0) && Math.abs(dy) > Math.abs(dx) ? 1 : 2;
      return { a, b, L, dir, at: dir === 0 ? (a[1] + b[1]) / 2 : (a[0] + b[0]) / 2 };
    });
    // runs along one line join; tiny steps between them go
    for (let again = true; again && edges.length > 3;) {
      again = false;
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i], n = edges[(i + 1) % edges.length], m = edges[(i + 2) % edges.length];
        const join = (p, q) => { const L = p.L + q.L; return { a: p.a, b: q.b, L, dir: p.dir, at: (p.at * p.L + q.at * q.L) / L }; };
        if (e.dir < 2 && e.dir === n.dir) { const j = join(e, n); edges = edges.filter((x) => x !== n); edges[edges.indexOf(e)] = j; again = true; break; }
        if (edges.length > 4 && e.dir < 2 && e.dir === m.dir && n.L < tol * 1.8 && Math.abs(e.at - m.at) < tol * 1.8) { const j = join(e, m); edges = edges.filter((x) => x !== n && x !== m); edges[edges.indexOf(e)] = j; again = true; break; }
      }
    }
    sides.push(edges);
    for (const e of edges) if (e.dir < 2) axis[e.dir].push(e);
  }
  for (const list of Object.values(axis)) {
    list.sort((p, q) => p.at - q.at);
    for (let i = 0; i < list.length;) {
      let j = i, W = 0, S = 0;
      while (j < list.length && list[j].at - list[i].at < tol * 1.2) { W += list[j].L; S += list[j].at * list[j].L; j++; }
      for (let k = i; k < j; k++) list[k].line = S / W;
      i = j;
    }
  }
  const line = (e) => (e.dir === 0 ? [0, 1, e.line] : e.dir === 1 ? [1, 0, e.line] : (() => { const nx = e.b[1] - e.a[1], ny = e.a[0] - e.b[0]; return [nx, ny, nx * e.a[0] + ny * e.a[1]]; })());
  return sides.map((edges) => edges.flatMap((e, i) => {
    const n = edges[(i + 1) % edges.length], [a, b, c] = line(e), [d, f, g] = line(n), det = a * f - b * d;
    if (Math.abs(det) > 0.2 * Math.hypot(a, b) * Math.hypot(d, f)) {
      const p = [(c * f - b * g) / det, (a * g - c * d) / det];
      if (Math.hypot(p[0] - e.b[0], p[1] - e.b[1]) < tol * 5) return [p];
    }
    const on = (q) => (e.dir === 0 ? [q[0], e.line] : e.dir === 1 ? [e.line, q[1]] : q), nn = (q) => (n.dir === 0 ? [q[0], n.line] : n.dir === 1 ? [n.line, q[1]] : q);
    return [on(e.b), nn(n.a)];
  })).filter((r) => r.length > 2);
}

// Doors and windows as rectangles that fill the thickness of their wall.
// Everything in picture pixels of the scores; angle = direction of the walls.
function readOpenings(p, band, angle) {
  const { w, h } = p, found = [];
  const type = (i) => (band[i] < 0.5 ? 0 : p.wall[i] >= p.door[i] && p.wall[i] >= p.window[i] ? 0 : p.door[i] > p.window[i] ? DOOR : WINDOW);
  const inBand = (x, y) => { const i = Math.round(x), j = Math.round(y); return i >= 0 && j >= 0 && i < w && j < h && band[j * w + i] > 0.5; };
  for (const b of blobs(w, h, (i) => type(i) > 0).list) {
    if (b.n < 12) continue;
    // one opening is mostly one kind; a door beside a window is two
    const doors = b.cells.filter((i) => type(i) === DOOR), groups = Math.min(doors.length, b.n - doors.length) > b.n * 0.25 ? [doors, b.cells.filter((i) => type(i) === WINDOW)] : [b.cells];
    for (const cells of groups) {
      const kind = cells.filter((i) => type(i) === DOOR).length * 2 > cells.length ? 'door' : 'window';
      let mx = 0, my = 0; for (const i of cells) { mx += i % w; my += Math.floor(i / w); } mx /= cells.length; my /= cells.length;
      let xx = 0, yy = 0, xy = 0; for (const i of cells) { const x = (i % w) - mx, y = Math.floor(i / w) - my; xx += x * x; yy += y * y; xy += x * y; }
      const own = 0.5 * Math.atan2(2 * xy, xx - yy), long = Math.sqrt(((xx + yy) + Math.hypot(xx - yy, 2 * xy)) / Math.max(1e-9, (xx + yy) - Math.hypot(xx - yy, 2 * xy)));
      const near = Math.round((own - angle) / (Math.PI / 2)) * (Math.PI / 2) + angle;
      // follow the walls unless the opening is clearly at another angle; for short ones ask where the wall goes on
      let a = Math.abs(own - near) < 0.2 || long < 2.2 ? near : own;
      const goesOn = (t) => [1, -1].reduce((n, q) => { for (let d = 2; d < 14; d++) { const r = Math.sqrt(cells.length) / 2 * 0.8 + d; if (inBand(mx + Math.cos(t) * r * q, my + Math.sin(t) * r * q)) n++; } return n; }, 0);
      if (long < 1.5 && goesOn(a + Math.PI / 2) > goesOn(a) + 3) a += Math.PI / 2;
      const c = Math.cos(a), s = Math.sin(a), along = [], rows = new Map();
      for (const i of cells) { const x = (i % w) - mx, y = Math.floor(i / w) - my, u = x * c + y * s; along.push(u); const k = Math.round(-x * s + y * c); rows.set(k, (rows.get(k) ?? 0) + 1); }
      along.sort((x, y) => x - y);
      const cut = Math.floor(cells.length * 0.01), lo = along[cut] - 0.5, hi = along[along.length - 1 - cut] + 0.5;
      const most = Math.max(...rows.values()), used = [...rows].filter(([, n]) => n > most * 0.4).map(([k]) => k), v0 = Math.min(...used) - 0.5, v1 = Math.max(...used) + 0.5;
      const len = hi - lo, t = v1 - v0;
      if (len < 5 || len < t * 0.6) continue;
      const m = (lo + hi) / 2, v = (v0 + v1) / 2;
      // pixel centres sit at +0.5
      found.push({ type: kind, x: mx + 0.5 + c * m - s * v, y: my + 0.5 + s * m + c * v, ux: c, uy: s, width: len, thickness: t, share: cells.length / (len * t) });
    }
  }
  return tidy(found);
}

// Half of the total weight is at or below this value
function middle(list) {
  const q = list.toSorted((a, b) => a[0] - b[0]), all = q.reduce((n, [, w]) => n + w, 0);
  let n = 0;
  for (const [v, w] of q) { n += w; if (n >= all / 2) return v; }
  return 0;
}
// Typical door width; large clear doors count for more than specks
const typical = (list) => middle(list.filter((o) => o.type === 'door' && o.width > o.thickness * 1.1 && o.share > 0.55).map((o) => [o.width, o.width * o.share ** 2]));

// Joins pieces of one opening and drops specks, which then stay wall
function tidy(list) {
  const door = typical(list);
  for (let again = true; again;) {
    again = false;
    for (const a of list) for (const b of list) {
      if (a === b || again || a.type !== b.type || Math.abs(a.ux * b.ux + a.uy * b.uy) < 0.98) continue;
      const dx = b.x - a.x, dy = b.y - a.y, along = Math.abs(dx * a.ux + dy * a.uy), off = Math.abs(dy * a.ux - dx * a.uy), gap = along - (a.width + b.width) / 2;
      // two full-size doors side by side stay two doors
      if (off > Math.max(a.thickness, b.thickness) * 0.5 || gap > Math.max(3, door * 0.2) || (door && Math.min(a.width, b.width) > door * 0.6)) continue;
      const s = Math.sign(dx * a.ux + dy * a.uy) || 1, lo = Math.min(-a.width / 2, s * along - b.width / 2), hi = Math.max(a.width / 2, s * along + b.width / 2), m = (lo + hi) / 2, n = a.width + b.width;
      const main = a.width >= b.width ? a : b;
      list = list.filter((q) => q !== a && q !== b);
      list.push({ ...main, x: a.x + a.ux * m, y: a.y + a.uy * m, ux: a.ux, uy: a.uy, width: hi - lo, share: Math.min(1, (a.share * a.width + b.share * b.width) / n) });
      again = true; break;
    }
  }
  return list.filter((o) => o.share > 0.5 && (!door || o.width > door * (o.type === 'door' ? 0.6 : 0.4)));
}

export function readPlan(p) {
  const { w, h } = p, n = w * h, band = new Float32Array(n);
  for (let i = 0; i < n; i++) band[i] = p.wall[i] + p.door[i] + p.window[i];
  // specks that touch nothing are not walls, but free-standing columns are
  const { id, list } = blobs(w, h, (i) => band[i] > 0.5), big = Math.max(0, ...list.map((b) => b.n));
  const solid = (b) => Math.max(b.x1 - b.x0, b.y1 - b.y0) > 12 || b.n > 60;
  for (let i = 0; i < n; i++) if (id[i] >= 0 && (!solid(list[id[i]]) || list[id[i]].n < big * 0.002)) band[i] = 0;
  const raw = traceField(band, w, h, 0.5).filter((r) => r.length > 2);
  const angle = mainAngle(raw.map((r) => thin(r, 1))), c = Math.cos(angle), s = Math.sin(angle);
  const rings = straighten(raw.map((r) => r.map(rot(c, s))), 1.3).map((r) => r.map(rot(c, -s)));
  return { w, h, angle, rings, openings: readOpenings(p, band, angle), band };
}

// --- scale -----------------------------------------------------------------------
const doorWidth = (plan) => typical(plan.openings);

// "12'-6" x 11'-9"", "3.20 x 4.10 m", "3200 × 4100"
export function readRoomSize(text) {
  const p = text.replace(/[×X*]/g, 'x').split('x');
  if (p.length !== 2) return null;
  const unit = p[1].match(/(mm|cm|m)\s*$/i)?.[1], a = readLength(/\d\s*$/.test(p[0]) && unit ? p[0].trim() + unit : p[0]), b = readLength(p[1]);
  const pairs = a.flatMap((x) => b.filter((y) => x / y < 6 && y / x < 6 && x > 0.6 && y > 0.6 && x < 40 && y < 40).map((y) => [x, y]));
  return pairs[0] ?? null;
}
// "12.5 m²", "12,5 m2", "105 sq ft"
export function readArea(text) {
  const m = text.match(/(\d{1,3}(?:[.,]\d{1,2})?)\s*(m\s?[²2z?]|sqm|sq\.?\s?m|sq\.?\s?ft)/i);
  return m ? +m[1].replace(',', '.') * (/f/i.test(m[2]) ? 0.0929 : 1) : null;
}

// Rooms: areas enclosed by walls and openings
function readRooms(plan) {
  const { w, h, band } = plan, { id, list } = blobs4(w, h, band);
  list.forEach((b) => { b.outside = b.x0 === 0 || b.y0 === 0 || b.x1 === w - 1 || b.y1 === h - 1; });
  return { at: (x, y) => { const i = Math.floor(y) * w + Math.floor(x), b = list[id[i]]; return b && !b.outside ? b : null; }, list };
}
function blobs4(w, h, band) {
  const id = new Int32Array(w * h).fill(-1), list = [], stack = [];
  for (let s = 0; s < id.length; s++) {
    if (id[s] >= 0 || band[s] > 0.5) continue;
    const b = { n: 0, x0: w, y0: h, x1: 0, y1: 0 }, me = list.push(b) - 1;
    id[s] = me; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % w, y = (i - x) / w;
      b.n++; if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
      for (const [q, ok] of [[i - 1, x > 0], [i + 1, x < w - 1], [i - w, y > 0], [i + w, y < h - 1]]) if (ok && id[q] < 0 && band[q] <= 0.5) { id[q] = me; stack.push(q); }
    }
  }
  return { id, list };
}

// Places along the dimension line beside a text where something crosses it
function crossings(ink, t) {
  const { w, h, data } = ink, vert = t.vertical, get = (a, b) => { const x = vert ? b : a, y = vert ? a : b; return x >= 0 && y >= 0 && x < w && y < h && data[y * w + x]; };
  const c = Math.round(vert ? t.y : t.x), o = Math.round(vert ? t.x : t.y), half = (vert ? t.h : t.w) / 2, tall = vert ? t.w : t.h, out = [];
  const lines = [];
  for (let d = Math.round(tall * 0.35); d < tall * 2.4; d++) for (const b of [o + d, o - d]) {
    const run = (q) => { let a = c, gap = 0, end = c; while (gap < 3 && a > 0 && a < (vert ? h : w)) { if (get(a, b) || get(a, b - 1) || get(a, b + 1)) { gap = 0; end = a; } else gap++; a += q; } return end; };
    if (!get(c, b) && !get(c + 1, b) && !get(c - 1, b)) continue;
    const lo = run(-1), hi = run(1);
    if (hi - lo > half * 1.6 && hi - lo > 12 && !lines.some((l) => Math.abs(l.b - b) < 4)) lines.push({ b, lo, hi });
  }
  for (const { b, lo, hi } of lines) {
    const reach = Math.max(3, Math.round(tall * 0.35)), hits = [];
    for (let a = lo - 2; a <= hi + 2; a++) {
      let n = 0;
      for (const q of [1, -1]) { let r = 2; while (r <= reach && (get(a, b + q * r) || get(a - 1, b + q * r) || get(a + 1, b + q * r))) r++; if (r > reach) n++; }
      if (n) hits.push(a);
    }
    const marks = [];
    for (const a of hits) { const m = marks.at(-1); if (m && a - m[1] <= 2) m[1] = a; else marks.push([a, a]); }
    const at = marks.filter(([p, q]) => q - p < tall * 1.6).map(([p, q]) => (p + q) / 2);
    for (const e of [lo, hi]) if (!at.some((m) => Math.abs(m - e) < 5)) at.push(e);
    const left = at.filter((a) => a < c - half * 0.5).sort((p, q) => q - p).slice(0, 3), right = at.filter((a) => a > c + half * 0.5).sort((p, q) => p - q).slice(0, 3);
    for (const l of left) for (const r of right) {
      const middle = Math.abs((l + r) / 2 - c) / (r - l);
      if (middle < 0.12) out.push(r - l);
    }
  }
  return out;
}

// texts: [{ str, x, y, w, h, vertical }] and ink { w, h, data } in the pixels of `ink`; ratio: score pixels per ink pixel.
// Returns metres per ink pixel.
export function scaleFromWriting(plan, texts, ink, ratio) {
  const door = doorWidth(plan) / ratio, prior = door ? 0.86 / door : 0, votes = [], rooms = readRooms(plan);
  const vote = (id, k, kind, L) => { if (k > 0 && (prior ? k / prior > 0.6 && k / prior < 1.7 : k > 0.002 && k < 0.2)) votes.push({ id, k, kind, L }); };
  texts.forEach((t, id) => {
    const size = readRoomSize(t.str), area = size ? null : readArea(t.str), room = (size || area) && rooms.at(t.x * ratio, t.y * ratio);
    if (room) {
      const W = (room.x1 - room.x0 + 1) / ratio, H = (room.y1 - room.y0 + 1) / ratio, full = room.n / ((room.x1 - room.x0 + 1) * (room.y1 - room.y0 + 1));
      if (size && Math.abs(plan.angle % (Math.PI / 2)) < 0.03) for (const [a, b] of [size, size.toReversed()]) { const p = a / W, q = b / H; if (Math.abs(p / q - 1) < 0.04) vote(id, (p + q) / 2, 'rooms', W + H); }
      if (area > 1.5 && full > 0.3) vote(id, Math.sqrt(area / (room.n / ratio / ratio)), 'areas', W + H);
    }
    if (size || area) return;
    for (const m of readLength(t.str)) if (m >= 0.3 && m < 120) for (const L of new Set(crossings(ink, t))) vote(id, m / L, 'dimensions', L);
  });
  let best = null;
  const tolerance = { dimensions: 0.012, rooms: 0.03, areas: 0.05 }, worth = { dimensions: 1, rooms: 1, areas: 0.8 };
  for (const v of votes) {
    const near = votes.filter((q) => Math.abs(q.k / v.k - 1) < Math.max(tolerance[v.kind], tolerance[q.kind]));
    const ids = new Map(); for (const q of near) ids.set(q.id, Math.max(ids.get(q.id) ?? 0, worth[q.kind]));
    const score = [...ids.values()].reduce((a, b) => a + b, 0) - (prior ? Math.abs(Math.log(v.k / prior)) : 0);
    if (!best || score > best.score) best = { score, near, count: ids.size };
  }
  if (best && best.count >= 2) {
    const exact = best.near.filter((q) => q.kind !== 'areas'), use = exact.length ? exact : best.near, W = use.reduce((a, q) => a + q.L, 0);
    const kinds = new Set(use.map((q) => q.kind));
    return { metresPerPx: use.reduce((a, q) => a + q.k * q.L, 0) / W, from: kinds.has('dimensions') ? 'read' : kinds.has('rooms') ? 'rooms' : 'areas', count: best.count };
  }
  const n = plan.openings.filter((o) => o.type === 'door').length;
  return prior ? { metresPerPx: prior, from: 'doors', count: n } : null;
}

// Letters only: long lines and large shapes are taken out so that the text reader is not confused.
export function lettersOnly(ink, maxSize) {
  const { w, h, data } = ink, { id, list } = blobs(w, h, (i) => data[i]);
  return (i) => id[i] >= 0 && Math.max(list[id[i]].x1 - list[id[i]].x0, list[id[i]].y1 - list[id[i]].y0) <= maxSize;
}

const DOOR_PX = 36; // the network reads best when a door is about this wide

// image: { width, height, data }. infer(input) -> scores; ocr(picture { w, h, data: grey bytes }) -> [{ str, x, y, w, h }]
export async function analysePlan(image, infer, ocr, say = () => {}) {
  const long = Math.max(image.width, image.height), look = async (k) => { const input = planInput(image, k), plan = readPlan(planScores(await infer(input), input)); return { k, plan, door: doorWidth(plan) }; };
  say('walls');
  let r = await look(Math.min(900 / long, 2.5));
  if (r.door) {
    const k = Math.min(1900, Math.max(600, (r.k * DOOR_PX / r.door) * long)) / long;
    if (Math.abs(Math.log(k / r.k)) > 0.22) { const q = await look(k); if (q.door) r = q; }
  }
  const { plan } = r;
  let scale = null, texts = [];
  if (ocr && plan.rings.length) {
    say('text');
    const ink = inkOf(image);
    texts = await readTexts(image, ink, ocr).catch((err) => { console.warn('Text on the plan could not be read:', err); return []; });
    scale = scaleFromWriting(plan, texts, ink, r.k);
  } else scale = scaleFromWriting(plan, [], { w: 1, h: 1, data: [0] }, r.k);
  // everything back to pixels of the picture
  const f = 1 / r.k, walls = plan.rings.map((q) => q.map(([x, y]) => [x * f, y * f]));
  const openings = plan.openings.map((o) => ({ ...o, x: o.x * f, y: o.y * f, width: o.width * f, thickness: o.thickness * f }));
  return { walls, openings, scale, texts, zoom: r.k, share: plan.band.reduce((a, v) => a + (v > 0.5), 0) / plan.band.length };
}

function inkOf({ width: w, height: h, data }) {
  const grey = new Uint8Array(w * h), hist = new Float64Array(256);
  for (let i = 0; i < grey.length; i++) { const j = i * 4, a = data[j + 3] / 255; hist[grey[i] = Math.round(255 - a * (255 - Math.min(data[j], data[j + 1], data[j + 2])))]++; }
  // Otsu's threshold
  let all = 0, sum = 0, n = 0, s = 0, best = 0, cut = 128;
  for (let v = 0; v < 256; v++) { all += hist[v]; sum += v * hist[v]; }
  for (let v = 0; v < 255; v++) { n += hist[v]; s += v * hist[v]; if (!n || n === all) continue; const d = s / n - (sum - s) / (all - n), q = n * (all - n) * d * d; if (q > best) { best = q; cut = v; } }
  cut = Math.max(cut, 90);
  return { w, h, grey, data: grey.map((v) => (v <= cut ? 1 : 0)) };
}

async function readTexts(image, ink, ocr) {
  const { w, h, grey } = ink, long = Math.max(w, h), letter = lettersOnly(ink, Math.max(18, long * 0.022));
  // keep letters with a soft edge, drop everything else
  const keep = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (letter(y * w + x)) for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) keep[j * w + i] = 1;
  const clean = grey.map((v, i) => (keep[i] ? v : 255)), k = Math.min(3, Math.max(1, 3000 / long)), out = [];
  for (const turn of [0, 1, 3, 2]) {
    const [W, H] = turn % 2 ? [h, w] : [w, h], nw = Math.round(W * k), nh = Math.round(H * k), px = new Uint8Array(nw * nh);
    const src = turn === 0 ? (x, y) => clean[y * w + x] : turn === 1 ? (x, y) => clean[(h - 1 - x) * w + y] : turn === 2 ? (x, y) => clean[(h - 1 - y) * w + (w - 1 - x)] : (x, y) => clean[x * w + (w - 1 - y)];
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      const u = Math.min(W - 1.001, Math.max(0, (x + 0.5) / k - 0.5)), v = Math.min(H - 1.001, Math.max(0, (y + 0.5) / k - 0.5)), a = u | 0, b = v | 0, fx = u - a, fy = v - b, c = Math.min(W - 1, a + 1), d = Math.min(H - 1, b + 1);
      px[y * nw + x] = (src(a, b) * (1 - fx) + src(c, b) * fx) * (1 - fy) + (src(a, d) * (1 - fx) + src(c, d) * fx) * fy;
    }
    for (const t of await ocr({ w: nw, h: nh, data: px })) {
      const x = t.x / k, y = t.y / k, [X, Y] = turn === 0 ? [x, y] : turn === 1 ? [y, h - x] : turn === 2 ? [w - x, h - y] : [w - y, x];
      out.push({ str: t.str, x: X, y: Y, w: (turn % 2 ? t.h : t.w) / k, h: (turn % 2 ? t.w : t.h) / k, vertical: turn % 2 === 1 });
    }
  }
  return out;
}
