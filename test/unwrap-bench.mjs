// Node benchmark/validation for the 32-bit xatlas build.
// Usage: npm run bench -- [triangles]   (default 200000)
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import createXAtlasModule from '../public/xatlas32/xatlas.mjs';
import { runAtlas } from '../src/unwrap/xatlas-core.js';

const tris = +(process.argv[2] || 200000);
const radial = tris >= 800000 ? 200 : 100;
let g = new THREE.TorusKnotGeometry(0.7, 0.22, Math.round(tris / (2 * radial)), radial);
g.deleteAttribute('uv');
g = mergeVertices(g);
const index = new Uint32Array(g.index.array), positions = g.attributes.position.array, normals = g.attributes.normal.array;
console.log('triangles', index.length / 3, 'vertices', positions.length / 3);

const M = await createXAtlasModule({ onAtlasProgress: () => {} });
const t0 = performance.now();
// CHART='{"trisPerChart":1000}' style JSON overrides the chart options
const opts = JSON.parse(process.env.CHART || '{"trisPerChart":1000}');
const res = runAtlas(M, [{ index, positions, normals }], opts);
const ms = performance.now() - t0;
const r = res.meshes[0];
// validate: same triangle count, every output triangle maps back to the input triangle, UVs in 0..1
let bad = 0, outside = 0;
for (let t = 0; t < index.length / 3; t++) for (let k = 0; k < 3; k++) if (r.xref[r.index[t * 3 + k]] !== index[t * 3 + k]) bad++;
for (const v of r.uv) if (v < -1e-4 || v > 1.0001) outside++;
console.log(`unwrap ${(ms / 1000).toFixed(1)} s · out verts ${r.xref.length} · index count match ${r.index.length === index.length} · mismatched corners ${bad} · UVs outside 0..1 ${outside}`);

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
