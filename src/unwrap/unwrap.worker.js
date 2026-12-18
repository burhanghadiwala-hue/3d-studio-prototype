// Runs xatlas off the main thread so the editor stays responsive while unwrapping.
import { runAtlas } from './xatlas-core.js';

let modulePromise = null;
let currentId = 0;

function loadModule() {
  if (!modulePromise) {
    const base = new URL('/xatlas32/', self.location.origin).href;
    modulePromise = import(/* @vite-ignore */ base + 'xatlas.mjs').then((m) => m.default({
      locateFile: (path) => base + path,
      onAtlasProgress: (mode, progress) => self.postMessage({ type: 'progress', id: currentId, mode, progress }),
    }));
  }
  return modulePromise;
}

self.onmessage = async (e) => {
  const { id, meshes, chartOptions, packOptions } = e.data;
  currentId = id;
  try {
    const M = await loadModule();
    const result = runAtlas(M, meshes, chartOptions, packOptions);
    const transfer = result.meshes.flatMap((m) => [m.index.buffer, m.xref.buffer, m.uv.buffer]);
    self.postMessage({ type: 'done', id, result }, transfer);
  } catch (err) {
    self.postMessage({ type: 'error', id, message: String(err?.message ?? err) });
  }
};
