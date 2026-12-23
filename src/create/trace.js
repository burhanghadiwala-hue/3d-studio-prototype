// Raster image -> outlines. No DOM: works on { width, height, data } (RGBA), so it is testable in Node.

// Smooth closed outlines of the area where field > iso (marching squares with interpolation).
// Rings are [[x, y], ...] in pixel coordinates.
export function traceField(field, w, h, iso, tolerance = 0.35, minArea = 4) {
  // one pixel of "outside" all round guarantees closed rings
  const W = w + 2, H = h + 2;
  const at = (x, y) => (x < 1 || y < 1 || x > w || y > h ? iso - 1 : field[(y - 1) * w + x - 1]);
  // every crossed grid edge starts exactly one segment; next[edge] is the edge it leads to
  const next = new Int32Array(W * H * 2).fill(-1);
  const starts = [];
  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const c = (at(x, y) > iso ? 1 : 0) | (at(x + 1, y) > iso ? 2 : 0) | (at(x + 1, y + 1) > iso ? 4 : 0) | (at(x, y + 1) > iso ? 8 : 0);
      if (c === 0 || c === 15) continue;
      const T = (y * W + x) * 2, B = ((y + 1) * W + x) * 2, L = (y * W + x) * 2 + 1, R = (y * W + x + 1) * 2 + 1;
      const seg = (a, b) => { next[a] = b; starts.push(a); };
      switch (c) {
        case 1: seg(L, T); break;
        case 2: seg(T, R); break;
        case 3: seg(L, R); break;
        case 4: seg(R, B); break;
        case 5: seg(L, T); seg(R, B); break;
        case 6: seg(T, B); break;
        case 7: seg(L, B); break;
        case 8: seg(B, L); break;
        case 9: seg(B, T); break;
        case 10: seg(T, R); seg(B, L); break;
        case 11: seg(B, R); break;
        case 12: seg(R, L); break;
        case 13: seg(R, T); break;
        case 14: seg(T, L); break;
      }
    }
  }
  const point = (e) => {
    const vertical = e & 1, i = e >> 1, x = i % W, y = (i / W) | 0;
    const a = at(x, y), b = vertical ? at(x, y + 1) : at(x + 1, y);
    const t = Math.min(1, Math.max(0, (iso - a) / (b - a)));
    // sample centres sit at +0.5; the padding shifts by one
    return vertical ? [x - 0.5, y - 0.5 + t] : [x - 0.5 + t, y - 0.5];
  };
  const rings = [];
  for (const s of starts) {
    if (next[s] < 0) continue;
    const ring = [];
    let e = s;
    while (next[e] >= 0) { ring.push(point(e)); const n = next[e]; next[e] = -1; e = n; }
    if (ring.length < 4) continue;
    const simple = simplifyRing(ring, tolerance);
    if (simple.length >= 3 && Math.abs(ringArea(simple)) >= minArea) rings.push(simple);
  }
  return rings;
}

export function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return a / 2;
}

// Douglas-Peucker on a closed ring
export function simplifyRing(r, tol) {
  const n = r.length;
  if (n < 5 || tol <= 0) return r;
  let far = 0, best = -1;
  for (let i = 1; i < n; i++) {
    const d = (r[i][0] - r[0][0]) ** 2 + (r[i][1] - r[0][1]) ** 2;
    if (d > best) { best = d; far = i; }
  }
  const keep = new Uint8Array(n + 1);
  keep[0] = keep[far] = keep[n] = 1;
  const P = (i) => r[i % n];
  const stack = [[0, far], [far, n]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = P(a), [bx, by] = P(b), dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    let m = -1, md = tol * tol;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = P(i);
      const t = len ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
      const d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
      if (d > md) { md = d; m = i; }
    }
    if (m > 0) { keep[m] = 1; stack.push([a, m], [m, b]); }
  }
  return r.filter((_, i) => keep[i]);
}

export function otsu(values, bins = 256, max = 1) {
  const hist = new Float64Array(bins);
  for (const v of values) hist[Math.min(bins - 1, Math.max(0, Math.floor((v / max) * bins)))]++;
  let sum = 0;
  for (let i = 0; i < bins; i++) sum += i * hist[i];
  let wB = 0, sB = 0, best = -1, lo = 0, hi = 0;
  for (let i = 0; i < bins; i++) {
    wB += hist[i]; sB += i * hist[i];
    const wF = values.length - wB;
    if (!wB || !wF) continue;
    const v = wB * wF * (sB / wB - (sum - sB) / wF) ** 2;
    if (v > best * (1 + 1e-9)) { best = v; lo = hi = i; } else if (v >= best * (1 - 1e-9)) hi = i;
  }
  return (((lo + hi) / 2 + 1) / bins) * max; // middle of the empty valley between the two peaks
}

export function luminance({ width, height, data }) {
  const out = new Float32Array(width * height);
  for (let i = 0; i < out.length; i++) {
    const a = data[i * 4 + 3] / 255;
    out[i] = ((0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255) * a + (1 - a);
  }
  return out;
}

// "Ink" amount for drawings, 0 = paper, 1 = black. Evens out shadows on photographed paper.
export function inkField(img) {
  const { width: w, height: h } = img;
  const lum = luminance(img);
  let mean = 0;
  for (const v of lum) mean += v;
  mean /= lum.length;
  if (mean < 0.4) return { field: lum, inverted: true }; // light lines on a dark background
  const N = 12, paper = new Float32Array(N * N);
  for (let by = 0; by < N; by++) for (let bx = 0; bx < N; bx++) {
    const v = [];
    const x0 = Math.floor((bx * w) / N), x1 = Math.floor(((bx + 1) * w) / N), y0 = Math.floor((by * h) / N), y1 = Math.floor(((by + 1) * h) / N);
    const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 2000)));
    for (let y = y0; y < y1; y += step) for (let x = x0; x < x1; x += step) v.push(lum[y * w + x]);
    v.sort((a, b) => a - b);
    paper[by * N + bx] = v[Math.floor(v.length * 0.9)] ?? 1;
  }
  const top = Math.max(...paper);
  for (let i = 0; i < paper.length; i++) paper[i] = Math.max(paper[i], top * 0.55);
  const field = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const gy = Math.min(N - 1, Math.max(0, ((y + 0.5) / h) * N - 0.5)), iy = Math.min(N - 2, gy | 0), fy = gy - iy;
    for (let x = 0; x < w; x++) {
      const gx = Math.min(N - 1, Math.max(0, ((x + 0.5) / w) * N - 0.5)), ix = Math.min(N - 2, gx | 0), fx = gx - ix, k = iy * N + ix;
      const p = (paper[k] * (1 - fx) + paper[k + 1] * fx) * (1 - fy) + (paper[k + N] * (1 - fx) + paper[k + N + 1] * fx) * fy;
      field[y * w + x] = 1 - Math.min(1, lum[y * w + x] / p);
    }
  }
  return { field, inverted: false };
}

export function boxBlur(src, w, h, r, passes = 2) {
  let a = Float32Array.from(src), b = new Float32Array(a.length);
  const line = (from, to, o, step, n) => {
    let s = 0;
    for (let i = -r; i <= r; i++) s += from[o + Math.min(n - 1, Math.max(0, i)) * step];
    for (let i = 0; i < n; i++) {
      to[o + i * step] = s / (2 * r + 1);
      s += from[o + Math.min(n - 1, i + r + 1) * step] - from[o + Math.max(0, i - r) * step];
    }
  };
  for (let p = 0; p < passes && r > 0; p++) {
    for (let y = 0; y < h; y++) line(a, b, y * w, 1, w);
    for (let x = 0; x < w; x++) line(b, a, x, w, h);
  }
  return a;
}

const toLinear = (() => { const t = new Float32Array(256); for (let i = 0; i < 256; i++) { const c = i / 255; t[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; } return t; })();
function toLab(data) {
  const n = data.length / 4, out = new Float32Array(n * 3);
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  for (let i = 0; i < n; i++) {
    const r = toLinear[data[i * 4]], g = toLinear[data[i * 4 + 1]], b = toLinear[data[i * 4 + 2]];
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
    out[i * 3] = 116 * y - 16; out[i * 3 + 1] = 500 * (x - y); out[i * 3 + 2] = 200 * (y - z);
  }
  return out;
}

// How far each pixel is from the background: colour distance to the picture's border colours,
// or plain opacity when the image already has a transparent background.
export function backgroundDistance({ width: w, height: h, data }) {
  const n = w * h, dist = new Float32Array(n);
  let clear = 0;
  for (let i = 0; i < n; i++) if (data[i * 4 + 3] < 128) clear++;
  if (clear > n * 0.02) {
    for (let i = 0; i < n; i++) dist[i] = (data[i * 4 + 3] / 255) * 100;
    return { dist, auto: 50, alpha: true };
  }
  const lab = toLab(data);
  const border = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) border.push(y * w, y * w + w - 1);
  // a few border colour clusters handle gradients and a floor/wall split
  let centres = [0.1, 0.4, 0.65, 0.9].map((q) => {
    const s = border.toSorted((a, b) => lab[a * 3] - lab[b * 3])[Math.floor(q * (border.length - 1))];
    return [lab[s * 3], lab[s * 3 + 1], lab[s * 3 + 2]];
  });
  const d2 = (i, c) => (lab[i * 3] - c[0]) ** 2 + (lab[i * 3 + 1] - c[1]) ** 2 + (lab[i * 3 + 2] - c[2]) ** 2;
  let counts;
  for (let it = 0; it < 8; it++) {
    const acc = centres.map(() => [0, 0, 0, 0]);
    for (const i of border) {
      let b = 0;
      for (let k = 1; k < centres.length; k++) if (d2(i, centres[k]) < d2(i, centres[b])) b = k;
      for (let c = 0; c < 3; c++) acc[b][c] += lab[i * 3 + c];
      acc[b][3]++;
    }
    counts = acc.map((a) => a[3]);
    centres = acc.map((a, k) => (a[3] ? [a[0] / a[3], a[1] / a[3], a[2] / a[3]] : centres[k]));
  }
  // small clusters are the object touching the frame, not background
  const bg = centres.filter((_, k) => counts[k] > border.length * 0.12);
  for (let i = 0; i < n; i++) dist[i] = Math.min(100, Math.sqrt(Math.min(...bg.map((c) => d2(i, c)))));
  return { dist, auto: Math.min(45, Math.max(8, otsu(dist, 200, 100) * 0.6)), alpha: false };
}

// Object silhouette as a soft 0..1 mask. Background is what connects to the picture's edge,
// so background-coloured spots inside the object stay solid unless keepHoles is on.
export function silhouetteField({ dist }, w, h, threshold, keepHoles) {
  const n = w * h, mask = new Float32Array(n);
  if (keepHoles) {
    for (let i = 0; i < n; i++) mask[i] = dist[i] > threshold ? 1 : 0;
  } else {
    mask.fill(1);
    const stack = [];
    const push = (i) => { if (mask[i] && dist[i] <= threshold) { mask[i] = 0; stack.push(i); } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (stack.length) {
      const i = stack.pop(), x = i % w;
      if (x > 0) push(i - 1);
      if (x < w - 1) push(i + 1);
      if (i >= w) push(i - w);
      if (i < n - w) push(i + w);
    }
  }
  return boxBlur(mask, w, h, Math.max(1, Math.round(Math.max(w, h) / 500)));
}
