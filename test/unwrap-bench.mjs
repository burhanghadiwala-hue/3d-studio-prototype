// Node benchmark/validation for the 32-bit xatlas build.
// Usage: npm run bench -- [triangles]   (default 200000)
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import createXAtlasModule from '../public/xatlas32/xatlas.mjs';
import { runAtlas } from '../src/unwrap/xatlas-core.js';
import { splitParts, joinParts, chartAreaCap } from '../src/unwrap/parallel.js';
import { Worker } from 'node:worker_threads';

const tris = +(process.argv[2] || 200000);
const radial = tris >= 800000 ? 200 : 100;
let g = new THREE.TorusKnotGeometry(0.7, 0.22, Math.round(tris / (2 * radial)), radial);
g.deleteAttribute('uv');
g = mergeVertices(g);
const index = new Uint32Array(g.index.array), positions = g.attributes.position.array, normals = g.attributes.normal.array;
console.log('triangles', index.length / 3, 'vertices', positions.length / 3);

import { readFileSync } from 'node:fs';
const wasmModule = await WebAssembly.compile(readFileSync(new URL('../public/xatlas32/xatlas.wasm', import.meta.url)));
const M = await createXAtlasModule({
  onAtlasProgress: () => {},
  instantiateWasm: (imports, done) => { WebAssembly.instantiate(wasmModule, imports).then((i) => done(i, wasmModule)); return {}; },
});
// Options (environment variables):
//   PRESET=1000      chart cap in triangles (0 = no cap)
//   PARTS=4          unwrap this many parts in parallel, then repack into one atlas (1 = single pass)
const trisPerChart = +(process.env.PRESET ?? 1000);
const PARTS = +(process.env.PARTS ?? 1);
const maxChartArea = chartAreaCap(index, positions, trisPerChart);
const packOptions = JSON.parse(process.env.PACK || '{}');
const chartExtra = JSON.parse(process.env.CHARTX || '{}');

const t0 = performance.now();
let outIndex, outXref, outUV, partTimes = [], packMs = 0;
if (PARTS <= 1) {
  const r = runAtlas(M, [{ index, positions, normals }], { maxChartArea, ...chartExtra }, packOptions).meshes[0];
  outIndex = r.index; outXref = r.xref; outUV = r.uv;
} else {
  const parts = splitParts(index, positions, normals, PARTS);
  const workers = parts.map(() => new Worker(new URL('./bench-worker.mjs', import.meta.url), { workerData: { wasmModule } }));
  const results = await Promise.all(parts.map((part, i) => new Promise((resolve) => {
    workers[i].once('message', ({ res, ms }) => { partTimes.push(Math.round(ms)); resolve(res.meshes[0]); });
    workers[i].postMessage({ meshes: [{ index: part.index, positions: part.positions, normals: part.normals }], chartOptions: { maxChartArea, ...chartExtra } });
  })));
  workers.forEach((w) => w.terminate());
  const joined = joinParts(parts, results, positions, normals, index.length / 3);
  const tp = performance.now();
  const r = runAtlas(M, [{ index: joined.index, positions: joined.positions, normals: joined.normals, uvs: joined.uv }], { useInputMeshUvs: true }, packOptions).meshes[0];
  packMs = performance.now() - tp;
  outIndex = r.index; outUV = r.uv;
  outXref = new Uint32Array(r.xref.length);
  for (let i = 0; i < r.xref.length; i++) outXref[i] = joined.xref[r.xref[i]];
}
const ms = performance.now() - t0;
const r = { index: outIndex, xref: outXref, uv: outUV };
let bad = 0, outside = 0;
for (let t = 0; t < index.length / 3; t++) for (let k = 0; k < 3; k++) if (r.xref[r.index[t * 3 + k]] !== index[t * 3 + k]) bad++;
for (const v of r.uv) if (v < -1e-4 || v > 1.0001) outside++;
console.log(`preset ${trisPerChart} · parts ${PARTS} · unwrap ${(ms / 1000).toFixed(1)} s${PARTS > 1 ? ` (parts ${partTimes.map((x) => (x / 1000).toFixed(1)).join('/')} s, final pack ${(packMs / 1000).toFixed(1)} s)` : ''} · out verts ${r.xref.length} · index match ${r.index.length === index.length} · mismatched corners ${bad} · UVs outside 0..1 ${outside}`);
// islands = connected components over output vertex ids
{
  const parent = new Int32Array(r.xref.length).map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
  for (let t = 0; t < r.index.length; t += 3) { const a = find(r.index[t]); parent[find(r.index[t + 1])] = a; parent[find(r.index[t + 2])] = a; }
  const roots = new Set(); for (let t = 0; t < r.index.length; t += 3) roots.add(find(r.index[t]));
  // how compact are islands? sum of island UV areas vs sum of island bounding-box areas
  const box = new Map(), area = new Map();
  for (let t = 0; t < r.index.length; t += 3) {
    const root = find(r.index[t]);
    let b = box.get(root); if (!b) { b = [Infinity, Infinity, -Infinity, -Infinity]; box.set(root, b); area.set(root, 0); }
    for (let k = 0; k < 3; k++) { const u = r.uv[r.index[t + k] * 2], v = r.uv[r.index[t + k] * 2 + 1]; b[0] = Math.min(b[0], u); b[1] = Math.min(b[1], v); b[2] = Math.max(b[2], u); b[3] = Math.max(b[3], v); }
    const p = r.index[t] * 2, q = r.index[t + 1] * 2, w = r.index[t + 2] * 2;
    area.set(root, area.get(root) + Math.abs((r.uv[q] - r.uv[p]) * (r.uv[w + 1] - r.uv[p + 1]) - (r.uv[w] - r.uv[p]) * (r.uv[q + 1] - r.uv[p + 1])) / 2);
  }
  let boxSum = 0, areaSum = 0;
  for (const [k, b] of box) { boxSum += (b[2] - b[0]) * (b[3] - b[1]); areaSum += area.get(k); }
  console.log(`islands ${roots.size} · islands fill ${(100 * areaSum / boxSum).toFixed(0)}% of their bounding boxes · bounding boxes cover ${(100 * boxSum).toFixed(0)}% of the atlas`);
}

// Shape stretch: for each triangle, the ratio of the largest to smallest scaling between
// its 3D shape and its UV shape (1 = perfect, a square stays a square). "bad" = ratio > 2.
{
  const P = positions, U = r.uv, I = r.index, X = r.xref;
  let bad = 0, sum = 0, n = 0, uvArea = 0;
  for (let t = 0; t < I.length / 3; t++) {
    const i = X[I[t * 3]] * 3, j = X[I[t * 3 + 1]] * 3, k = X[I[t * 3 + 2]] * 3;
    const e1 = [P[j] - P[i], P[j + 1] - P[i + 1], P[j + 2] - P[i + 2]];
    const e2 = [P[k] - P[i], P[k + 1] - P[i + 1], P[k + 2] - P[i + 2]];
    const l1 = Math.hypot(...e1);
    if (l1 < 1e-12) continue;
    const ex = e1.map((v) => v / l1);
    const x2 = e2[0] * ex[0] + e2[1] * ex[1] + e2[2] * ex[2];
    const y2 = Math.hypot(e2[0] - x2 * ex[0], e2[1] - x2 * ex[1], e2[2] - x2 * ex[2]);
    if (y2 < 1e-12) continue;
    const p = I[t * 3] * 2, q = I[t * 3 + 1] * 2, w = I[t * 3 + 2] * 2;
    const du1 = U[q] - U[p], dv1 = U[q + 1] - U[p + 1], du2 = U[w] - U[p], dv2 = U[w + 1] - U[p + 1];
    uvArea += Math.abs(du1 * dv2 - du2 * dv1) / 2;
    // Jacobian from local 3D frame (x, y) to UV: columns = d(uv)/dx, d(uv)/dy
    const a = du1 / l1, c = dv1 / l1;
    const b = (du2 - a * x2) / y2, d = (dv2 - c * x2) / y2;
    const E = a * a + c * c, F = a * b + c * d, G = b * b + d * d;
    const root = Math.sqrt(Math.max(0, (E - G) * (E - G) + 4 * F * F));
    const s1 = Math.sqrt((E + G + root) / 2), s2 = Math.sqrt(Math.max(0, (E + G - root) / 2));
    if (s1 === 0) continue;
    const ratio = s2 > 0 ? s1 / s2 : Infinity;
    if (ratio > 2) bad++;
    sum += Math.min(ratio, 10); n++;
  }
  console.log(`shape stretch: mean ${(sum / n).toFixed(2)} · ${(100 * bad / n).toFixed(2)}% of triangles >2x · UV space used ${(100 * uvArea).toFixed(1)}%`);
}
