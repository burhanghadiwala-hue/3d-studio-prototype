// Geometry helpers: demo models, merging imported scenes into one editable mesh,
// and connectivity used by selection (elements and UV islands).
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// Merge a list of { geometry, matrix, slot } parts into one indexed geometry plus
// a per-triangle Material ID array. UVs are kept only if every part has them.
export function mergeParts(parts) {
  let vCount = 0, tCount = 0;
  const keepUV = parts.every((p) => p.geometry.attributes.uv);
  const prepared = parts.map((p) => {
    let g = p.geometry.clone();
    for (const name of Object.keys(g.attributes)) {
      if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    }
    for (const name of Object.keys(g.morphAttributes)) delete g.morphAttributes[name];
    if (!keepUV && g.attributes.uv) g.deleteAttribute('uv');
    const triN = (g.index ? g.index.count : g.attributes.position.count) / 3;
    // Material ID per triangle, recorded before welding (welding keeps triangle order)
    const triSlot = new Uint16Array(triN).fill(p.slot ?? 0);
    if (p.slotOfGroup && g.groups.length) {
      for (const grp of g.groups) {
        const s = p.slotOfGroup(grp.materialIndex ?? 0);
        const end = Math.min(grp.start + grp.count, triN * 3);
        for (let k = grp.start; k < end; k += 3) triSlot[k / 3] = s;
      }
    }
    // weld identical vertices so connected surfaces share vertices
    // (needed for selection, UV islands and a fast unwrap)
    const w = mergeVertices(g);
    g.dispose();
    g = w;
    g.clearGroups();
    if (p.matrix) g.applyMatrix4(p.matrix);
    if (!g.attributes.normal) g.computeVertexNormals();
    vCount += g.attributes.position.count;
    tCount += triN;
    return { g, triSlot };
  });

  const pos = new Float32Array(vCount * 3);
  const nor = new Float32Array(vCount * 3);
  const uv = keepUV ? new Float32Array(vCount * 2) : null;
  const index = new Uint32Array(tCount * 3);
  const faceSlot = new Uint16Array(tCount);

  let vo = 0, to = 0;
  for (const { g, triSlot } of prepared) {
    const P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv;
    for (let i = 0; i < P.count; i++) {
      pos[(vo + i) * 3] = P.getX(i); pos[(vo + i) * 3 + 1] = P.getY(i); pos[(vo + i) * 3 + 2] = P.getZ(i);
      nor[(vo + i) * 3] = N.getX(i); nor[(vo + i) * 3 + 1] = N.getY(i); nor[(vo + i) * 3 + 2] = N.getZ(i);
      if (uv) { uv[(vo + i) * 2] = U.getX(i); uv[(vo + i) * 2 + 1] = U.getY(i); }
    }
    const I = g.index;
    const triN = I.count / 3;
    for (let t = 0; t < triN; t++) {
      index[(to + t) * 3] = I.getX(t * 3) + vo;
      index[(to + t) * 3 + 1] = I.getX(t * 3 + 1) + vo;
      index[(to + t) * 3 + 2] = I.getX(t * 3 + 2) + vo;
    }
    faceSlot.set(triSlot, to);
    vo += P.count; to += triN;
    g.dispose();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  if (uv) geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  return { geometry: geo, faceSlot };
}

// Centre the model on the ground and scale it to roughly 2 units tall.
// Returns the scale used, so exports can go back to real size.
export function normalizeGeometry(geo) {
  geo.computeBoundingBox();
  const box = geo.boundingBox;
  const size = new THREE.Vector3(); box.getSize(size);
  const s = 2 / Math.max(size.x, size.y, size.z, 1e-6);
  const c = new THREE.Vector3(); box.getCenter(c);
  geo.translate(-c.x, -box.min.y, -c.z);
  geo.scale(s, s, s);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return s;
}

// --- demo models -------------------------------------------------------------
// detail: 1 ≈ 12k triangles, 3 ≈ 98k
export function makeChair(detail = 1) {
  const d = Math.max(1, Math.round(detail));
  const parts = [];
  const m = (x, y, z, rx = 0) => new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, 0, 0)), new THREE.Vector3(1, 1, 1));

  // slot 0 Cushion, slot 1 Frame, slot 2 Legs
  parts.push({ geometry: new RoundedBoxGeometry(0.92, 0.12, 0.88, 6 * d, 0.05), matrix: m(0, 0.58, 0.02), slot: 0 });
  parts.push({ geometry: new RoundedBoxGeometry(0.86, 0.5, 0.1, 6 * d, 0.045), matrix: m(0, 1.02, -0.4, -0.12), slot: 0 });
  parts.push({ geometry: new THREE.BoxGeometry(1, 0.06, 0.96, 24 * d, 2, 24 * d), matrix: m(0, 0.49, 0), slot: 1 });
  parts.push({ geometry: new THREE.BoxGeometry(0.96, 0.62, 0.05, 24 * d, 16 * d, 2), matrix: m(0, 0.98, -0.47, -0.12), slot: 1 });
  for (const [x, z] of [[-0.42, -0.4], [0.42, -0.4], [-0.42, 0.4], [0.42, 0.4]]) {
    parts.push({ geometry: new THREE.CylinderGeometry(0.035, 0.025, 0.46, 32 * d, 12 * d), matrix: m(x, 0.23, z), slot: 2 });
  }
  const { geometry, faceSlot } = mergeParts(parts);
  geometry.deleteAttribute('uv');
  return { geometry, faceSlot, slots: [
    { name: 'Cushion', materialId: 'fabric-teal' },
    { name: 'Frame', materialId: 'oak' },
    { name: 'Legs', materialId: 'brushed-steel' },
  ] };
}

export function makeStressModel(targetTris) {
  // torus knot: triangles = 2 * tubular * radial
  const radial = targetTris >= 800000 ? 200 : 100;
  const tubular = Math.round(targetTris / (2 * radial));
  const g = new THREE.TorusKnotGeometry(0.7, 0.22, tubular, radial);
  g.deleteAttribute('uv');
  const { geometry, faceSlot } = mergeParts([{ geometry: g, slot: 0 }]);
  g.dispose();
  return { geometry, faceSlot, slots: [{ name: 'Body', materialId: 'plastic-red' }] };
}

// --- connectivity --------------------------------------------------------------
// vertex -> triangles adjacency in CSR form. `vertexKey` maps a vertex to its group id
// (welded position for "elements", raw index for UV islands).
function buildAdjacency(index, vertexCount, vertexKey) {
  const triCount = index.length / 3;
  const counts = new Uint32Array(vertexCount + 1);
  for (let i = 0; i < index.length; i++) counts[vertexKey[index[i]] + 1]++;
  for (let i = 1; i <= vertexCount; i++) counts[i] += counts[i - 1];
  const offsets = counts.slice();
  const tris = new Uint32Array(index.length);
  const fill = counts.slice(0, vertexCount);
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) tris[fill[vertexKey[index[t * 3 + k]]]++] = t;
  }
  return { offsets, tris, vertexKey };
}

export function weldKeys(position) {
  const n = position.count;
  const keys = new Uint32Array(n);
  const map = new Map();
  const a = position.array;
  const q = 1e5;
  let next = 0;
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(a[i * 3] * q)},${Math.round(a[i * 3 + 1] * q)},${Math.round(a[i * 3 + 2] * q)}`;
    let id = map.get(k);
    if (id === undefined) { id = next++; map.set(k, id); }
    keys[i] = id;
  }
  return { keys, count: next };
}

export class Connectivity {
  constructor(geometry) {
    this.geometry = geometry;
    this._element = null;
    this._island = null;
  }
  get element() {
    if (!this._element) {
      const { keys, count } = weldKeys(this.geometry.attributes.position);
      this._element = buildAdjacency(this.geometry.index.array, count, keys);
    }
    return this._element;
  }
  get island() {
    if (!this._island) {
      const n = this.geometry.attributes.position.count;
      const keys = new Uint32Array(n);
      for (let i = 0; i < n; i++) keys[i] = i;
      this._island = buildAdjacency(this.geometry.index.array, n, keys);
    }
    return this._island;
  }
  // Flood fill from a triangle over shared vertices.
  flood(startTri, adj, out) {
    const index = this.geometry.index.array;
    const stack = [startTri];
    out[startTri] = 1;
    let added = 1;
    while (stack.length) {
      const t = stack.pop();
      for (let k = 0; k < 3; k++) {
        const v = adj.vertexKey[index[t * 3 + k]];
        for (let j = adj.offsets[v]; j < adj.offsets[v + 1]; j++) {
          const n = adj.tris[j];
          if (!out[n]) { out[n] = 1; added++; stack.push(n); }
        }
      }
    }
    return added;
  }
  grow(sel) {
    const adj = this.element;
    const index = this.geometry.index.array;
    const add = [];
    for (let t = 0; t < sel.length; t++) {
      if (!sel[t]) continue;
      for (let k = 0; k < 3; k++) {
        const v = adj.vertexKey[index[t * 3 + k]];
        for (let j = adj.offsets[v]; j < adj.offsets[v + 1]; j++) if (!sel[adj.tris[j]]) add.push(adj.tris[j]);
      }
    }
    for (const t of add) sel[t] = 1;
  }
}
