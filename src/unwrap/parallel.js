// Helpers for parallel unwrapping: split a mesh into spatial parts that can be unwrapped
// on separate workers, then join the results into one mesh whose UV islands are repacked
// into a single atlas. Pure functions, no DOM or worker code, so Node tests can use them.

import { surfaceArea } from './xatlas-core.js';

/**
 * Split triangles into `k` parts of roughly equal triangle count by recursive bisection
 * along the longest axis of the triangle centroids.
 * @returns [{ tris: Uint32Array (global triangle ids), index, positions, normals, verts: Uint32Array (global vertex ids) }]
 */
export function splitParts(index, positions, normals, k) {
  const n = index.length / 3;
  const cent = new Float32Array(n * 3);
  for (let t = 0; t < n; t++) {
    for (let c = 0; c < 3; c++) {
      cent[t * 3 + c] = (positions[index[t * 3] * 3 + c] + positions[index[t * 3 + 1] * 3 + c] + positions[index[t * 3 + 2] * 3 + c]) / 3;
    }
  }
  const all = new Uint32Array(n);
  for (let t = 0; t < n; t++) all[t] = t;
  const groups = [];
  const recurse = (tris, parts) => {
    if (parts <= 1 || tris.length < 2) { groups.push(tris); return; }
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let j = 0; j < tris.length; j++) {
      for (let c = 0; c < 3; c++) {
        const v = cent[tris[j] * 3 + c];
        if (v < min[c]) min[c] = v;
        if (v > max[c]) max[c] = v;
      }
    }
    const ax = [0, 1, 2].reduce((a, b) => (max[b] - min[b] > max[a] - min[a] ? b : a), 0);
    tris.sort((a, b) => cent[a * 3 + ax] - cent[b * 3 + ax]);
    const left = Math.floor(parts / 2);
    const cut = Math.round((tris.length * left) / parts);
    recurse(tris.subarray(0, cut), left);
    recurse(tris.subarray(cut), parts - left);
  };
  recurse(all, k);

  const vCount = positions.length / 3;
  const local = new Int32Array(vCount).fill(-1);
  return groups.map((tris) => {
    const verts = [];
    const pIndex = new Uint32Array(tris.length * 3);
    for (let j = 0; j < tris.length; j++) {
      for (let c = 0; c < 3; c++) {
        const v = index[tris[j] * 3 + c];
        if (local[v] < 0) { local[v] = verts.length; verts.push(v); }
        pIndex[j * 3 + c] = local[v];
      }
    }
    const m = verts.length;
    const pPos = new Float32Array(m * 3);
    const pNor = normals ? new Float32Array(m * 3) : null;
    for (let i = 0; i < m; i++) {
      const v = verts[i];
      pPos[i * 3] = positions[v * 3]; pPos[i * 3 + 1] = positions[v * 3 + 1]; pPos[i * 3 + 2] = positions[v * 3 + 2];
      if (pNor) { pNor[i * 3] = normals[v * 3]; pNor[i * 3 + 1] = normals[v * 3 + 1]; pNor[i * 3 + 2] = normals[v * 3 + 2]; }
      local[v] = -1;
    }
    return { tris: Uint32Array.from(tris), verts: Uint32Array.from(verts), index: pIndex, positions: pPos, normals: pNor };
  });
}

/**
 * Join per-part unwrap results into one mesh in the ORIGINAL triangle order.
 * Each result = { index, xref, uv } from runAtlas for that part.
 * Returns { index, xref (global vertex ids), uv, positions, normals } ready for a final
 * pack-only pass (useInputMeshUvs) that places all islands in one atlas.
 */
export function joinParts(parts, results, positions, normals, triCount) {
  let total = 0;
  for (const r of results) total += r.xref.length;
  const xref = new Uint32Array(total);
  const uv = new Float32Array(total * 2);
  const index = new Uint32Array(triCount * 3);
  let vo = 0;
  parts.forEach((part, p) => {
    const r = results[p];
    for (let i = 0; i < r.xref.length; i++) xref[vo + i] = part.verts[r.xref[i]];
    uv.set(r.uv, vo * 2);
    for (let j = 0; j < part.tris.length; j++) {
      const t = part.tris[j];
      index[t * 3] = r.index[j * 3] + vo;
      index[t * 3 + 1] = r.index[j * 3 + 1] + vo;
      index[t * 3 + 2] = r.index[j * 3 + 2] + vo;
    }
    vo += r.xref.length;
  });
  const pos = new Float32Array(total * 3);
  const nor = normals ? new Float32Array(total * 3) : null;
  for (let i = 0; i < total; i++) {
    const o = xref[i] * 3;
    pos[i * 3] = positions[o]; pos[i * 3 + 1] = positions[o + 1]; pos[i * 3 + 2] = positions[o + 2];
    if (nor) { nor[i * 3] = normals[o]; nor[i * 3 + 1] = normals[o + 1]; nor[i * 3 + 2] = normals[o + 2]; }
  }
  return { index, xref, uv, positions: pos, normals: nor };
}

/** Absolute chart-area cap for the whole model, so every part uses the same chart size. */
export function chartAreaCap(index, positions, trisPerChart) {
  const total = index.length / 3;
  if (!trisPerChart || total <= trisPerChart * 2) return 0;
  return surfaceArea(index, positions) * (trisPerChart / total);
}
