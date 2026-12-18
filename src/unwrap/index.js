// Editor-side API for UV unwrapping. Keeps triangle order, so per-triangle data
// (Material IDs, selections) stays valid after an unwrap.
import * as THREE from 'three';

export const CHART_PRESETS = {
  seams: { label: 'Fewer seams (slower)', trisPerChart: 4000 },
  balanced: { label: 'Balanced', trisPerChart: 1000 },
  fast: { label: 'Fastest (more seams)', trisPerChart: 300 },
};

export class Unwrapper {
  constructor() {
    this.nextId = 1;
    this.pending = null;
    this._start();
  }

  _start() {
    this.worker = new Worker(new URL('./unwrap.worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => {
      const msg = e.data;
      const p = this.pending;
      if (!p || msg.id !== p.id) return;
      if (msg.type === 'progress') p.onProgress?.(msg.mode, msg.progress);
      else if (msg.type === 'done') { this.pending = null; p.resolve(msg.result); }
      else if (msg.type === 'error') { this.pending = null; p.reject(new Error(msg.message)); }
    };
    this.worker.onerror = (e) => {
      const p = this.pending;
      this.pending = null;
      p?.reject(new Error(e.message || 'The unwrap worker crashed.'));
    };
  }

  /** Stop the running unwrap. The worker is replaced, so the next unwrap starts clean. */
  cancel() {
    if (!this.pending) return;
    const p = this.pending;
    this.pending = null;
    this.worker.terminate();
    this._start();
    const err = new Error('Unwrap cancelled.');
    err.cancelled = true;
    p.reject(err);
  }

  get busy() { return !!this.pending; }

  /**
   * @param geo indexed BufferGeometry with position + normal (+ uv when repacking)
   * @returns a new BufferGeometry with position, normal, uv and the same triangle order
   */
  async unwrap(geo, { repack = false, preset = 'balanced', onProgress } = {}) {
    if (this.pending) throw new Error('An unwrap is already running.');
    const index = new Uint32Array(geo.index.array);
    const positions = new Float32Array(geo.attributes.position.array);
    const normals = geo.attributes.normal ? new Float32Array(geo.attributes.normal.array) : null;
    const uvs = repack && geo.attributes.uv ? new Float32Array(geo.attributes.uv.array) : null;
    const id = this.nextId++;
    const chartOptions = { useInputMeshUvs: !!uvs, trisPerChart: uvs ? 0 : CHART_PRESETS[preset].trisPerChart };
    const result = await new Promise((resolve, reject) => {
      this.pending = { id, resolve, reject, onProgress };
      const transfer = [positions.buffer];
      if (normals) transfer.push(normals.buffer);
      if (uvs) transfer.push(uvs.buffer);
      // the index is sent as a copy (not transferred) so we can verify the result below
      this.worker.postMessage({ id, meshes: [{ index: index.slice(), positions, normals, uvs }], chartOptions }, transfer);
    });

    const r = result.meshes[0];
    if (r.index.length !== index.length) {
      throw new Error('The unwrapper dropped some faces (degenerate geometry?). Material IDs could not be kept.');
    }
    const P = geo.attributes.position.array, N = geo.attributes.normal?.array;
    const n = r.xref.length;
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const o = r.xref[i] * 3;
      pos[i * 3] = P[o]; pos[i * 3 + 1] = P[o + 1]; pos[i * 3 + 2] = P[o + 2];
      if (N) { nor[i * 3] = N[o]; nor[i * 3 + 1] = N[o + 1]; nor[i * 3 + 2] = N[o + 2]; }
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    out.setAttribute('uv', new THREE.BufferAttribute(r.uv, 2));
    out.setIndex(new THREE.BufferAttribute(r.index, 1));
    if (!N) out.computeVertexNormals();
    return out;
  }
}
