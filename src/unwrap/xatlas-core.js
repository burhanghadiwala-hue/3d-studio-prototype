// Thin wrapper around our own xatlas WebAssembly build (native/build.sh).
// Indices are 32-bit end to end, so meshes of any size are supported.
// Used by the Web Worker (unwrap.worker.js) and by Node tests.

const DEFAULT_CHART = {
  maxChartArea: 0, maxBoundaryLength: 0, normalDeviationWeight: 2, roundnessWeight: 0.01,
  straightnessWeight: 6, normalSeamWeight: 4, textureSeamWeight: 0.5, maxCost: 2,
  maxIterations: 1, useInputMeshUvs: false, fixWinding: false,
};
const DEFAULT_PACK = {
  maxChartSize: 0, padding: 2, texelsPerUnit: 0, resolution: 2048, bilinear: true,
  blockAlign: false, bruteForce: false, createImage: false, rotateChartsToAxis: true, rotateCharts: true,
};

/**
 * @param M - the instantiated wasm module
 * @param meshes - [{ index: Uint32Array, positions: Float32Array, normals?: Float32Array, uvs?: Float32Array }]
 * @returns { width, height, meshes: [{ index: Uint32Array, xref: Uint32Array, uv: Float32Array }] }
 */
export function runAtlas(M, meshes, chartOptions = {}, packOptions = {}) {
  const { chartAreaFraction, trisPerChart, ...rest } = chartOptions;
  const chart = { ...DEFAULT_CHART, ...rest };
  // Big charts make xatlas's chart growing very slow on smooth, dense meshes (time grows
  // roughly with chart size). Capping each chart's area keeps the time close to linear.
  // `trisPerChart` caps a chart at about that many triangles' worth of surface area.
  let fraction = chartAreaFraction;
  if (!fraction && trisPerChart) {
    const total = meshes.reduce((n, m) => n + m.index.length / 3, 0);
    if (total > trisPerChart * 2) fraction = trisPerChart / total;
  }
  if (fraction && !chart.maxChartArea) {
    let area = 0;
    for (const m of meshes) area += surfaceArea(m.index, m.positions);
    chart.maxChartArea = area * fraction;
  }
  const pack = { ...DEFAULT_PACK, ...packOptions };
  M.createAtlas();
  try {
    for (const m of meshes) {
      const vCount = m.positions.length / 3;
      const useUV = !!(m.uvs && chart.useInputMeshUvs);
      const d = M.createMesh(vCount, m.index.length, !!m.normals, useUV);
      // read the heap views after every allocation: memory growth replaces them
      M.HEAPU32.set(m.index, d.indexOffset >>> 2);
      M.HEAPF32.set(m.positions, d.positionOffset >>> 2);
      if (m.normals) M.HEAPF32.set(m.normals, d.normalOffset >>> 2);
      if (useUV) M.HEAPF32.set(m.uvs, d.uvOffset >>> 2);
      const err = M.addMesh();
      if (err !== 0) throw new Error(`xatlas could not add the mesh (error ${err}): ${ADD_MESH_ERRORS[err] ?? 'unknown'}`);
    }
    M.generateAtlas(chart, pack);
    const out = [];
    for (let i = 0; i < meshes.length; i++) {
      const r = M.getMeshData(i);
      out.push({
        index: M.HEAPU32.slice(r.indexOffset >>> 2, (r.indexOffset >>> 2) + r.newIndexCount),
        xref: M.HEAPU32.slice(r.originalIndexOffset >>> 2, (r.originalIndexOffset >>> 2) + r.newVertexCount),
        uv: M.HEAPF32.slice(r.uvOffset >>> 2, (r.uvOffset >>> 2) + r.newVertexCount * 2),
      });
      M.destroyMeshData(r);
    }
    return { meshes: out };
  } finally {
    M.destroyAtlas();
  }
}

const ADD_MESH_ERRORS = {
  1: 'error', 2: 'index out of range', 3: 'invalid face vertex count', 4: 'invalid index count', 5: 'no mesh declared',
};

export function surfaceArea(index, p) {
  let a = 0;
  for (let t = 0; t < index.length; t += 3) {
    const i = index[t] * 3, j = index[t + 1] * 3, k = index[t + 2] * 3;
    const ux = p[j] - p[i], uy = p[j + 1] - p[i + 1], uz = p[j + 2] - p[i + 2];
    const vx = p[k] - p[i], vy = p[k + 1] - p[i + 1], vz = p[k + 2] - p[i + 2];
    a += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  return a;
}
