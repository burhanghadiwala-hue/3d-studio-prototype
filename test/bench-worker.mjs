// worker_threads helper for the benchmark: unwraps one part.
import { parentPort, workerData } from 'node:worker_threads';
import createXAtlasModule from '../public/xatlas32/xatlas.mjs';
import { runAtlas } from '../src/unwrap/xatlas-core.js';
// Instantiate from the module compiled once on the main thread, so all workers share
// the same optimized machine code instead of each warming up its own copy.
const M = await createXAtlasModule({
  onAtlasProgress: () => {},
  instantiateWasm: (imports, done) => {
    WebAssembly.instantiate(workerData.wasmModule, imports).then((inst) => done(inst, workerData.wasmModule));
    return {};
  },
});
parentPort.on('message', ({ meshes, chartOptions }) => {
  const t0 = performance.now();
  const res = runAtlas(M, meshes, chartOptions);
  parentPort.postMessage({ res, ms: performance.now() - t0 });
});
