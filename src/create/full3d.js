// Geometry side of "Full 3D": what goes into the reconstruction model and what is made of its answer.
// No browser APIs here, so it can be tested in Node. The networks run in photo.worker.js.
//
// Model axes: x towards the camera, y right, z up, inside a cube of ±RADIUS.
export const RADIUS = 0.87;
export const SIZE = 512; // input side of both networks
const LEVEL = Math.log(25); // density at the surface

// Averages picture areas, so small details do not flicker. Each output pixel (i, j) covers a
// sx × sy box at (x0 + i·sx, y0 + j·sy). Colours are weighted by alpha; result is r, g, b, a in 0..1.
export function resample({ width: w, height: h, data }, alpha, x0, y0, sx, sy, n) {
  const out = new Float32Array(n * n * 4);
  const steps = (s) => Math.max(1, Math.min(8, Math.ceil(s)));
  const kx = steps(sx), ky = steps(sy), part = 1 / (kx * ky);
  const read = (x, y, weight, o) => {
    if (x < 0 || y < 0 || x >= w || y >= h || !weight) return;
    const i = y * w + x, a = (alpha ? alpha[i] : data[i * 4 + 3] / 255) * weight;
    for (let c = 0; c < 3; c++) out[o + c] += (data[i * 4 + c] / 255) * a;
    out[o + 3] += a;
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) for (let v = 0; v < ky; v++) for (let u = 0; u < kx; u++) {
    const x = x0 + (i + (u + 0.5) / kx) * sx - 0.5, y = y0 + (j + (v + 0.5) / ky) * sy - 0.5;
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, o = (j * n + i) * 4;
    read(xi, yi, (1 - fx) * (1 - fy) * part, o); read(xi + 1, yi, fx * (1 - fy) * part, o);
    read(xi, yi + 1, (1 - fx) * fy * part, o); read(xi + 1, yi + 1, fx * fy * part, o);
  }
  return out;
}

// The object centred on mid grey, filling 85% of a square: how the network was trained
export function frameObject(image, alpha) {
  const { width: w, height: h } = image;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (alpha[y * w + x] > 0.5) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 - x0 < 8 || y1 - y0 < 8) throw new Error('No object was found in the picture. Crop closer to it and try again.');
  const side = Math.max(x1 - x0 + 1, y1 - y0 + 1) / 0.85;
  const frame = { x: (x0 + x1 + 1 - side) / 2, y: (y0 + y1 + 1 - side) / 2, side };
  const px = resample(image, alpha, frame.x, frame.y, side / SIZE, side / SIZE, SIZE);
  const input = new Float32Array(3 * SIZE * SIZE), mask = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < mask.length; i++) {
    const a = (mask[i] = px[i * 4 + 3]);
    for (let c = 0; c < 3; c++) input[c * mask.length + i] = px[i * 4 + c] + (1 - a) * 0.5;
  }
  return { input, mask, frame };
}

// The 120 numbers the triplane holds for each point (3 planes × 40 channels)
export function planeFeatures(planes, points, count, channels = 40, res = 64) {
  const out = new Float32Array(count * channels * 3), layer = res * res;
  const AXES = [[0, 1], [0, 2], [1, 2]];
  for (let p = 0; p < count; p++) for (let k = 0; k < 3; k++) {
    const x = ((points[p * 3 + AXES[k][0]] / RADIUS + 1) * res - 1) / 2, y = ((points[p * 3 + AXES[k][1]] / RADIUS + 1) * res - 1) / 2;
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, o = (p * 3 + k) * channels;
    for (let c = 0; c < 4; c++) {
      const X = xi + (c & 1), Y = yi + (c >> 1);
      if (X < 0 || Y < 0 || X >= res || Y >= res) continue;
      const w = (c & 1 ? fx : 1 - fx) * (c >> 1 ? fy : 1 - fy);
      for (let q = 0, i = (k * channels) * layer + Y * res + X; q < channels; q++, i += layer) out[o + q] += planes[i] * w;
    }
  }
  return out;
}

// Samples the density coarsely everywhere, then finely near the surface only.
// decode(points, count) -> { density, color }
export async function sampleField(decode, coarse = 96, onProgress = () => {}) {
  const N = coarse * 2 + 1, C = coarse + 1, step = (2 * RADIUS) / (N - 1), BATCH = 65536;
  const field = new Float32Array(N * N * N).fill(-20);
  const run = async (nodes, from, to) => {
    for (let s = 0; s < nodes.length; s += BATCH) {
      const list = nodes.subarray(s, s + BATCH), pts = new Float32Array(list.length * 3);
      list.forEach((i, k) => { pts[k * 3] = ((i % N) * step) - RADIUS; pts[k * 3 + 1] = (((i / N | 0) % N) * step) - RADIUS; pts[k * 3 + 2] = ((i / (N * N) | 0) * step) - RADIUS; });
      const { density } = await decode(pts, list.length);
      // the logarithm is close to linear across the surface, which avoids terraces
      list.forEach((i, k) => { field[i] = Math.log(Math.max(density[k], 1e-8)) - LEVEL; });
      onProgress(from + (to - from) * Math.min(1, (s + BATCH) / nodes.length));
    }
  };
  const id = (x, y, z) => (z * N + y) * N + x;
  const first = new Uint32Array(C ** 3);
  for (let z = 0, k = 0; z < C; z++) for (let y = 0; y < C; y++) for (let x = 0; x < C; x++) first[k++] = id(x * 2, y * 2, z * 2);
  await run(first, 0, 0.5);

  const near = new Uint8Array(coarse ** 3), cell = (x, y, z) => (z * coarse + y) * coarse + x;
  for (let z = 0; z < coarse; z++) for (let y = 0; y < coarse; y++) for (let x = 0; x < coarse; x++) {
    let up = 0;
    for (let c = 0; c < 8; c++) if (field[id((x + (c & 1)) * 2, (y + ((c >> 1) & 1)) * 2, (z + (c >> 2)) * 2)] > 0) up++;
    if (up === 0 || up === 8) continue;
    for (let dz = -1; dz < 2; dz++) for (let dy = -1; dy < 2; dy++) for (let dx = -1; dx < 2; dx++) {
      const X = x + dx, Y = y + dy, Z = z + dz;
      if (X >= 0 && Y >= 0 && Z >= 0 && X < coarse && Y < coarse && Z < coarse) near[cell(X, Y, Z)] = 1;
    }
  }
  const want = new Uint8Array(field.length);
  for (let z = 0; z < coarse; z++) for (let y = 0; y < coarse; y++) for (let x = 0; x < coarse; x++) {
    const on = near[cell(x, y, z)], v = field[id(x * 2, y * 2, z * 2)];
    for (let c = 1; c < 27; c++) {
      const dx = c % 3, dy = (c / 3 | 0) % 3, dz = c / 9 | 0;
      if (dx !== 1 && dy !== 1 && dz !== 1) continue; // a coarse node
      const i = id(x * 2 + dx, y * 2 + dy, z * 2 + dz);
      if (on) want[i] = 1; else if (!want[i] && dx < 2 && dy < 2 && dz < 2) field[i] = v; // away from the surface only the sign matters
    }
  }
  const fine = [];
  for (let i = 0; i < want.length; i++) if (want[i]) fine.push(i);
  await run(Uint32Array.from(fine), 0.5, 1);
  // an empty shell keeps the surface closed when the object touches the edge of the cube
  for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) for (const e of [0, N - 1]) for (const i of [id(e, a, b), id(a, e, b), id(a, b, e)]) field[i] = Math.min(field[i], -0.5);
  return { field, N, step };
}

// Naive surface nets: one vertex per crossed cell, one quad per crossed edge. Always closed.
export function surfaceNets({ field, N, step }, offset = -RADIUS) {
  const positions = [], index = [], vert = new Int32Array(N * N * N).fill(-1), S = [1, N, N * N];
  for (let z = 0; z < N - 1; z++) for (let y = 0; y < N - 1; y++) for (let x = 0; x < N - 1; x++) {
    const i = z * S[2] + y * N + x;
    let up = 0;
    for (let c = 0; c < 8; c++) if (field[i + (c & 1) + (c & 2 ? N : 0) + (c & 4 ? S[2] : 0)] > 0) up++;
    if (up === 0 || up === 8) continue;
    const sum = [0, 0, 0];
    let n = 0;
    for (let c = 0; c < 8; c++) for (let a = 0; a < 3; a++) {
      if (c & (1 << a)) continue;
      const p = [c & 1, (c >> 1) & 1, c >> 2], j = i + p[0] + p[1] * N + p[2] * S[2], u = field[j], v = field[j + S[a]];
      if (u > 0 === v > 0) continue;
      p[a] = u / (u - v);
      for (let k = 0; k < 3; k++) sum[k] += p[k];
      n++;
    }
    vert[i] = positions.length / 3;
    positions.push(offset + (x + sum[0] / n) * step, offset + (y + sum[1] / n) * step, offset + (z + sum[2] / n) * step);
  }
  for (let z = 1; z < N - 1; z++) for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
    const i = z * S[2] + y * N + x, inside = field[i] > 0;
    for (let a = 0; a < 3; a++) {
      if (field[i + S[a]] > 0 === inside) continue;
      const b = S[(a + 1) % 3], c = S[(a + 2) % 3], q = [vert[i - b - c], vert[i - c], vert[i], vert[i - b]];
      if (inside) index.push(q[0], q[1], q[2], q[0], q[2], q[3]); else index.push(q[0], q[2], q[1], q[0], q[3], q[2]);
    }
  }
  return { positions: Float32Array.from(positions), index: Uint32Array.from(index) };
}

// Removes floating specks smaller than `keep` of the largest piece
export function dropSpecks({ positions, index }, keep = 0.01) {
  const n = positions.length / 3, parent = Int32Array.from({ length: n }, (_, i) => i);
  const root = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (let t = 0; t < index.length; t += 3) { parent[root(index[t])] = root(index[t + 1]); parent[root(index[t + 1])] = root(index[t + 2]); }
  const count = new Uint32Array(n);
  for (let t = 0; t < index.length; t += 3) count[root(index[t])]++;
  const min = count.reduce((a, b) => Math.max(a, b), 0) * keep, map = new Int32Array(n).fill(-1), P = [], I = [];
  for (const i of index) {
    if (count[root(i)] < min) continue;
    if (map[i] < 0) { map[i] = P.length / 3; P.push(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]); }
    I.push(map[i]);
  }
  return { positions: Float32Array.from(P), index: Uint32Array.from(I) };
}

// Evens out ripples without shrinking thin parts (Taubin smoothing)
export function smooth({ positions, index }, rounds = 6) {
  const n = positions.length / 3, sum = new Float32Array(n * 3), count = new Uint16Array(n);
  for (let r = 0; r < rounds * 2; r++) {
    const k = r % 2 ? -0.53 : 0.5;
    sum.fill(0); count.fill(0);
    for (let t = 0; t < index.length; t++) { // every edge is met once in each direction
      const a = index[t], b = index[t % 3 === 2 ? t - 2 : t + 1];
      for (let c = 0; c < 3; c++) sum[a * 3 + c] += positions[b * 3 + c];
      count[a]++;
    }
    for (let i = 0; i < n; i++) if (count[i]) for (let c = 0; c < 3; c++) positions[i * 3 + c] += k * (sum[i * 3 + c] / count[i] - positions[i * 3 + c]);
  }
  return { positions, index };
}

// The network invents small bright highlights on parts it cannot see; keep them near the colour around them
export function calmHighlights({ index }, colors, rounds = 24, limit = 0.08) {
  const wide = colors.slice(), sum = new Float32Array(colors.length), count = new Uint16Array(colors.length / 3);
  for (let r = 0; r < rounds; r++) {
    sum.fill(0); count.fill(0);
    for (let t = 0; t < index.length; t++) {
      const a = index[t], b = index[t % 3 === 2 ? t - 2 : t + 1];
      for (let c = 0; c < 3; c++) sum[a * 3 + c] += wide[b * 3 + c];
      count[a]++;
    }
    for (let i = 0; i < colors.length; i++) if (count[i / 3 | 0]) wide[i] = sum[i] / count[i / 3 | 0];
  }
  for (let i = 0; i < colors.length; i++) colors[i] = Math.min(colors[i], wide[i] + limit);
  return colors;
}

// The network does not say how its camera stood, so find the view in which the model covers the
// photo's outline best. Returns each vertex's place in the framed photo (0..1) and distance to the
// camera, and turns the model to y up, z to the viewer, with the width : height seen in the photo.
export function fitToPhoto({ positions, index }, mask, res = SIZE) {
  const n = positions.length / 3, G = 128, f = res / G, target = new Uint8Array(G * G);
  let tx0 = G, tx1 = 0, ty0 = G, ty1 = 0;
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) if (mask[((y + 0.5) * f | 0) * res + ((x + 0.5) * f | 0)] > 0.5) {
    target[y * G + x] = 1; tx0 = Math.min(tx0, x); tx1 = Math.max(tx1, x + 1); ty0 = Math.min(ty0, y); ty1 = Math.max(ty1, y + 1);
  }
  const area = target.reduce((a, b) => a + b, 0), hit = new Uint8Array(G * G), P = new Float32Array(n * 2);
  const flat = (D) => {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const z = D - positions[i * 3], u = (P[i * 2] = positions[i * 3 + 1] / z), v = (P[i * 2 + 1] = -positions[i * 3 + 2] / z);
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const kx = (tx1 - tx0) / (u1 - u0), ky = (ty1 - ty0) / (v1 - v0);
    return [kx, ky, tx0 - u0 * kx, ty0 - v0 * ky];
  };
  const score = ([kx, ky, ox, oy]) => {
    hit.fill(0);
    let both = 0, all = 0;
    const dot = (x, y) => {
      if (!(x >= 0 && y >= 0 && x < G && y < G)) return;
      const i = (y | 0) * G + (x | 0);
      if (!hit[i]) { hit[i] = 1; all++; both += target[i]; }
    };
    for (let t = 0; t < index.length; t += 3) {
      const [a, b, c] = [index[t] * 2, index[t + 1] * 2, index[t + 2] * 2];
      dot(P[a] * kx + ox, P[a + 1] * ky + oy);
      dot(((P[a] + P[b] + P[c]) / 3) * kx + ox, ((P[a + 1] + P[b + 1] + P[c + 1]) / 3) * ky + oy);
    }
    return both / (area + all - both);
  };
  let best = { iou: -1 };
  for (const D of [1.3, 1.6, 1.9, 2.4, 3.2, 6]) {
    let q = flat(D), iou = score(q);
    for (let step = 0.03; step > 0.004; step /= 2) for (let k = 0; k < 4; k++) for (const s of [-step, step]) {
      const t = [...q];
      if (k < 2) { const c = k ? (ty0 + ty1) / 2 : (tx0 + tx1) / 2; t[k] *= 1 + s; t[k + 2] = c - (c - q[k + 2]) * (1 + s); } else t[k] += s * G;
      const v = score(t);
      if (v > iou) { iou = v; q = t; }
    }
    if (iou > best.iou) best = { iou, D, q };
  }
  const { D, q: [kx, ky, ox, oy], iou } = best;
  flat(D);
  const place = new Float32Array(n * 3), out = new Float32Array(n * 3);
  const aspect = Math.min(1.15, Math.max(0.87, kx / ky));
  for (let i = 0; i < n; i++) {
    const [x, y, z] = positions.subarray(i * 3, i * 3 + 3);
    place.set([(P[i * 2] * kx + ox) / G, (P[i * 2 + 1] * ky + oy) / G, D - x], i * 3);
    out.set([y * aspect, z, x], i * 3);
  }
  return { positions: out, index, place, distance: D, iou };
}

// Paints the texture: the photo itself where the camera saw the surface, the network's colours elsewhere.
// `model`: { positions, index, place, colors, distance }, `uv` + `uvIndex`: the unwrapped corners in the same order.
export function bakeTexture(model, uv, uvIndex, image, alpha, frame, size = 2048) {
  const { positions, index, place, colors, distance } = model, n = positions.length / 3, { width: w, height: h, data } = image;
  // how directly each vertex faces the camera
  const normal = new Float32Array(n * 3), facing = new Float32Array(n);
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t] * 3, index[t + 1] * 3, index[t + 2] * 3], p = positions;
    const e = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], f = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const m = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    for (const i of [a, b, c]) for (let k = 0; k < 3; k++) normal[i + k] += m[k];
  }
  for (let i = 0; i < n; i++) {
    const [x, y, z] = positions.subarray(i * 3, i * 3 + 3), [a, b, c] = normal.subarray(i * 3, i * 3 + 3), d = distance - z;
    facing[i] = (c * d - a * x - b * y) / (Math.hypot(a, b, c) * Math.hypot(x, y, d) || 1);
  }
  const triangle = (ax, ay, bx, by, cx, cy, W, each) => {
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(det) < 1e-9) return;
    for (let y = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)); y <= Math.min(W - 1, Math.max(ay, by, cy) - 0.5); y++)
      for (let x = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)); x <= Math.min(W - 1, Math.max(ax, bx, cx) - 0.5); x++) {
        const px = x + 0.5 - ax, py = y + 0.5 - ay, v = (px * (cy - ay) - (cx - ax) * py) / det, q = ((bx - ax) * py - px * (by - ay)) / det;
        if (v >= -1e-6 && q >= -1e-6 && v + q <= 1 + 1e-6) each(y * W + x, 1 - v - q, v, q);
      }
  };
  // what is nearest to the camera, so the photo is not painted onto hidden parts behind
  const Z = 512, depth = new Float32Array(Z * Z).fill(Infinity);
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t] * 3, index[t + 1] * 3, index[t + 2] * 3], p = place;
    triangle(p[a] * Z, p[a + 1] * Z, p[b] * Z, p[b + 1] * Z, p[c] * Z, p[c + 1] * Z, Z, (i, u, v, q) => { depth[i] = Math.min(depth[i], p[a + 2] * u + p[b + 2] * v + p[c + 2] * q); });
  }
  const ramp = (v, lo, hi) => { const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo))); return t * t * (3 - 2 * t); };
  const rim = Math.max(1, Math.round(frame.side * 0.006)); // stay clear of background colour at the outline
  const solid = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : alpha[y * w + x]);
  const seen = [0, 0, 0, 0];
  const look = (u, v, z, face) => {
    let k = ramp(face, 0.12, 0.45);
    if (!k) { seen[3] = 0; return; }
    const zx = Math.min(Z - 1, Math.max(0, u * Z | 0)), zy = Math.min(Z - 1, Math.max(0, v * Z | 0));
    if (depth[zy * Z + zx] < Infinity) k *= 1 - ramp(z - depth[zy * Z + zx], 0.015, 0.04);
    const x = Math.min(w - 1.001, Math.max(0, frame.x + u * frame.side - 0.5)), y = Math.min(h - 1.001, Math.max(0, frame.y + v * frame.side - 0.5));
    const xi = x | 0, yi = y | 0, fx = x - xi, fy = y - yi, i = (yi * w + xi) * 4;
    k *= ramp(Math.min(solid(xi, yi), solid(xi - rim, yi), solid(xi + rim, yi), solid(xi, yi - rim), solid(xi, yi + rim)), 0.6, 0.98);
    for (let c = 0; c < 3; c++) seen[c] = (data[i + c] * (1 - fx) + data[i + 4 + c] * fx) * (1 - fy) + (data[i + w * 4 + c] * (1 - fx) + data[i + w * 4 + 4 + c] * fx) * fy;
    seen[3] = k;
  };
  // bring the network's colours to the photo's exposure
  const sum = [0, 0, 0], own = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    look(place[i * 3], place[i * 3 + 1], place[i * 3 + 2], facing[i]);
    if (seen[3] > 0.5) for (let c = 0; c < 3; c++) { sum[c] += seen[c]; own[c] += colors[i * 3 + c] * 255; }
  }
  const gain = sum.map((v, c) => (own[c] ? Math.min(1.6, Math.max(0.7, v / own[c])) : 1));

  const out = new Uint8ClampedArray(size * size * 4);
  const paint = (t, i, u, v, q) => {
    const a = index[t], b = index[t + 1], c = index[t + 2], mix = (arr, k, stride = 3) => arr[a * stride + k] * u + arr[b * stride + k] * v + arr[c * stride + k] * q;
    look(mix(place, 0), mix(place, 1), mix(place, 2), mix(facing, 0, 1));
    for (let k = 0; k < 3; k++) { const guess = Math.min(255, mix(colors, k) * 255 * gain[k]); out[i * 4 + k] = guess + (seen[3] ? (seen[k] - guess) * seen[3] : 0); }
    out[i * 4 + 3] = 255;
  };
  const at = (t) => uvIndex[t] * 2;
  for (let t = 0; t < index.length; t += 3) {
    const d = at(t), e = at(t + 1), f = at(t + 2);
    triangle(uv[d] * size, (1 - uv[d + 1]) * size, uv[e] * size, (1 - uv[e + 1]) * size, uv[f] * size, (1 - uv[f + 1]) * size, size, (i, u, v, q) => paint(t, i, u, v, q));
  }
  // pieces too small to cover the middle of a pixel still need their colour
  const pixel = (d) => Math.min(size - 1, (1 - uv[d + 1]) * size | 0) * size + Math.min(size - 1, uv[d] * size | 0);
  for (let t = 0; t < index.length; t += 3) for (let k = 0; k < 3; k++) { const i = pixel(at(t + k)); if (!out[i * 4 + 3]) paint(t, i, +(k === 0), +(k === 1), +(k === 2)); }
  // grow the painted areas a little, so no gaps show along the seams
  let edge = [];
  for (let i = 0; i < size * size; i++) if (out[i * 4 + 3]) { const x = i % size; if ((x && !out[i * 4 - 1]) || (x < size - 1 && !out[i * 4 + 7]) || (i >= size && !out[(i - size) * 4 + 3]) || (i < size * (size - 1) && !out[(i + size) * 4 + 3])) edge.push(i); }
  for (let pass = 0; pass < 8; pass++) {
    const next = [];
    for (const i of edge) {
      const x = i % size;
      for (const j of [x ? i - 1 : -1, x < size - 1 ? i + 1 : -1, i - size, i + size]) if (j >= 0 && j < size * size && !out[j * 4 + 3]) { out.copyWithin(j * 4, i * 4, i * 4 + 4); next.push(j); }
    }
    edge = next;
  }
  for (let i = 3; i < out.length; i += 4) if (!out[i]) out.set([128, 128, 128, 255], i - 3);
  return out;
}
