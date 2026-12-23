// Works out the real size of a plan from what is written and drawn on it.

const STANDARD = [10, 20, 25, 48, 50, 75, 96, 100, 125, 150, 192, 200, 250, 300, 400, 500, 1000];
const DOOR = [0.6, 1.1]; // metres, a normal door leaf

// Lengths a dimension text can mean, in metres, most likely first
export function readLength(text) {
  const t = text.trim().replace(/[’′]/g, "'").replace(/[”″]/g, '"').replace(/\u00a0/g, ' ');
  let m = t.match(/^(\d+)\s*'\s*-?\s*(?:(\d+(?:\.\d+)?)?(?:\s+|-)?(?:(\d+)\/(\d+))?\s*")?$/);
  if (m) return [(+m[1] + ((+m[2] || 0) + (m[4] > 0 ? m[3] / m[4] : 0)) / 12) * 0.3048];
  m = t.match(/^(\d{1,3}(?:[ ,.]\d{3})+|\d+)(?:([.,])(\d{1,3}))?\s*(mm|cm|m)?\.?$/i);
  if (!m) return [];
  const unit = m[4]?.toLowerCase(), grouped = /[ ,.]/.test(m[1]);
  const whole = m[1].replace(/[ ,.]/g, '');
  const v = +(m[3] ? `${whole}.${m[3]}` : whole);
  if (!(v > 0)) return [];
  if (unit) return [v * { mm: 0.001, cm: 0.01, m: 1 }[unit]];
  if (grouped) return [v * 0.001]; // 3,450 mm and 3.450 m are the same length
  if (m[3]) return v < 200 ? [v] : [v * 0.001, v * 0.01];
  return v >= 100 ? [v * 0.001, v * 0.01] : v >= 20 ? [v * 0.01] : [];
}

// "1:50", "Scale 1 : 100", '1/4" = 1'-0"'
export function readScaleNote(text) {
  const m = text.match(/\b1\s*:\s*(\d{1,4})\b(?!\s*:)/);
  if (m && +m[1] >= 10 && +m[1] <= 1000) return +m[1];
  const f = text.match(/(\d+)\s*\/\s*(\d+)\s*["”″]\s*=\s*1\s*['’′]/);
  return f ? (12 * f[2]) / f[1] : null;
}

// texts: [{ str, x, y (centre), angle, width, height }], lines: [{ pts }], same coordinates.
// Every dimension line votes for a scale; the scale most of them agree on wins.
export function scaleFromDimensions(texts, lines, paper) {
  const segs = [];
  for (const { pts } of lines) for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], L = Math.hypot(bx - ax, by - ay);
    if (L > 4) segs.push({ x: (ax + bx) / 2, y: (ay + by) / 2, ux: (bx - ax) / L, uy: (by - ay) / L, L });
  }
  const votes = [];
  texts.forEach((t, id) => {
    const lengths = readLength(t.str);
    if (!lengths.length) return;
    const c = Math.cos(t.angle), s = Math.sin(t.angle), found = new Set();
    for (const g of segs) {
      if (Math.abs(g.ux * c + g.uy * s) < 0.999) continue;
      const dx = g.x - t.x, dy = g.y - t.y;
      if (Math.abs(-dx * s + dy * c) > t.height * 2.2 || Math.abs(dx * c + dy * s) > Math.max(t.height * 0.6, g.L * 0.06)) continue;
      if (g.L < t.width * 0.6) continue;
      for (const [rank, m] of lengths.entries()) {
        const k = m / g.L, key = k.toFixed(9);
        if (paper && (k / paper < 4 || k / paper > 3000)) continue;
        if (!found.has(key)) { found.add(key); votes.push({ id, k, rank, L: g.L }); }
      }
    }
  });
  let best = null;
  for (const v of votes) {
    const near = votes.filter((w) => Math.abs(w.k / v.k - 1) < 0.006);
    const count = new Set(near.map((w) => w.id)).size;
    const n = paper ? v.k / paper : 0, standard = STANDARD.some((q) => Math.abs(n / q - 1) < 0.01);
    const score = count + (standard ? 0.6 : 0) - v.rank * 0.3;
    if (!best || score > best.score) best = { score, count, standard, near };
  }
  if (!best || (best.count < 2 && !best.standard)) return null;
  // long dimensions are the most precise, so they count for more
  const W = best.near.reduce((a, w) => a + w.L, 0);
  const k = best.near.reduce((a, w) => a + w.k * w.L, 0) / W;
  return { k, count: best.count, spread: Math.max(...best.near.map((w) => Math.abs(w.k / k - 1))) };
}

// Radius when the path is a quarter circle, which is how door swings are drawn; otherwise 0
export function quarterArc({ pts, closed }) {
  if (closed || pts.length < 5) return 0;
  const a = pts[0], b = pts[pts.length >> 1], c = pts.at(-1);
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return 0;
  const q = ([x, y]) => x * x + y * y;
  const x = (q(a) * (b[1] - c[1]) + q(b) * (c[1] - a[1]) + q(c) * (a[1] - b[1])) / d, y = (q(a) * (c[0] - b[0]) + q(b) * (a[0] - c[0]) + q(c) * (b[0] - a[0])) / d;
  const r = Math.hypot(a[0] - x, a[1] - y), chord = Math.hypot(a[0] - c[0], a[1] - c[1]);
  const sweep = 2 * Math.asin(Math.min(1, chord / 2 / r)) * (180 / Math.PI);
  return sweep > 78 && sweep < 97 && pts.every((p) => Math.abs(Math.hypot(p[0] - x, p[1] - y) / r - 1) < 0.02) ? r : 0;
}

const median = (v) => v.toSorted((a, b) => a - b)[v.length >> 1];

// Picks the candidate scale at which most door swings have a normal door width
export function scaleFromDoors(paths, candidates) {
  const radii = paths.map(quarterArc).filter(Boolean);
  if (radii.length < 2) return null;
  const fits = (k) => radii.filter((r) => r * k >= DOOR[0] && r * k <= DOOR[1]).length;
  const best = candidates.map((k) => ({ k, n: fits(k), off: Math.abs(Math.log((median(radii) * k) / 0.86)) })).sort((a, b) => b.n - a.n || a.off - b.off)[0];
  return best.n >= Math.max(2, radii.length * 0.5) ? { k: best.k, count: best.n } : null;
}

export function planScale({ texts, lines, paper }) {
  const dims = scaleFromDimensions(texts, lines, paper);
  if (dims) return { metresPerPx: dims.k, from: 'dimensions', count: dims.count, spread: dims.spread };
  const notes = [...new Set(texts.map((t) => readScaleNote(t.str)).filter(Boolean))];
  if (notes.length === 1) return { metresPerPx: paper * notes[0], from: 'note', note: notes[0] };
  const doors = scaleFromDoors(lines, STANDARD.map((n) => n * paper));
  if (doors) return { metresPerPx: doors.k, from: 'doors', count: doors.count };
  return { metresPerPx: paper * 100, from: 'guess' };
}

// Checks the drawing unit of a CAD file against what is written on its dimensions.
// dimensions: [{ text, length in drawing units }]. Returns { k, count, wrong } or null.
export function unitFromDimensions(dimensions, candidates) {
  const list = dimensions.map((d) => ({ ...d, lengths: readLength(d.text ?? '') })).filter((d) => d.lengths.length);
  if (!list.length) return null;
  const close = (d, k) => d.lengths.findIndex((m) => Math.abs((d.length * k) / m - 1) < 0.015 || Math.abs(d.length * k - m) < 0.0051);
  let best = null;
  candidates.forEach((k, order) => {
    const ranks = list.map((d) => close(d, k)), count = ranks.filter((r) => r >= 0).length;
    const score = count - ranks.filter((r) => r > 0).length * 0.3 - order * 0.01;
    if (count && (!best || score > best.score)) best = { k, count, score, wrong: list.filter((_, i) => ranks[i] < 0) };
  });
  return best && best.count >= Math.max(1, list.length * 0.4) ? { k: best.k, count: best.count, wrong: best.wrong } : null;
}
