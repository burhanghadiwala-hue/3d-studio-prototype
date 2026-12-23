// Reads a floor plan picture on this device: our own small network finds walls, doors and windows,
// Tesseract reads the dimensions. All files come with the app; nothing is sent anywhere.
import * as ort from 'onnxruntime-web/webgpu';
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import core from 'tesseract.js-core/tesseract-core-simd-lstm.js';
import coreWasm from 'tesseract.js-core/tesseract-core-simd-lstm.wasm?url';
import english from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url';
import network from './plan-net.onnx?url';
import { analysePlan } from './planread.js';
import { textReader } from './ocr.js';

const here = (u) => new URL(u, self.location.origin).href;
ort.env.wasm.wasmPaths = { mjs: here(ortMjs), wasm: here(ortWasm) };
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 4) : 1;
ort.env.logLevel = 'error';

const bytes = async (u) => { const r = await fetch(here(u)); if (!r.ok) throw new Error(`HTTP ${r.status}`); return new Uint8Array(await r.arrayBuffer()); };
async function unzipped(b) {
  if (b[0] !== 0x1f || b[1] !== 0x8b) return b; // some servers unpack .gz files on the way
  return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

self.onmessage = async ({ data: { image, onlyCheck } }) => {
  try {
    const session = await ort.InferenceSession.create(await bytes(network), { executionProviders: ['wasm'], logSeverityLevel: 3 });
    const infer = async (i) => (await session.run({ ink: new ort.Tensor('float32', i.data, [1, 1, i.nh, i.nw]) })).scores.data;
    let reader = null;
    const ocr = async (p) => { reader ??= textReader(core, await bytes(coreWasm), await unzipped(await bytes(english))); return (await reader)(p); };
    self.postMessage({ result: await analysePlan(image, infer, ocr, (stage) => self.postMessage({ stage }), onlyCheck) });
  } catch (err) { self.postMessage({ error: err.message || String(err) }); }
};
