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
