// Estimates depth from one photo with Depth Anything V2 (small). The picture stays on this device;
// only the model file is downloaded, once, and the browser caches it.
import { pipeline, env, RawImage } from '@huggingface/transformers';
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';

env.backends.onnx.wasm.wasmPaths = { mjs: new URL(ortMjs, self.location.origin).href, wasm: new URL(ortWasm, self.location.origin).href };

let estimator;
self.onmessage = async ({ data: { data, width, height, base } }) => {
  try {
    // `npm run build:hosted` ships the model with the app; otherwise it comes from huggingface.co
    env.allowLocalModels = false;
    if (import.meta.env.VITE_BUNDLED_MODEL) { env.remoteHost = base + 'models/'; env.remotePathTemplate = '{model}/'; }
    estimator ??= pipeline('depth-estimation', 'onnx-community/depth-anything-v2-small', {
      device: 'wasm', dtype: 'q8',
      progress_callback: (p) => { if (p.status === 'progress' && p.total > 1e6) self.postMessage({ progress: p.loaded / p.total }); },
    });
    const { predicted_depth: d } = await (await estimator)(new RawImage(data, width, height, 4).rgb());
    const [h, w] = d.dims.slice(-2);
    self.postMessage({ result: { data: Float32Array.from(d.data), width: w, height: h } });
  } catch (err) {
    estimator = undefined;
    self.postMessage({ error: err?.message || String(err) });
  }
};
