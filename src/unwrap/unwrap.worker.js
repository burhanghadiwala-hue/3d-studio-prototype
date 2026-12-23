// Runs xatlas off the main thread so the editor stays responsive while unwrapping.
// Several of these run side by side for big models (see index.js). They all instantiate
// the SAME compiled WebAssembly.Module sent by the main thread, so the browser optimises
// the machine code once and every worker shares it.
import { runAtlas } from './xatlas-core.js';

let modulePromise = null;
let wasmModule = null;
let appBase = '';
let currentId = 0;

function loadModule() {
  if (!modulePromise) {
    const base = appBase + 'xatlas32/';
    modulePromise = import(/* @vite-ignore */ base + 'xatlas.mjs').then((m) => m.default({
      locateFile: (path) => base + path,
      onAtlasProgress: (mode, progress) => self.postMessage({ type: 'progress', id: currentId, mode, progress }),
      ...(wasmModule && {
        instantiateWasm: (imports, done) => {
          WebAssembly.instantiate(wasmModule, imports).then((inst) => done(inst, wasmModule));
          return {};
        },
      }),
    }));
  }
  return modulePromise;
}

self.onmessage = async (e) => {
  if (e.data.type === 'init') {
    wasmModule = e.data.wasmModule;
    appBase = e.data.base;
    return;
  }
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
