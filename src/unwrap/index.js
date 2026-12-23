// Editor-side API for UV unwrapping. Keeps triangle order, so per-triangle data
// (Material IDs, selections) stays valid after an unwrap.
//
// Big models are split into spatial parts that are unwrapped in parallel on a pool of
// Web Workers, then all islands are packed into one atlas in a final, fast pass.
import { BASE } from '../base.js';
import * as THREE from 'three';
import { splitParts, joinParts, chartAreaCap } from './parallel.js';

export const CHART_PRESETS = {
  seams: { label: 'Fewer seams (slower)', trisPerChart: 4000 },
  balanced: { label: 'Balanced', trisPerChart: 1000 },
  fast: { label: 'Fastest (more seams)', trisPerChart: 300 },
};

// Below this, one worker is fast enough and avoids extra seams at part boundaries.
const PARALLEL_MIN_TRIS = 40000;

export class Unwrapper {
  constructor() {
    this.size = Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4));
    this.nextId = 1;
    this.jobs = new Map();
    this.running = false;
    // Compile the WebAssembly once; every worker instantiates this same module.
    this.wasmModule = WebAssembly.compileStreaming(fetch(BASE + 'xatlas32/xatlas.wasm')).catch(() => null);
    this._startPool();
  }

  _startPool() {
    this.workers = Array.from({ length: this.size }, () => {
      const w = new Worker(new URL('./unwrap.worker.js', import.meta.url), { type: 'module' });
      w.onmessage = (e) => this._onMessage(e.data);
      w.onerror = (e) => {
        for (const job of this.jobs.values()) job.reject(new Error(e.message || 'An unwrap worker crashed.'));
        this.jobs.clear();
      };
      return w;
    });
    this.ready = this.wasmModule.then((mod) => {
      for (const w of this.workers) w.postMessage({ type: 'init', wasmModule: mod, base: BASE });
    });
  }

  _onMessage(msg) {
    const job = this.jobs.get(msg.id);
    if (!job) return;
    if (msg.type === 'progress') job.onProgress?.(msg.mode, msg.progress);
    else if (msg.type === 'done') { this.jobs.delete(msg.id); job.resolve(msg.result); }
    else if (msg.type === 'error') { this.jobs.delete(msg.id); job.reject(new Error(msg.message)); }
  }

  _run(workerIndex, meshes, chartOptions, packOptions, onProgress) {
    const id = this.nextId++;
    const transfer = [];
    for (const m of meshes) for (const a of [m.index, m.positions, m.normals, m.uvs]) if (a) transfer.push(a.buffer);
    return new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject, onProgress });
      this.workers[workerIndex].postMessage({ id, meshes, chartOptions, packOptions }, transfer);
    });
  }

  /** Stop the running unwrap. Workers are replaced, so the next unwrap starts clean. */
  cancel() {
    if (!this.running) return;
    for (const w of this.workers) w.terminate();
    const err = new Error('Unwrap cancelled.');
    err.cancelled = true;
    for (const job of this.jobs.values()) job.reject(err);
    this.jobs.clear();
    this._startPool();
  }

  get busy() { return this.running; }

  /**
   * @param geo indexed BufferGeometry with position + normal (+ uv when repacking)
   * @param onProgress (text, fraction 0..1) => void
   * @returns a new BufferGeometry with position, normal, uv and the same triangle order
   */
  async unwrap(geo, { repack = false, preset = 'balanced', onProgress } = {}) {
    if (this.running) throw new Error('An unwrap is already running.');
    this.running = true;
    try {
      await this.ready;
      const index = new Uint32Array(geo.index.array);
      const positions = geo.attributes.position.array;
      const normals = geo.attributes.normal?.array ?? null;
      const triCount = index.length / 3;
      const progress = (text, f) => onProgress?.(text, f);

      let outIndex, outXref, outUV;
      if (repack && geo.attributes.uv) {
        // keep the existing islands, only pack them again
        const r = (await this._run(0, [{ index: index.slice(), positions: positions.slice(), normals: normals?.slice(), uvs: geo.attributes.uv.array.slice() }],
          { useInputMeshUvs: true }, {}, (m, p) => progress('Packing', p / 100))).meshes[0];
        ({ index: outIndex, xref: outXref, uv: outUV } = r);
      } else {
        const maxChartArea = chartAreaCap(index, positions, CHART_PRESETS[preset].trisPerChart);
        const partCount = triCount >= PARALLEL_MIN_TRIS ? this.size : 1;
        if (partCount === 1) {
          const r = (await this._run(0, [{ index: index.slice(), positions: positions.slice(), normals: normals?.slice() }],
            { maxChartArea }, {}, (m, p) => progress(PHASES[m] ?? 'Working', p / 100))).meshes[0];
          ({ index: outIndex, xref: outXref, uv: outUV } = r);
        } else {
          progress(`Splitting into ${partCount} parts`, 0);
          const parts = splitParts(index, positions, normals, partCount);
          let done = 0;
          const results = await Promise.all(parts.map((part, i) =>
            this._run(i, [{ index: part.index.slice(), positions: part.positions.slice(), normals: part.normals?.slice() }], { maxChartArea })
              .then((res) => {
                done++;
                progress(`Unwrapping in parallel: ${done} of ${partCount} parts done`, (done / partCount) * 0.85);
                return res.meshes[0];
              })));
          const joined = joinParts(parts, results, positions, normals, triCount);
          progress('Packing all islands into one atlas', 0.85);
          const r = (await this._run(0, [{ index: joined.index, positions: joined.positions, normals: joined.normals, uvs: joined.uv }],
            { useInputMeshUvs: true }, {}, (m, p) => progress('Packing all islands into one atlas', 0.85 + 0.15 * (p / 100)))).meshes[0];
          outIndex = r.index;
          outUV = r.uv;
          outXref = new Uint32Array(r.xref.length);
          for (let i = 0; i < r.xref.length; i++) outXref[i] = joined.xref[r.xref[i]];
        }
      }

      if (outIndex.length !== index.length) {
        throw new Error('The unwrapper dropped some faces (degenerate geometry?). Material IDs could not be kept.');
      }
      const n = outXref.length;
      const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const o = outXref[i] * 3;
        pos[i * 3] = positions[o]; pos[i * 3 + 1] = positions[o + 1]; pos[i * 3 + 2] = positions[o + 2];
        if (normals) { nor[i * 3] = normals[o]; nor[i * 3 + 1] = normals[o + 1]; nor[i * 3 + 2] = normals[o + 2]; }
      }
      const out = new THREE.BufferGeometry();
      out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      out.setAttribute('uv', new THREE.BufferAttribute(outUV, 2));
      out.setIndex(new THREE.BufferAttribute(outIndex, 1));
      if (!normals) out.computeVertexNormals();
      out.userData.unwrapParts = repack ? 0 : (triCount >= PARALLEL_MIN_TRIS ? this.size : 1);
      return out;
    } finally {
      this.running = false;
    }
  }
}

const PHASES = ['Adding mesh', 'Computing charts', 'Parameterizing', 'Packing', 'Building output'];
